import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { PatchFile } from './patch';
import type { FileText } from './reconstruct';

export const scheme = 'native-patch-viewer';
const closeGraceMs = 2_000;
const openGraceMs = 20_000;

type DiffResources = [label: vscode.Uri, original: vscode.Uri | undefined, modified: vscode.Uri | undefined];

interface Comparison {
  file: PatchFile;
  text: FileText;
}

interface Session {
  id: string;
  title: string;
  multi: boolean;
  contents: Map<string, string>;
  opening: boolean;
  seen: boolean;
  cleanup?: ReturnType<typeof setTimeout>;
}

export class VirtualDocuments implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly sessions = new Map<string, Session>();
  private readonly listeners: vscode.Disposable[];
  private pendingOpen = Promise.resolve();

  constructor() {
    this.listeners = [
      vscode.workspace.registerTextDocumentContentProvider(scheme, this),
      vscode.window.tabGroups.onDidChangeTabs(() => this.reconcileTabs()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.reconcileTabs()),
    ];
  }

  provideTextDocumentContent(uri: vscode.Uri): string | undefined {
    return this.sessions.get(sessionId(uri))?.contents.get(uri.toString());
  }

  open(title: string, comparisons: Comparison[], multi: boolean): Promise<void> {
    // Finish keeping each preview open before another patch can replace it.
    const opening = this.pendingOpen.then(() => this.openComparison(title, comparisons, multi));
    this.pendingOpen = opening.catch(() => {});
    return opening;
  }

  private async openComparison(title: string, comparisons: Comparison[], multi: boolean): Promise<void> {
    const id = randomUUID();
    const contents = new Map<string, string>();
    const resources = comparisons.map(({ file, text }, index): DiffResources => {
      const original = file.originalPath === null && multi ? undefined
        : documentUri(file.originalPath ?? file.modifiedPath!, id, index, 'original');
      const modified = file.modifiedPath === null && multi ? undefined
        : documentUri(file.modifiedPath ?? file.originalPath!, id, index, 'modified');
      if (original) {
        contents.set(original.toString(), text.original);
      }
      if (modified) {
        contents.set(modified.toString(), text.modified);
      }
      return [modified ?? original!, original, modified];
    });
    const session = {
      id, title: multi ? this.multiTitle(title) : title, multi, contents, opening: true, seen: false,
    };
    this.sessions.set(id, session);

    try {
      if (multi) {
        await vscode.commands.executeCommand('vscode.changes', session.title, resources);
        const active = vscode.window.tabGroups.activeTabGroup.activeTab;
        if (active?.isPreview && active.label.includes(session.title)) {
          await vscode.commands.executeCommand('workbench.action.keepEditor').then(undefined, () => {
            // A preview whose tab is already open still needs its virtual documents.
          });
        }
      } else {
        const [, original, modified] = resources[0];
        await vscode.commands.executeCommand('vscode.diff', original, modified, session.title, { preview: false });
      }
      session.opening = false;
      this.reconcileTabs();
    } catch (error) {
      this.release(session);
      throw error;
    }
  }

  dispose(): void {
    for (const listener of this.listeners) {
      listener.dispose();
    }
    for (const session of this.sessions.values()) {
      this.release(session);
    }
  }

  private multiTitle(patchName: string): string {
    const used = [
      ...vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => tab.label)),
      ...Array.from(this.sessions.values(), session => session.title),
    ];
    let title = `${patchName} · Native Patch Viewer`;
    for (let number = 2; used.some(label => label.includes(title)); number++) {
      title = `${patchName} (${number}) · Native Patch Viewer`;
    }
    return title;
  }

  private reconcileTabs(): void {
    const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs);
    const referenced = new Set<string>();
    const otherLabels: string[] = [];
    for (const tab of tabs) {
      if (tab.input instanceof vscode.TabInputTextDiff) {
        referenced.add(sessionId(tab.input.original));
        referenced.add(sessionId(tab.input.modified));
      } else if (tab.input instanceof vscode.TabInputText) {
        referenced.add(sessionId(tab.input.uri));
      } else {
        otherLabels.push(tab.label);
      }
    }

    for (const session of this.sessions.values()) {
      // Multi Diff has no stable typed tab input. VS Code displays the supplied title
      // inside its localized tab label, with a file-count suffix in English.
      const multiTab = session.multi && otherLabels.some(label => label.includes(session.title));
      if (referenced.has(session.id) || multiTab) {
        session.seen = true;
        clearTimeout(session.cleanup);
        session.cleanup = undefined;
      } else if (!session.opening && !session.cleanup) {
        session.cleanup = setTimeout(() => this.release(session), session.seen ? closeGraceMs : openGraceMs);
      }
    }
  }

  private release(session: Session): void {
    clearTimeout(session.cleanup);
    this.sessions.delete(session.id);
  }
}

export function displayPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\p{Cc}/gu, '�').replace(/^\/+|^(?:\.\/)+/g, '');
}

function documentUri(path: string, id: string, index: number, side: string): vscode.Uri {
  const cleanPath = displayPath(path).split('/').filter(segment => segment && segment !== '.')
    .map(segment => segment === '..' ? '…' : segment).join('/');
  return vscode.Uri.from({ scheme, path: `/${cleanPath || 'file'}`, query: `${id}.${index}.${side}` });
}

function sessionId(uri: vscode.Uri): string {
  return uri.scheme === scheme ? uri.query.split('.', 1)[0] : '';
}
