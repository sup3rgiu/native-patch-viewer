import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as vscode from 'vscode';
import { readWorkspaceFile } from '../../src/workspaceFiles';
import { scheme, VirtualDocuments } from '../../src/virtualDocuments';

const fixture = (...path: string[]) => vscode.Uri.file(resolve(__dirname, '../../../test/fixtures', ...path));
const command = 'nativePatchViewer.open';

export async function run(): Promise<void> {
  console.log(`Native Patch Viewer integration tests on VS Code ${vscode.version}`);
  const config = vscode.workspace.getConfiguration('nativePatchViewer');
  const previousMode = config.inspect('mode')?.globalValue;
  const previousMulti = config.inspect('alwaysUseMultiDiff')?.globalValue;
  const target = vscode.ConfigurationTarget.Global;
  let passed = 0;
  try {
    await config.update('mode', 'standalone', target);
    await config.update('alwaysUseMultiDiff', false, target);
    const cases = [
      ['virtual document lifecycle follows native Multi Diff and text tabs', lifecycle],
      ['standalone R fixture opens one native Multi Diff tab with three files', standaloneMulti],
      ['active-document command opens a native read-only Python Diff Editor', singleDiff],
      ['simultaneous patches and single-file Multi Diff views have distinct URIs', simultaneous],
      ['one Multi Diff tab mixes validated workspace text and standalone reconstruction', mixed],
      ['native Multi Diff receives renamed paths and absent sides for adds and deletes', renamed],
      ['workspace resolution rejects a symlink outside its root', unsafeSymlink],
    ] as const;
    for (const [name, check] of cases) {
      await vscode.window.tabGroups.close(tabs());
      await check();
      console.log(`PASS ${name}`);
      passed++;
    }
    console.log(`Integration tests passed: ${passed}/${cases.length}`);
  } finally {
    await vscode.window.tabGroups.close(tabs());
    await config.update('mode', previousMode, target);
    await config.update('alwaysUseMultiDiff', previousMulti, target);
  }
}

function tabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap(group => group.tabs);
}

function virtualKeys(): Set<string> {
  return new Set(vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === scheme).map(doc => doc.uri.toString()));
}

function virtualSince(existing: Set<string>): vscode.TextDocument[] {
  return vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === scheme && !existing.has(doc.uri.toString()));
}

