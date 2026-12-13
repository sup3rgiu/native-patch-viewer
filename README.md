# Native Patch Viewer

Review `.diff` and `.patch` files in VS Code 1.86 or later. A single-file patch opens in the native Diff Editor. A multi-file patch opens in a single native Multi Diff Editor tab with collapsible file sections. Workspace matches show the full surrounding code. Standalone review works without Git or copies of the affected files.

## Install

Open **Extensions** in VS Code, search for **Native Patch Viewer**, and select **Install**. [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=sup3rgiu.native-patch-viewer)

```sh
code --install-extension sup3rgiu.native-patch-viewer
```

In Remote SSH and Dev Containers, install the extension in the remote extension host from the connected window to use workspace files there.

## Open a patch

- In Explorer, right-click a `.diff` or `.patch` file and select **Open in Native Diff Editor**.
- In an open patch text document, right-click and select the same command or click the diff icon in the editor title.
- In the Command Palette, run **Native Patch Viewer: Open in Native Diff Editor**. It uses the active patch document or prompts you to select a file.

Ordinary Explorer clicks open the patch as text. Use the Explorer context menu to open the native diff directly. VS Code's file-open associations target editor types, and the native diff commands take the two sides of a comparison. [Editor contributions](https://code.visualstudio.com/api/references/contribution-points#contributes.customEditors) · [Native diff commands](https://code.visualstudio.com/api/references/commands)

VS Code controls side-by-side and inline layouts, themes, syntax highlighting, change navigation, keyboard shortcuts, and whitespace handling. Enable **Diff Editor: Hide Unchanged Regions** to collapse long matching blocks automatically. Disable **Diff Editor: Ignore Trim Whitespace** to review changes that only affect leading or trailing whitespace.

## Settings

| Setting | Default | Behavior |
| --- | --- | --- |
| `nativePatchViewer.mode` | `auto` | Use a validated workspace match when available. `standalone` uses only patch text. `workspace` attempts the same lookup as `auto` and reports files that fall back to standalone reconstruction. |
| `nativePatchViewer.preserveLineNumbers` | `true` | Pad omitted ranges in standalone comparisons when their size and coordinates allow it. Turn off for compact comparisons. |
| `nativePatchViewer.alwaysUseMultiDiff` | `false` | Open even single-file patches in the Multi Diff Editor. |

## How reconstruction works

In standalone mode, context appears on both sides, removals on the original side, and additions on the modified side. Every omitted leading or internal range gets the same marker on both sides, showing the original and modified line ranges. Matching blank padding preserves both sets of hunk line numbers. A file uses a compact, one-marker-per-gap view when the omitted counts disagree or padding would exceed 20,000 lines per file or 200,000 across the patch, per side. The patch supplies no unseen trailing source lines.

Workspace mode checks the saved file at each safe relative path in the workspace roots. To infer the direction, it validates hunk text, coordinates, and end-of-file markers against both versions. A unique result supplies complete file context. Missing files, incompatible files, candidates that match ambiguously, and unsafe paths use standalone reconstruction. Absolute paths, traversal, and symbolic links resolving outside a workspace root are excluded. Workspace lookup uses UTF-8 files up to 4 MiB and limits retained workspace text to 16 Mi UTF-16 code units per patch. Remote SSH and Dev Containers use the filesystem of their workspace extension host.

The extension uses jsdiff for parsing and checks hunk ranges and file state before reconstruction. A read-only `TextDocumentContentProvider` supplies virtual URIs that retain filenames and extensions. The documented `vscode.diff` and `vscode.changes` commands show these buffers using VS Code's own diff algorithm. Snapshots are held in memory while their tabs are open and released after a short grace period. No source files are written. [Built-in commands](https://code.visualstudio.com/api/references/commands) · [Virtual documents](https://code.visualstudio.com/api/extension-guides/virtual-documents) · [VS Code 1.86 release notes](https://code.visualstudio.com/updates/v1_86)

Patch parsing and workspace lookup run in the VS Code extension host. The extension sends no telemetry or patch contents.

## Supported patches and limitations

- Standard unified text diffs work with or without Git headers. This includes multiple files, noncontiguous hunks, omitted hunk counts, paths with spaces, Git-quoted paths, creation, deletion, renames, empty files, LF and CRLF patch line endings, and end-of-file newline markers.
- Binary changes are skipped in mixed patches. Binary-only, combined merge diffs, context diffs, and malformed input produce an error. A metadata-only rename or mode change can show the paths and the absence of text. File mode bits are outside the scope of the text comparison.
- VS Code recomputes the diff. Repeated or blank lines and end-of-file changes may align differently from the original hunks. Compact views use the line ranges in the omission markers. Standalone views normalize line endings to LF, and workspace reconstruction falls back for mixed line endings.
- Workspace-based comparisons use saved UTF-8 files. Remote SSH and Dev Containers are designed to use workspace-host paths. Other virtual filesystem workspaces can use standalone mode in the desktop editor.
- A snapshot is tied to the open VS Code session. After closing it or reloading the window, open the patch again with the extension command.

## Develop, debug, and package

Use Node.js 22 or later for the development tools. Install dependencies and run the checks from the project directory.

```sh
npm ci
npm run build
npm run lint
npm test
npm run test:integration
npm run package
```

Press **F5** with **Run Native Patch Viewer** selected to launch the Extension Development Host. Open a test fixture or your own patch in that window. Select **Debug integration tests** to run the integration suite under the debugger.

The integration runner uses `@vscode/test-electron` and an isolated desktop VS Code profile. It downloads stable VS Code by default. Set `VSCODE_TEST_VERSION` to test a specific version, or set `VSCODE_EXECUTABLE_PATH` to use an installed desktop executable. Linux environments without a graphical session can run `xvfb-run -a npm run test:integration`.

`npm run package` creates `native-patch-viewer-<version>.vsix` in the project root using the [Marketplace README](README.marketplace.md). To test the packaged build, use **Extensions → … → Install from VSIX…** and select the generated file.

The R regression fixture exercises several directories, a filename containing spaces, and multiple hunks per file without Git metadata. It is a representative fixture created for this project.
