import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import * as vscode from 'vscode';

const maxSourceBytes = 4 * 1024 * 1024;

export async function workspaceRoots(): Promise<string[]> {
  const roots = await Promise.all((vscode.workspace.workspaceFolders ?? []).map(async ({ uri }) => {
    // Remote SSH and containers run this workspace extension on the remote filesystem host.
    if (uri.scheme !== 'file') {
      return undefined;
    }
    return realpath(uri.fsPath).catch(() => undefined);
  }));
  return [...new Set(roots.filter(root => root !== undefined))];
}

export async function readWorkspaceFile(root: string, path: string): Promise<string | undefined> {
  try {
    const candidate = vscode.Uri.joinPath(vscode.Uri.file(root), path);
    const canonical = await realpath(candidate.fsPath);
    const contained = relative(root, canonical);
    if (!contained || isAbsolute(contained) || contained === '..' || contained.startsWith(`..${sep}`)) {
      return undefined;
    }
    const uri = vscode.Uri.file(canonical);
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type !== vscode.FileType.File || stat.size > maxSourceBytes) {
      return undefined;
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.byteLength <= maxSourceBytes) {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    }
  } catch {
    // Missing files, permissions, unsupported encodings, and link failures use patch-only text.
  }
  return undefined;
}
