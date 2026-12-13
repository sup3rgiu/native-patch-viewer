import * as vscode from 'vscode';
import { PatchError, parseUnifiedPatch, type PatchFile } from './patch';
import { maxPaddingPerFile, maxPaddingPerPatch, reconstructStandalone } from './reconstruct';
import { displayPath, scheme, VirtualDocuments } from './virtualDocuments';
import { readWorkspaceFile, workspaceRoots } from './workspaceFiles';
import { resolveWorkspaceText } from './workspacePatch';

const patchExtension = /\.(diff|patch)$/i;
const maxWorkspaceCharacters = 16 * 1024 * 1024;
const lookupBatchSize = 8;

export function activate(context: vscode.ExtensionContext): void {
  const documents = new VirtualDocuments();
  context.subscriptions.push(documents, vscode.commands.registerCommand('nativePatchViewer.open', async (resource?: unknown) => {
    try {
      await openPatch(resource, documents);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`Native Patch Viewer: ${message}`);
    }
  }));
}

async function openPatch(resource: unknown, documents: VirtualDocuments): Promise<void> {
  const active = vscode.window.activeTextEditor?.document.uri;
  let uri = resource instanceof vscode.Uri ? resource : active;
  if (!uri || uri.scheme === scheme || !patchExtension.test(uri.path)) {
    const selection = await vscode.window.showOpenDialog({
      title: 'Open Patch in Native Diff Editor',
      openLabel: 'Open Patch',
      canSelectMany: false,
      filters: { 'Unified patches': ['diff', 'patch'] },
    });
    uri = selection?.[0];
  }
  if (!uri) {
    return;
  }
  if (uri.scheme === scheme || !patchExtension.test(uri.path)) {
    throw new PatchError('Select a .diff or .patch file.');
  }

  const document = await vscode.workspace.openTextDocument(uri);
  const patch = parseUnifiedPatch(document.getText());
  const config = vscode.workspace.getConfiguration('nativePatchViewer', uri);
  const mode = config.get<string>('mode', 'auto');
  const preserve = config.get('preserveLineNumbers', true);
  const roots = mode === 'standalone' ? [] : await workspaceRoots();
  let remainingPadding = maxPaddingPerPatch;
  let remainingWorkspace = maxWorkspaceCharacters;
  let workspaceFallbacks = 0;
  let compactFiles = 0;
  const comparisons = [];

  for (let start = 0; start < patch.files.length; start += lookupBatchSize) {
    const batch = patch.files.slice(start, start + lookupBatchSize);
    const workspaceText = roots.length && remainingWorkspace > 0
      ? await Promise.all(batch.map(file => resolveWorkspaceText(file, roots, readWorkspaceFile)))
      : [];
    for (const [index, file] of batch.entries()) {
      const context = workspaceText[index];
      const characters = context ? context.original.length + context.modified.length : 0;
      if (context && characters <= remainingWorkspace) {
        remainingWorkspace -= characters;
        comparisons.push({ file, text: context });
        continue;
      }
      if (mode === 'workspace' && file.originalPath !== null && file.modifiedPath !== null) {
        workspaceFallbacks++;
      }
      const text = reconstructStandalone(file, preserve, Math.min(remainingPadding, maxPaddingPerFile));
      remainingPadding -= text.padding;
      compactFiles += Number(text.compact);
      comparisons.push({ file, text });
    }
  }

  const multi = comparisons.length > 1 || config.get('alwaysUseMultiDiff', false);
  const patchName = uri.path.split('/').pop()!;
  await documents.open(multi ? patchName : singleTitle(comparisons[0].file, patchName), comparisons, multi);

  const notices: string[] = [];
  if (patch.skippedBinary) {
    notices.push('Binary changes were skipped.');
  }
  if (workspaceFallbacks) {
    notices.push(`Standalone context was used for ${workspaceFallbacks} file(s) without a usable workspace match.`);
  }
  if (preserve && compactFiles) {
    notices.push(`Compact line numbering was used for ${compactFiles} file(s). Omitted ranges are labeled in the diff.`);
  }
  if (notices.length) {
    void vscode.window.showWarningMessage(`Native Patch Viewer: ${notices.join(' ')}`);
  }
}

function singleTitle(file: PatchFile, patchName: string): string {
  const original = file.originalPath === null ? undefined : displayPath(file.originalPath);
  const modified = file.modifiedPath === null ? undefined : displayPath(file.modifiedPath);
  const name = !original ? `${modified} (added)` : !modified ? `${original} (deleted)`
    : original === modified ? modified : `${original} → ${modified}`;
  return `${name} — ${patchName}`;
}
