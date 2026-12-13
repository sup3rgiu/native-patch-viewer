import { parsePatch, type StructuredPatch, type StructuredPatchHunk } from 'diff';

export interface Hunk {
  /** Zero-based boundaries. An empty range is the boundary after the stated line. */
  originalStart: number;
  modifiedStart: number;
  original: string[];
  modified: string[];
  originalNoNewline: boolean;
  modifiedNoNewline: boolean;
}

export interface PatchFile {
  originalPath: string | null;
  modifiedPath: string | null;
  hunks: Hunk[];
  metadataOnly: boolean;
  regularFile: boolean;
}

export interface Patch {
  files: PatchFile[];
  skippedBinary: boolean;
}

export class PatchError extends Error {}

const noNewline = '\\ No newline at end of file';

export function parseUnifiedPatch(text: string): Patch {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (normalized.includes('\0')) {
    throw new PatchError('The patch contains binary data. Open a unified text diff.');
  }
  if (/^(?:diff --(?:cc|combined) |@@@|\*{15}$)/m.test(normalized)) {
    throw new PatchError('Combined and context diffs are unsupported. Open a unified text diff.');
  }

  // Normalize the Git binary marker for jsdiff. Preserve line numbers in diagnostics.
  const input = normalized
    .replace(/^GIT binary patch$/gm, 'Binary files differ')
    .replace(/(^|\n)-- (?=\n\d+\.\d+[^\n]*\n*$)/, '$1');
  let entries: StructuredPatch[];
  try {
    entries = parsePatch(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PatchError(`Invalid unified diff. ${message}`);
  }
  validateDeclaredCounts(input, entries);

  const files: PatchFile[] = [];
  const skippedBinary = entries.some(entry => entry.isBinary) || /^Binary files .*differ$/m.test(input);
  for (const entry of entries) {
    if (entry.isBinary) {
      if (entry.hunks.length) {
        // Adjacent bare unified file headers can attach to the preceding binary entry.
        const { oldFileName, newFileName, oldHeader, newHeader, hunks } = entry;
        files.push(normalizeFile({ oldFileName, newFileName, oldHeader, newHeader, hunks }));
      }
      continue;
    }
    if (!entry.isGit && entry.oldFileName === undefined && entry.newFileName === undefined && !entry.hunks.length) {
      continue; // Preamble, recursive diff notices, or trailing prose.
    }
    files.push(normalizeFile(entry));
  }
  if (!files.length) {
    throw new PatchError(skippedBinary
      ? 'This patch contains binary changes only. Native text diffs require textual changes.'
      : 'No unified file changes found. Expected --- and +++ file headers with @@ hunks.');
  }
  return { files, skippedBinary };
}

function validateDeclaredCounts(input: string, entries: StructuredPatch[]): void {
  const hunks = entries.flatMap(entry => entry.hunks);
  let index = 0;
  for (const match of input.matchAll(/^@@[^\n]*/gm)) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(match[0]);
    const hunk = hunks[index++];
    // jsdiff also accepts some nonstandard empty ranges declared with a count of 1.
    if (!header || !hunk || Number(header[1] ?? 1) !== hunk.oldLines || Number(header[2] ?? 1) !== hunk.newLines) {
      const line = input.slice(0, match.index).split('\n').length;
      throw new PatchError(`Invalid hunk header or line count at patch line ${line}.`);
    }
  }
}

