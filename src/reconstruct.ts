import type { PatchFile } from './patch';

export interface FileText {
  original: string;
  modified: string;
}

export interface StandaloneText extends FileText {
  padding: number;
  compact: boolean;
}

export const maxPaddingPerFile = 20_000;
export const maxPaddingPerPatch = 200_000;
const placeholder = '[Native Patch Viewer:';

interface Gap {
  originalStart: number;
  modifiedStart: number;
  originalCount: number;
  modifiedCount: number;
}

export function reconstructStandalone(
  file: PatchFile,
  preserveLineNumbers: boolean,
  paddingBudget = maxPaddingPerFile,
): StandaloneText {
  if (file.metadataOnly) {
    const message = `${placeholder} the patch supplies metadata only; source text is unavailable]`;
    return { original: message, modified: message, padding: 0, compact: false };
  }

  let originalEnd = 0;
  let modifiedEnd = 0;
  let padding = 0;
  let equalGaps = true;
  const gaps: Gap[] = [];
  for (const hunk of file.hunks) {
    const originalCount = hunk.originalStart - originalEnd;
    const modifiedCount = hunk.modifiedStart - modifiedEnd;
    gaps.push({ originalStart: originalEnd, modifiedStart: modifiedEnd, originalCount, modifiedCount });
    padding += originalCount;
    equalGaps &&= originalCount === modifiedCount;
    originalEnd = hunk.originalStart + hunk.original.length;
    modifiedEnd = hunk.modifiedStart + hunk.modified.length;
  }

  const hasGaps = gaps.some(gap => gap.originalCount || gap.modifiedCount);
  const compact = hasGaps && (!preserveLineNumbers || !equalGaps || padding > paddingBudget);
  const original: string[] = [];
  const modified: string[] = [];
  let originalNoNewline = false;
  let modifiedNoNewline = false;
  for (const [index, hunk] of file.hunks.entries()) {
    const gap = gaps[index];
    if (gap.originalCount || gap.modifiedCount) {
      const marker = formatGap(gap);
      const block = compact ? `${marker}\n` : marker + '\n'.repeat(gap.originalCount);
      original.push(block);
      modified.push(block);
    }
    appendLines(original, hunk.original);
    appendLines(modified, hunk.modified);
    originalNoNewline ||= hunk.originalNoNewline;
    modifiedNoNewline ||= hunk.modifiedNoNewline;
  }

  return {
    original: finish(original, originalNoNewline),
    modified: finish(modified, modifiedNoNewline),
    padding: compact ? 0 : padding,
    compact,
  };
}

function formatGap(gap: Gap): string {
  const original = formatRange(gap.originalStart, gap.originalCount);
  const modified = formatRange(gap.modifiedStart, gap.modifiedCount);
  return `${placeholder} omitted source — original ${original}; modified ${modified}]`;
}

function formatRange(start: number, count: number): string {
  if (!count) {
    return 'none';
  }
  return count === 1 ? `line ${start + 1}` : `lines ${start + 1}–${start + count}`;
}

function appendLines(target: string[], lines: string[]): void {
  if (lines.length) {
    target.push(lines.join('\n') + '\n');
  }
}

function finish(chunks: string[], missingFinalNewline: boolean): string {
  const text = chunks.join('');
  return missingFinalNewline ? text.slice(0, -1) : text;
}
