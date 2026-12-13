import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseUnifiedPatch } from '../../src/patch';
import { reconstructStandalone } from '../../src/reconstruct';
import { resolveWorkspaceText, safeRelativePath } from '../../src/workspacePatch';

const header = '--- a/src/example.py\n+++ b/src/example.py\n';
const change = header + '@@ -1,3 +1,3 @@ function name\n head\n-before\n+after\n tail\n';
const one = (patch: string) => parseUnifiedPatch(patch).files[0];

test('single-file unified diff with a hunk description and context', () => {
  const file = one(change);
  assert.equal(file.originalPath, 'src/example.py');
  assert.equal(file.modifiedPath, 'src/example.py');
  assert.deepEqual(reconstructStandalone(file, true), {
    original: 'head\nbefore\ntail\n', modified: 'head\nafter\ntail\n', padding: 0, compact: false,
  });
});

test('multi-directory R regression fixture preserves both sets of line numbers', () => {
  const patch = readFileSync(resolve('test/fixtures/r-project.diff'), 'utf8');
  const { files } = parseUnifiedPatch(patch);
  assert.deepEqual(files.map(file => file.modifiedPath), [
    'analysis/R/fit model.R', 'reporting/R/tables.R', 'tests/testthat/test-fit.R',
  ]);
  for (const file of files) {
    assert.equal(file.hunks.length, 2);
    const result = reconstructStandalone(file, true);
    const original = result.original.split('\n');
    const modified = result.modified.split('\n');
    assert.equal(result.compact, false);
    assert.match(original[0], /omitted source/);
    for (const hunk of file.hunks) {
      assert.deepEqual(original.slice(hunk.originalStart, hunk.originalStart + hunk.original.length), hunk.original);
      assert.deepEqual(modified.slice(hunk.modifiedStart, hunk.modifiedStart + hunk.modified.length), hunk.modified);
    }
    const first = file.hunks[0];
    assert.equal(original[first.originalStart + first.original.length], modified[first.modifiedStart + first.modified.length]);
  }
});

test('insertions and deletions at file boundaries use zero-count anchors', () => {
  const insertStart = reconstructStandalone(one(header + '@@ -0,0 +1 @@\n+first\n'), true);
  assert.equal(insertStart.original, '');
  assert.equal(insertStart.modified, 'first\n');
  const append = reconstructStandalone(one(header + '@@ -3,0 +4 @@\n+last\n'), true);
  assert.equal(append.original.split('\n').length, 4);
  assert.equal(append.modified.split('\n')[3], 'last');
  const removeFirst = reconstructStandalone(one(header + '@@ -1 +0,0 @@\n-first\n'), true);
  assert.equal(removeFirst.original, 'first\n');
  assert.equal(removeFirst.modified, '');
  const removeLast = reconstructStandalone(one(header + '@@ -3 +2,0 @@\n-last\n'), true);
  assert.equal(removeLast.original.split('\n')[2], 'last');
  assert.equal(removeLast.modified.split('\n').length, 3);
});

test('new and deleted files preserve empty sides and file names', () => {
  const created = one('--- /dev/null\n+++ b/new.R\n@@ -0,0 +1 @@\n+new\n');
  const deleted = one('--- a/old.R\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n');
  assert.equal(created.originalPath, null);
  assert.equal(created.modifiedPath, 'new.R');
  assert.equal(deleted.originalPath, 'old.R');
  assert.equal(deleted.modifiedPath, null);
  assert.equal(reconstructStandalone(created, true).original, '');
  assert.equal(reconstructStandalone(deleted, true).modified, '');
});

test('Git metadata supports an empty creation, deletion, rename, and mode change', () => {
  const files = parseUnifiedPatch([
    'diff --git a/f b/f', 'new file mode 100644', 'index 0000000..e69de29',
    'diff --git a/g b/g', 'deleted file mode 100644', 'index e69de29..0000000',
    'diff --git a/old file.R b/new file.R', 'similarity index 100%', 'rename from old file.R', 'rename to new file.R',
    'diff --git a/script b/script', 'old mode 100644', 'new mode 100755',
  ].join('\n')).files;
  assert.deepEqual(files.map(file => [file.originalPath, file.modifiedPath]), [
    [null, 'f'], ['g', null], ['old file.R', 'new file.R'], ['script', 'script'],
  ]);
  assert.equal(reconstructStandalone(files[0], true).modified, '');
  assert.equal(reconstructStandalone(files[1], true).original, '');
  const renamed = reconstructStandalone(files[2], true);
  assert.equal(renamed.original, renamed.modified);
  assert.match(renamed.original, /metadata only/);
});

