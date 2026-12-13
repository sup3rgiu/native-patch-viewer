# Native Patch Viewer

Open `.diff` and `.patch` files in VS Code’s native diff editors. Review a patch shared by someone else, even when you don’t have their repository or source files.

## Open a patch

Right-click a `.diff` or `.patch` file in Explorer and choose **Open in Native Diff Editor**. If the patch is already open, click the diff icon in the editor toolbar or run **Native Patch Viewer: Open in Native Diff Editor** from the Command Palette.

## What you can review

- **One file or a whole patch.** Single-file patches open in the native Diff Editor. Multi-file patches open in one Multi Diff tab with collapsible file sections.
- **Familiar VS Code controls.** Use inline or side-by-side views, syntax highlighting, and change navigation.
- **Standard unified text patches.** Review patches from Git or other tools, including file additions, deletions, and renames.
- **Read-only comparisons.** The extension leaves your patch and source files untouched.

## See the surrounding code

When a saved workspace file matches the original or modified version described by the patch, the viewer shows the full file on both sides. If a match is unavailable, it shows the lines supplied by the patch and labels omitted regions. Very large gaps use compact line numbering.

Set **Native Patch Viewer › Mode** to `standalone` to use patch content only, or to `workspace` to get a notification when workspace context is unavailable. Enable **Always Use Multi Diff** to keep single-file reviews in the Multi Diff Editor too.
