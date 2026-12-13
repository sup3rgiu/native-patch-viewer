import type { PatchFile } from './patch';
import type { FileText } from './reconstruct';

export function safeRelativePath(path: string): string | undefined {
  const portable = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (portable.startsWith('/') || /[:\p{Cc}]/u.test(portable)) {
    return undefined;
  }
  const segments = portable.split('/');
  if (segments.some(segment => !segment || /[ .]$/.test(segment)
    || /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]|conin\$|conout\$)(?:\.|$)/i.test(segment))) {
    return undefined;
  }
  return portable;
}

export async function resolveWorkspaceText(
  file: PatchFile,
  roots: readonly string[],
  read: (root: string, path: string) => Promise<string | undefined>,
): Promise<FileText | undefined> {
  if (!file.originalPath || !file.modifiedPath || file.metadataOnly || !file.regularFile) {
    return undefined;
  }
  const originalPath = safeRelativePath(file.originalPath);
  const modifiedPath = safeRelativePath(file.modifiedPath);
  if (!originalPath || !modifiedPath) {
    return undefined;
  }
  const originalEvidence = file.hunks.some(hunk => hunk.original.length);
  const modifiedEvidence = file.hunks.some(hunk => hunk.modified.length);

  let match: FileText | undefined;
  for (const root of roots) {
    let rootMatch: FileText | undefined;
    for (const path of new Set([originalPath, modifiedPath])) {
      const source = await read(root, path);
      if (source === undefined) {
        continue;
      }
      const forward = applyExactly(file, source, false);
      const reverse = applyExactly(file, source, true);
      if (forward !== undefined && reverse !== undefined && (forward !== source || reverse !== source)) {
        return undefined;
      }
      const possible: FileText[] = [];
      if (forward !== undefined && originalEvidence) {
        possible.push({ original: source, modified: forward });
      }
      if (reverse !== undefined && modifiedEvidence) {
        possible.push({ original: reverse, modified: source });
      }
      // If both rename endpoints match, they must yield the same pair.
      for (const candidate of possible) {
        if (rootMatch && (rootMatch.original !== candidate.original || rootMatch.modified !== candidate.modified)) {
          return undefined;
        }
        rootMatch = candidate;
      }
    }
    if (rootMatch) {
      if (match) {
        return undefined; // More than one workspace root supplied a valid candidate.
      }
      match = rootMatch;
    }
  }
  return match;
}

function applyExactly(file: PatchFile, source: string, reverse: boolean): string | undefined {
  if (source.includes('\0') || /\r(?!\n)/.test(source)) {
    return undefined;
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  if (eol === '\r\n' && /(?<!\r)\n/.test(source)) {
    return undefined; // Mixed line endings cannot be inferred independently for added lines.
  }
  const lines = source ? source.split(eol) : [];
  const sourceFinalNewline = source.endsWith(eol);
  if (sourceFinalNewline) {
    lines.pop();
  }

  let fromEnd = 0;
  let toEnd = 0;
  let finalNewline = false;
  const output: string[] = [];
  for (const hunk of file.hunks) {
    const fromStart = reverse ? hunk.modifiedStart : hunk.originalStart;
    const toStart = reverse ? hunk.originalStart : hunk.modifiedStart;
    const from = reverse ? hunk.modified : hunk.original;
    const to = reverse ? hunk.original : hunk.modified;
    const fromNoNewline = reverse ? hunk.modifiedNoNewline : hunk.originalNoNewline;
    const toNoNewline = reverse ? hunk.originalNoNewline : hunk.modifiedNoNewline;
    const next = fromStart + from.length;

    if (fromStart - fromEnd !== toStart - toEnd || next > lines.length
      || from.some((line, index) => line !== lines[fromStart + index])) {
      return undefined;
    }
    if (from.length && fromNoNewline !== (next === lines.length && !sourceFinalNewline)) {
      return undefined;
    }
    if (toNoNewline && next !== lines.length) {
      return undefined;
    }
    if (!from.length && to.length && next === lines.length && next > 0 && !sourceFinalNewline) {
      return undefined; // The patch would have needed to include the unterminated preceding line.
    }

    if (fromStart > fromEnd) {
      output.push(lines.slice(fromEnd, fromStart).join(eol));
      finalNewline = fromStart < lines.length || sourceFinalNewline;
    }
    if (to.length) {
      output.push(to.join(eol));
      finalNewline = !toNoNewline;
    }
    fromEnd = next;
    toEnd = toStart + to.length;
  }
  if (fromEnd < lines.length) {
    output.push(lines.slice(fromEnd).join(eol));
    finalNewline = sourceFinalNewline;
  }
  return output.join(eol) + (finalNewline ? eol : '');
}