async function waitFor<T>(check: () => T | undefined, description: string, timeout = 12_000): Promise<T> {
  const end = Date.now() + timeout;
  do {
    const result = check();
    if (result !== undefined) {
      return result;
    }
    await delay(50);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${description}. Open tabs: ${tabs().map(tab => tab.label).join(', ')}`);
}

async function multiTab(title: string, count: number): Promise<vscode.Tab> {
  return waitFor(() => tabs().find(tab => tab.label.includes(title)
    && (tab.label.endsWith(`(${count} files)`) || (count === 1 && tab.label.endsWith('(1 file)')))),
  `native Multi Diff label ${title}`);
}

async function lifecycle(): Promise<void> {
  const store = new VirtualDocuments();
  try {
    const before = virtualKeys();
    await store.open('lifecycle.patch', [{
      file: { originalPath: 'lifecycle.py', modifiedPath: 'lifecycle.py', hunks: [], metadataOnly: false, regularFile: true },
      text: { original: 'old', modified: 'new' },
    }], true);
    const tab = await multiTab('lifecycle.patch · Native Patch Viewer', 1);
    const [doc] = await waitFor(() => {
      const loaded = virtualSince(before);
      return loaded.length === 2 ? loaded : undefined;
    }, 'both lifecycle buffers to load');
    assert.ok(store.provideTextDocumentContent(doc.uri));
    await vscode.window.showTextDocument(doc, { preview: false });
    const child = await waitFor(() => tabs().find(item => item.input instanceof vscode.TabInputText
      && item.input.uri.toString() === doc.uri.toString()), 'virtual text tab');
    await vscode.window.tabGroups.close(tab);
    await delay(2200);
    assert.ok(store.provideTextDocumentContent(doc.uri), 'a separate virtual text tab keeps the session alive');
    await vscode.window.tabGroups.close(child);
    await waitFor(() => store.provideTextDocumentContent(doc.uri) === undefined ? true : undefined, 'released session');
  } finally {
    store.dispose();
  }
}

async function standaloneMulti(): Promise<void> {
  const before = virtualKeys();
  await vscode.commands.executeCommand(command, fixture('r-project.diff'));
  const tab = await multiTab('r-project.diff · Native Patch Viewer', 3);
  assert.equal(tabs().length, 1);
  assert.equal(tab.isActive, true);
  assert.ok(!(tab.input instanceof vscode.TabInputTextDiff));
  const documents = await waitFor(() => {
    const loaded = virtualSince(before);
    return loaded.length === 6 ? loaded : undefined;
  }, 'the six original and modified R buffers loaded by Multi Diff');
  const paths = documents.map(doc => doc.uri.path);
  assert.deepEqual([...new Set(paths)].sort(), [
    '/analysis/R/fit model.R', '/reporting/R/tables.R', '/tests/testthat/test-fit.R',
  ]);
  assert.ok(documents.every(doc => doc.languageId === 'r'));
  const modified = documents.find(doc => doc.uri.path.includes('fit model.R') && doc.uri.query.endsWith('.modified'))!;
  assert.equal(modified.lineAt(223).text, 'check_model <- function(model) {');
  assert.match(modified.lineAt(0).text, /omitted source/);
}

async function singleDiff(): Promise<void> {
  const patch = await vscode.workspace.openTextDocument(fixture('workspace', 'single.patch'));
  await vscode.window.showTextDocument(patch, { preview: false });
  await vscode.commands.executeCommand(command);
  const input = await waitFor(() => {
    const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return active instanceof vscode.TabInputTextDiff ? active : undefined;
  }, 'a native TabInputTextDiff');
  const original = await vscode.workspace.openTextDocument(input.original);
  const modified = await vscode.workspace.openTextDocument(input.modified);
  assert.equal(modified.languageId, 'python');
  assert.match(original.getText(), /return 1/);
  assert.match(modified.getText(), /return 2/);
  const before = modified.getText();
  const editor = await waitFor(() => {
    const active = vscode.window.activeTextEditor;
    return active?.document.uri.toString() === modified.uri.toString() ? active : undefined;
  }, 'the modified side of the native Diff Editor');
  assert.equal(editor.document.isDirty, false);
  await vscode.commands.executeCommand('type', { text: 'change attempt' });
  assert.equal(modified.getText(), before);
  assert.equal(modified.isDirty, false);
}

async function simultaneous(): Promise<void> {
  const config = vscode.workspace.getConfiguration('nativePatchViewer');
  await config.update('alwaysUseMultiDiff', true, vscode.ConfigurationTarget.Global);
  try {
    const before = virtualKeys();
    await vscode.commands.executeCommand(command, fixture('workspace', 'single.patch'));
    const firstTab = await multiTab('single.patch · Native Patch Viewer', 1);
    assert.equal(firstTab.isPreview, false);
    await vscode.commands.executeCommand(command, fixture('workspace', 'second', 'single.patch'));
    const secondTab = await multiTab('single.patch (2) · Native Patch Viewer', 1);
    assert.equal(secondTab.isPreview, false);
    const docs = await waitFor(() => {
      const loaded = virtualSince(before);
      return loaded.length === 4 ? loaded : undefined;
    }, 'four unique buffers for two open patches');
    assert.equal(new Set(docs.map(doc => doc.uri.toString())).size, 4);
    assert.equal(new Set(docs.map(doc => doc.uri.path)).size, 1);
    assert.ok(docs.some(doc => doc.getText().includes('return 2')));
    assert.ok(docs.some(doc => doc.getText().includes('other modified')));
    await vscode.window.tabGroups.close(secondTab);
    assert.ok(tabs().includes(firstTab));
  } finally {
    await config.update('alwaysUseMultiDiff', false, vscode.ConfigurationTarget.Global);
  }
}

async function mixed(): Promise<void> {
  const config = vscode.workspace.getConfiguration('nativePatchViewer');
  await config.update('mode', 'auto', vscode.ConfigurationTarget.Global);
  try {
    const before = virtualKeys();
    const source = fixture('workspace', 'R', 'present.py');
    const bytes = await vscode.workspace.fs.readFile(source);
    await vscode.commands.executeCommand(command, fixture('workspace', 'mixed.patch'));
    await multiTab('mixed.patch · Native Patch Viewer', 2);
    const docs = await waitFor(() => {
      const loaded = virtualSince(before);
      return loaded.length === 4 ? loaded : undefined;
    }, 'the mixed workspace and standalone buffers');
    assert.ok(docs.some(doc => /present\.py$/.test(doc.uri.path)
      && doc.getText().includes('# workspace-only tail') && doc.getText().includes('return 2')));
    assert.ok(docs.some(doc => /missing\.py$/.test(doc.uri.path)
      && doc.lineAt(17).text === 'label = "after"' && doc.lineAt(0).text.includes('omitted source')));
    assert.deepEqual(await vscode.workspace.fs.readFile(source), bytes);
  } finally {
    await config.update('mode', 'standalone', vscode.ConfigurationTarget.Global);
  }
}

async function renamed(): Promise<void> {
  const before = virtualKeys();
  await vscode.commands.executeCommand(command, fixture('workspace', 'renamed.patch'));
  await multiTab('renamed.patch · Native Patch Viewer', 3);
  const docs = await waitFor(() => {
    const loaded = virtualSince(before);
    return loaded.length === 4 ? loaded : undefined;
  }, 'rename endpoints and existing sides for deletion and creation');
  assert.deepEqual(docs.map(doc => doc.uri.path).sort(), ['/R/created.py', '/R/gone.py', '/R/new.py', '/R/old.py']);
}

async function unsafeSymlink(): Promise<void> {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'native-patch-viewer-test-')));
  try {
    const root = join(directory, 'workspace');
    const outside = join(directory, 'outside.py');
    await mkdir(root);
    await writeFile(outside, 'outside workspace\n');
    await writeFile(join(root, 'inside.py'), 'inside workspace\n');
    assert.equal(await readWorkspaceFile(root, 'inside.py'), 'inside workspace\n');
    assert.equal(await readWorkspaceFile(root, '../outside.py'), undefined);
    try {
      await symlink(outside, join(root, 'linked.py'), 'file');
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        console.log('Windows did not grant test symlink creation. Containment assertion completed.');
        return;
      }
      throw error;
    }
    assert.equal(await readWorkspaceFile(root, 'linked.py'), undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