function normalizeFile(entry: StructuredPatch): PatchFile {
  const { oldFileName, newFileName } = entry;
  if (!oldFileName || !newFileName) {
    throw new PatchError('Invalid unified diff. Each file needs both --- and +++ paths.');
  }

  let originalPath = entry.isCreate || oldFileName === '/dev/null' ? null : oldFileName;
  let modifiedPath = entry.isDelete || newFileName === '/dev/null' ? null : newFileName;
  if ((originalPath === null || originalPath.startsWith('a/'))
      && (modifiedPath === null || modifiedPath.startsWith('b/'))) {
    originalPath = originalPath?.slice(2) ?? null;
    modifiedPath = modifiedPath?.slice(2) ?? null;
  }
  const name = modifiedPath ?? originalPath;
  if (name === null || name === '' || originalPath === '' || modifiedPath === '') {
    throw new PatchError('Invalid unified diff. A file change needs a nonempty path on at least one side.');
  }

  const hunks = entry.hunks.map((hunk, index) => normalizeHunk(hunk, `${name}, hunk ${index + 1}`));
  const metadata = entry.isRename || entry.isCopy || (entry.oldMode && entry.newMode && entry.oldMode !== entry.newMode);
  if (!hunks.length && !metadata && originalPath !== null && modifiedPath !== null) {
    throw new PatchError(`Invalid unified diff for ${name}. Expected at least one @@ hunk.`);
  }

  const modes = [entry.oldMode, entry.newMode];
  const file = {
    originalPath,
    modifiedPath,
    hunks,
    metadataOnly: hunks.length === 0 && originalPath !== null && modifiedPath !== null,
    regularFile: modes.every(mode => mode === undefined || mode.startsWith('100')),
  };
  validateRanges(file, name);
  return file;
}

function normalizeHunk(hunk: StructuredPatchHunk, location: string): Hunk {
  const originalStart = hunk.oldStart - 1;
  const modifiedStart = hunk.newStart - 1;
  if (![originalStart, modifiedStart, originalStart + hunk.oldLines, modifiedStart + hunk.newLines]
    .every(value => Number.isSafeInteger(value) && value >= 0)) {
    throw new PatchError(`Invalid line range in ${location}.`);
  }

  const original: string[] = [];
  const modified: string[] = [];
  let originalNoNewline = false;
  let modifiedNoNewline = false;
  let previousOperation = '';
  for (const line of hunk.lines) {
    if (line === noNewline && previousOperation) {
      originalNoNewline ||= previousOperation !== '+';
      modifiedNoNewline ||= previousOperation !== '-';
      previousOperation = '';
      continue;
    }

    const operation = line[0] ?? ' '; // Some unified diff producers omit the prefix on empty context lines.
    if (operation !== ' ' && operation !== '+' && operation !== '-') {
      throw new PatchError(`Invalid hunk line or newline marker in ${location}.`);
    }
    if (operation !== '+') {
      if (originalNoNewline) {
        throw new PatchError(`Content follows the original end-of-file marker in ${location}.`);
      }
      original.push(line.slice(1));
    }
    if (operation !== '-') {
      if (modifiedNoNewline) {
        throw new PatchError(`Content follows the modified end-of-file marker in ${location}.`);
      }
      modified.push(line.slice(1));
    }
    previousOperation = operation;
  }

  if ((!original.length && !modified.length) || original.length !== hunk.oldLines || modified.length !== hunk.newLines) {
    throw new PatchError(`Invalid hunk counts in ${location}.`);
  }
  return { originalStart, modifiedStart, original, modified, originalNoNewline, modifiedNoNewline };
}

function validateRanges(file: PatchFile, name: string): void {
  let originalEnd = 0;
  let modifiedEnd = 0;
  let originalEnded = false;
  let modifiedEnded = false;
  for (const [index, hunk] of file.hunks.entries()) {
    const location = `${name}, hunk ${index + 1}`;
    if (hunk.originalStart < originalEnd || hunk.modifiedStart < modifiedEnd) {
      throw new PatchError(`Overlapping or out-of-order ranges in ${location}.`);
    }
    const originalNext = hunk.originalStart + hunk.original.length;
    const modifiedNext = hunk.modifiedStart + hunk.modified.length;
    if ((originalEnded && originalNext > originalEnd) || (modifiedEnded && modifiedNext > modifiedEnd)) {
      throw new PatchError(`A range extends past an end-of-file marker in ${location}.`);
    }
    if ((file.originalPath === null && (originalNext !== 0 || hunk.modifiedStart !== modifiedEnd))
      || (file.modifiedPath === null && (modifiedNext !== 0 || hunk.originalStart !== originalEnd))) {
      throw new PatchError(`Incomplete or invalid range for a created or deleted file in ${location}.`);
    }
    originalEnd = originalNext;
    modifiedEnd = modifiedNext;
    originalEnded ||= hunk.originalNoNewline;
    modifiedEnded ||= hunk.modifiedNoNewline;
  }
}
