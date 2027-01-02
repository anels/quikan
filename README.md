<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/quikan-dark.png">
    <img src="docs/quikan.png" width="262" alt="quikan">
  </picture>
</h1>

quikan (快瞰) is a Markdown reader and editor for macOS and Windows. Open a local file to read it. Press **⌘E** on Mac or **Ctrl+E** on Windows to edit the source alongside the page. The outline and preview update as you type.

[Watch the Mac demo (MP4)](docs/video/quikan-en.mp4) · [Try the sample](#try-the-sample) · [Build for macOS](#build-for-macos) · [Build for Windows](#build-for-windows) · [Shortcuts](#keyboard-shortcuts)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-nord.png">
  <img src="docs/screenshot.png" alt="Night sky.md on macOS with the outline, Markdown source and preview of a moonlit lake and camera settings">
</picture>

## Try the sample

Open [Night sky.md](docs/example/Night%20sky.md) in quikan. Keep [ridge.svg](docs/example/ridge.svg) beside it so the illustration loads. Work on a copy if you want to save changes. For the video chapters and transcript, open [the demo page](docs/index.html) in a browser from your checkout.

1. **Edit a heading.** Open the editor and change `## Blue hour` to `## Blue hour by the lake`. Watch the outline and the heading above the green tip change together.
2. **Follow the shoot.** Choose **Camera settings** in the outline to see the exposure table and formula. Choose **Star trails** for a Python example and a Mermaid diagram.
3. **Pack the headlamp.** With the editor still open, select **Packing list**. Click the box next to **Red headlamp** in the preview. Its line in the editor changes to `- [x] Red headlamp`. Save with **⌘S** or **Ctrl+S**.
4. **Retrace a jump.** Follow **Back to camera settings** at the end of the note. Click the toolbar’s back arrow to return to the checklist.
5. **Try [Nord](docs/screenshot-nord.png).** Press **⌘K** or **Ctrl+K**, type `Nord` and press Return or Enter. [GitHub Light](docs/screenshot.png) shows the same note on a light background.

## Build an installer

After setting up your platform below, run the command from the repository root. Both apps bundle the preview from `shared/Web/`.

| Platform | Command | Installer directory |
| --- | --- | --- |
| macOS | `./macos/build-dmg.sh` | `macos/build/` |
| Windows | `npm --prefix windows run tauri build` | `windows/src-tauri/target/release/bundle/nsis/` |

## Build for macOS

Start at the repository root on macOS 14 or later with Xcode 16 or later and [XcodeGen](https://github.com/yonaskolb/XcodeGen) 2.49.1. The preview uses the system WebKit.

```sh
(cd macos && xcodegen generate)
open macos/quikan.xcodeproj
```

Select the **quikan** scheme and press **⌘R**. To install a local build, open the disk image that `./macos/build-dmg.sh` made and drag quikan to Applications. The default build skips Developer ID signing and notarization.

### Open files from Terminal on macOS

With `quikan.app` in `/Applications`, link the bundled launcher once. Replacing the app in the same location keeps the link working.

```sh
mkdir -p "$HOME/.local/bin"
ln -s /Applications/quikan.app/Contents/Resources/quikan "$HOME/.local/bin/quikan"
command -v quikan
```

If the link already exists, inspect it with `ls -l "$HOME/.local/bin/quikan"`. If the last command doesn't find that launcher, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` and open a new Terminal window.

```sh
quikan README.md "docs/example/Night sky.md"
```

Run `quikan` alone to bring the app forward, or `quikan .` to open the current folder. The Mac launcher checks every argument first. If one of them does not exist, nothing is opened.

## Build for Windows

Install Rust, Visual Studio C++ Build Tools, WebView2 and Node.js. Both JavaScript projects accept Node.js 22.22.2 or later in 22.x, 24.15.0 or later in 24.x, or 26 and later. CI uses Node.js 24. Run these commands in PowerShell from the repository root.

```powershell
cd windows
npm ci --engine-strict
npm run tauri dev
```

Stop the development app before you build the installer. The installer is not code-signed, so Windows SmartScreen may warn before it runs. Choose **More info**, then **Run anyway**, only for an installer you built or downloaded from this project's releases.

If `quikan.exe` is on your PATH, `quikan .` opens the current folder.

## Reading and editing

### Find a file or a passage

Open a folder with **⌥⌘O** or **Ctrl+Shift+O**. Its Markdown files appear in the sidebar. On Mac, hold **⌘** and click a file to open it in a new tab.

- **⇧⌘O** or **Ctrl+P** finds a file by name or path.
- **⇧⌘F** or **Ctrl+Shift+F** searches saved text in the folder. Save edits first. Files over 2 MiB are skipped.
- **⌘F** or **Ctrl+F** searches the pane you clicked. Click the preview for rendered text or the editor to include Markdown punctuation.

quikan remembers your place locally for up to 200 files. Reopen a file at the same path to resume. A link to a heading takes priority.

### Adjust the page

In [Settings > Appearance](docs/appearance.png), set **Maximum Page Width** on Mac or **Page Width** on Windows. The range is 480 to 1400 px and the default is 760 px. Turn on **Unlimited** for a wide diagram. Turn it off to restore the previous width.

On Mac, open a note and choose **Adjust Beside Document** in Appearance to try settings against the page. These changes apply to all documents. **Revert Appearance** undoes your adjustments. On Windows, **Revert Appearance** undoes what you changed since you opened Settings. On either platform, pick a theme in the toolbar or command palette to change just that window. **Use Settings Theme** returns to your default.

In **General**, choose whether to open documents for reading, for editing or in the last mode you used. In **Reading**, adjust paragraph spacing and line height, wrap long code blocks, limit the outline depth and manage saved reading positions. In **Editor**, set a separate font and size, wrap source lines or turn off synchronized scrolling. Choose PDF paper size in **Markdown & Export**.

### Keep your edits

With auto-reload on, saving elsewhere refreshes the preview. If you have unsaved edits, quikan asks first.

| What you want | macOS | Windows |
| --- | --- | --- |
| Keep editing your version | Keep My Version | Keep my changes |
| Discard your edits and read the file on disk | Discard and Reload | Reload from disk |

To keep both versions, keep your edits and use **Save As** with a different name. Use **Save As** to make a local copy of files on a network drive or, on Windows, in WSL. quikan cannot save those files in place.

### Review changes on Windows

When you reopen a file, a line beside a block marks new or edited text. A dash marks a deletion. Use **F7** and **Shift+F7** to move between changes. Once every change has been on screen, the file counts as read. Choose **Mark as Read** in the command palette to clear the marks immediately.

quikan keeps up to 200 reading snapshots on this PC, replacing the oldest first. A version over 2 MiB of text clears the previous snapshot for that file. Turn tracking off in **Settings > Reading** to delete the snapshots.

### Share a copy

Open the command palette and search for `HTML` to export a web page or `PDF` for a printable copy. On Mac, **⇧⌘E** exports HTML and **⇧⌘P** exports PDF.

## Keyboard shortcuts

| Action                             | macOS        | Windows                  |
| ---------------------------------- | ------------ | ------------------------ |
| New / Open                         | ⌘N / ⌘O      | Ctrl+N / Ctrl+O          |
| Open folder                        | ⌥⌘O          | Ctrl+Shift+O             |
| Open a file in the folder          | ⇧⌘O          | Ctrl+P                   |
| Find in folder                     | ⇧⌘F          | Ctrl+Shift+F             |
| Save / Save As                     | ⌘S / ⌥⇧⌘S    | Ctrl+S / Ctrl+Shift+S    |
| Reload                             | ⌘R           | Ctrl+R or F5             |
| Toggle editor                      | ⌘E           | Ctrl+E                   |
| Toggle sidebar                     | ⌃⌘S          | Ctrl+Shift+L             |
| Previous / next section in preview | ⌥↑ / ⌥↓      | Alt+↑ / Alt+↓            |
| Back / forward                     | ⌘[ / ⌘]      | Alt+← / Alt+→            |
| Command palette                    | ⌘K           | Ctrl+K                   |
| Find / Replace in editor           | ⌘F / ⌥⌘F     | Ctrl+F / Ctrl+H          |
| Next / previous match              | ⌘G / ⇧⌘G     | F3 / Shift+F3            |
| Next / previous change             | -            | F7 / Shift+F7            |
| Larger / smaller / reset text      | ⌘+ / ⌘− / ⌘0 | Ctrl++ / Ctrl+− / Ctrl+0 |
| Print                              | ⌘P           | Ctrl+Alt+P               |

On Mac, **⇧⌘S** duplicates the document. To add a link, select text in the editor and choose **Insert Link** from the command palette.

## Markdown examples

Put `[TOC]` in its own paragraph for a table of contents. Try `==check focus==` for a highlight or `[[Night sky#Star trails]]` for a link to a nearby note. Use a `mermaid` fence for diagrams and `$t = 300 / f$` for inline math. Enable LaTeX bracket delimiters, or a table of the front matter, in **Settings > Markdown & Export**.

Point at a heading in the preview and click the arrow on its left to fold the section.

**Help > quikan Help** on Mac, or **F1** on Windows, shows the examples rendered in the app. Browse the same source in [English](shared/Web/help/help.en.md) or [中文](shared/Web/help/help.zh.md). Other Markdown viewers may display extensions differently.

## Project

See [Contributing](AGENTS.md#contributing) for the project layout and [Run the tests](AGENTS.md#run-the-tests) for local checks.

quikan is released under the [MIT License](LICENSE). The bundled libraries keep their own licenses, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