test('Git and GNU names with spaces, quoted paths and timestamps', () => {
  const a = one('--- code folder/my file.R\t2026-12-13 12:00:00 +0000\n+++ code folder/my file.R\t2026-12-13 13:00:00 +0000\n@@ -1 +1 @@\n-a\n+b\n');
  assert.equal(a.originalPath, 'code folder/my file.R');
  const b = one('diff --git "a/dir/caf\\303\\251.R" "b/dir/caf\\303\\251.R"\n--- "a/dir/caf\\303\\251.R"\n+++ "b/dir/caf\\303\\251.R"\n@@ -1 +1 @@\n-a\n+b\n');
  assert.equal(b.modifiedPath, 'dir/café.R');
});

test('CRLF, whitespace-only changes, and empty context lines', () => {
  const patch = header + '@@ -1,3 +1,3 @@\n \n- \t \n+   \n\n';
  const result = reconstructStandalone(one(patch.replaceAll('\n', '\r\n')), true);
  assert.equal(result.original, '\n \t \n\n');
  assert.equal(result.modified, '\n   \n\n');
});

test('newline markers are side-specific and independent of the patch final newline', () => {
  const marked = one(header + '@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new');
  assert.equal(reconstructStandalone(marked, true).original, 'old');
  assert.equal(reconstructStandalone(marked, true).modified, 'new\n');
  const both = one(header + '@@ -1,2 +1,2 @@\n-old\n+new\n tail\n\\ No newline at end of file');
  assert.equal(reconstructStandalone(both, true).original, 'old\ntail');
  assert.equal(reconstructStandalone(both, true).modified, 'new\ntail');
});

test('mail-style Git patches accept the signature after the last hunk', () => {
  assert.equal(parseUnifiedPatch(`From ABC\nSubject: [PATCH] Update\n\n${change}-- \n2.43.0\n`).files.length, 1);
});

test('reports malformed hunks, missing headers, and unsupported forms', () => {
  assert.throws(() => one('arbitrary text'), /No unified file changes/);
  assert.throws(() => one('--- path\n@@ -1 +1 @@\n-a\n+b\n'), /file header/);
  assert.throws(() => one(header + '@@ -1,4 +1,3 @@\n-old\n+new\n'), /hunk at line 3/i);
  assert.throws(() => one(header + '@@ -1,1 +1,1 @@\n+new'), /line count at patch line 3/);
  assert.throws(() => one(header + '@@ malformed @@\n-old\n+new\n'), /hunk.*line 3/i);
  assert.throws(() => one(header + '@@ -0 +1 @@\n-old\n+new\n'), /Invalid line range/);
  assert.throws(() => one(change + '@@ -2 +2 @@\n-a\n+b\n'), /Overlapping or out-of-order/);
  assert.throws(() => one(change.replace(' tail', '\\ other marker\n tail')), /newline marker/);
  assert.throws(() => one(change + '@@ -5 +5 @@\n-a\n\\ No newline at end of file\n keep\n'), /hunk/);
  assert.throws(() => one('diff --cc merged.R\n@@@ -1 -1 +1 @@@\n'), /Combined and context/);
  assert.throws(() => one('*** a/old\n--- b/new\n***************\n'), /Combined and context/);
});

test('skips binary sections alongside text and explains binary-only input', () => {
  const binary = 'diff --git a/image.png b/image.png\nindex 123..456 100644\nGIT binary patch\nliteral 1\nA00000\n';
  assert.throws(() => one(binary), /binary changes only/);
  assert.equal(parseUnifiedPatch(change + binary).skippedBinary, true);
  assert.equal(parseUnifiedPatch(binary + change).files.length, 1);
});

test('very large line numbers and unequal omitted gaps get shared compact markers', () => {
  const large = one(header + '@@ -999999998 +999999998 @@\n-a\n+b\n');
  const result = reconstructStandalone(large, true);
  assert.equal(result.compact, true);
  assert.equal(result.padding, 0);
  assert.equal(result.original.split('\n').length, 3);
  assert.match(result.original, /999999997/);
  assert.equal(result.original.split('\n')[0], result.modified.split('\n')[0]);
  const unequal = reconstructStandalone(one(header + '@@ -1 +4 @@\n-a\n+b\n'), true);
  assert.equal(unequal.compact, true);
  assert.equal(unequal.original.split('\n')[0], unequal.modified.split('\n')[0]);
  assert.throws(() => one(header + '@@ -99999999999999999 +1 @@\n-a\n+b\n'), /Invalid line range/);
  const ordinary = one(header + '@@ -80 +80 @@\n-a\n+b\n');
  assert.equal(reconstructStandalone(ordinary, false).compact, true);
  assert.equal(reconstructStandalone(ordinary, true, 78).compact, true);
  assert.equal(reconstructStandalone(ordinary, true, 79).compact, false);
});

const oldFull = 'preamble\nhead\nbefore\ntail\nextra line\n';
const newFull = oldFull.replace('before', 'after');
const workspaceChange = one(change.replace('-1,3 +1,3', '-2,3 +2,3'));
const match = (text: string | undefined, file = workspaceChange) =>
  resolveWorkspaceText(file, ['root'], async () => text);

test('strict forward and reverse workspace reconstruction retains the full file', async () => {
  const expected = { original: oldFull, modified: newFull };
  assert.deepEqual(await match(oldFull), expected);
  assert.deepEqual(await match(newFull), expected);
  const crlf = (text: string) => text.replaceAll('\n', '\r\n');
  assert.deepEqual(await match(crlf(newFull)), { original: crlf(oldFull), modified: crlf(newFull) });
});

test('strict workspace reconstruction handles a newline-only edit and a tail deletion', async () => {
  const newline = one(header + '@@ -2 +2 @@\n-tail\n\\ No newline at end of file\n+tail\n');
  const expected = { original: 'head\ntail', modified: 'head\ntail\n' };
  assert.deepEqual(await match(expected.original, newline), expected);
  assert.deepEqual(await match(expected.modified, newline), expected);
  const deletion = one(header + '@@ -2,2 +2 @@\n-mid\n-last\n+mid\n\\ No newline at end of file\n');
  assert.deepEqual(await match('head\nmid', deletion), {
    original: 'head\nmid\nlast\n', modified: 'head\nmid',
  });
  const zeroContext = one(header + '@@ -3 +2,0 @@\n-last\n');
  assert.equal(await match('head\nmid\nlast\n', zeroContext), undefined, 'both directions are possible');
  assert.equal(await match('head\nmid\n', zeroContext), undefined, 'an empty side supplies no content to validate');
});

test('workspace fallback for absent, incompatible, shifted, and ambiguous versions', async () => {
  assert.equal(await match(undefined), undefined);
  assert.equal(await match(oldFull.replace('head', 'changed context')), undefined);
  assert.equal(await match('shifted\n' + oldFull), undefined);
  const ambiguous = one(header + '@@ -1,0 +2 @@\n+after\n');
  assert.equal(await match('preamble\nafter\ntail\n', ambiguous), undefined);
  const roots = ['one', 'two'];
  assert.equal(await resolveWorkspaceText(workspaceChange, roots, async () => oldFull), undefined);
  assert.deepEqual(await resolveWorkspaceText(workspaceChange, roots, async root => root === 'two' ? newFull : undefined), {
    original: oldFull, modified: newFull,
  });
});

test('workspace rename endpoints must yield the same comparison', async () => {
  const file = one(change.replace('b/src/example.py', 'b/src/renamed.py'));
  assert.deepEqual(await resolveWorkspaceText(file, ['root'], async (_root, path) =>
    path.endsWith('renamed.py') ? 'head\nafter\ntail\n' : 'head\nbefore\ntail\n'), {
    original: 'head\nbefore\ntail\n', modified: 'head\nafter\ntail\n',
  });
  assert.equal(await resolveWorkspaceText(file, ['root'], async (_root, path) =>
    path.endsWith('renamed.py') ? 'head\nafter\ntail\nextra\n' : 'head\nbefore\ntail\n'), undefined);
});

test('unsafe paths never reach the workspace reader', async () => {
  for (const path of [
    '../outside.py', 'dir/../outside.py', '..\\outside.py', '/outside.py', 'C:/outside.py',
    'C:file.py', '\\\\host\\share\\file.py', '//host/share/file.py', 'file.py:stream',
    'dir/.. /file.py', 'LPT1.py', 'dir//file.py', 'bad\0name', 'dir/',
  ]) {
    assert.equal(safeRelativePath(path), undefined, path);
  }
  assert.equal(safeRelativePath('./src/my file.py'), 'src/my file.py');
  assert.equal(safeRelativePath('src\\my file.py'), 'src/my file.py');
  const unsafe = one(change.replace('--- a/src/example.py', '--- ../outside.py'));
  assert.equal(await resolveWorkspaceText(unsafe, ['root'], async () => assert.fail('Unsafe patch triggered a filesystem read')), undefined);
});

test('hundreds of files and thousands of hunks stay parseable and bounded', () => {
  const hunks = Array.from({ length: 12 }, (_, index) => {
    const line = index * 12345 + 1;
    return `@@ -${line} +${line} @@\n-before\n+after\n`;
  }).join('');
  const text = Array.from({ length: 250 }, (_, index) =>
    `--- src/${index}.R\n+++ src/${index}.R\n${hunks}`).join('');
  const files = parseUnifiedPatch(text).files;
  assert.equal(files.length, 250);
  assert.equal(files.reduce((sum, file) => sum + file.hunks.length, 0), 3000);
  assert.ok(files.every(file => reconstructStandalone(file, true).modified.length < 2000));
});
