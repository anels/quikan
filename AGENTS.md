# AGENTS.md

quikan (快瞰) is a Markdown reader and split-view editor for macOS and Windows. Keep changes small, focused and verified. If a requirement is ambiguous or a check keeps failing, stop and ask a human.

## Contributing

To run the app, follow the [macOS](README.md#build-for-macos) or [Windows](README.md#build-for-windows) build instructions.

Add a regression test for the affected user action. For shared preview changes, check both apps and the Windows bridge in `host-shim.js`.

### Repository layout

- **macOS** uses SwiftUI, AppKit and WKWebView. App code lives in `macos/quikan/`, tests in `macos/quikanTests/` and UI strings in `macos/quikan/*.lproj/`. The Terminal launcher is `macos/quikan/Resources/quikan`.
- **XcodeGen** reads `macos/project.yml` for both targets, build settings and entitlements. Regenerate `macos/quikan.xcodeproj/` with `(cd macos && xcodegen generate)`. Never hand-edit `project.pbxproj`.
- **Windows** uses Tauri 2 with TypeScript and CodeMirror in `windows/src/`. In `windows/src-tauri/src/`, `document.rs` reads and saves files, `paths.rs` limits file access, and `protocol.rs` and `host-shim.js` connect the sandboxed preview.
- **Both apps** bundle `shared/Web/`. The classic scripts in `js/` share `window.QuikanParts`. List each script exactly once in `renderer.html`, in dependency order before `quikan.js`. The jsdom tests live in `shared/e2e/`, run by `shared/renderer-e2e.js`.
- **Documentation** includes the demo page and sample files in `docs/` and the help pages in `shared/Web/help/`, which both apps show. Where the wording is for the Mac, write `<mac>Mac text</mac><!--win:Windows text-->`: the Mac shows the first half and Windows the second. Do not start the mark with a comment, because Markdown takes a line that starts with one for an HTML block. Compare the [English](shared/Web/help/help.en.md) and [Chinese](shared/Web/help/help.zh.md) examples in quikan. Open `docs/index.html` in a browser and try the [sample](docs/example/Night%20sky.md). Both apps ship `THIRD_PARTY_NOTICES.md` with the bundled libraries.

## Run the tests

Start at the repository root unless a step specifies another directory. The shared renderer suite must pass before every commit. Run XCTest for Swift or `macos/project.yml` changes; on a machine without Xcode, say it was not run and let CI cover it. For Windows changes, run the Windows checks too. CI uses the Node.js version in `.node-version` for both JavaScript projects. The [Windows build instructions](README.md#build-for-windows) list the other supported versions.

### macOS

XCTest requires a Mac with Xcode 16 or later. Run XcodeGen 2.49.1 after changing `macos/project.yml` or adding or removing Swift files. Include the regenerated project in the change. CI regenerates it and checks for differences. Without XcodeGen, put a new test class in an existing test file and say so.

```sh
(cd macos && xcodegen generate)
xcodebuild test -project macos/quikan.xcodeproj -scheme quikan -destination 'platform=macOS'
```

### Shared renderer

```sh
npm ci --engine-strict --prefix shared
npm run lint --prefix shared
node shared/renderer-e2e.js
```

The jsdom suite runs without Xcode. It uses a stand-in for diagram drawing. For Mermaid changes, open a document with a real diagram in the app as well.

Vendored libraries are pinned in `shared/package.json`; `node shared/check-vendor-notices.js` (after `npm ci --prefix shared`) checks that `vendor/` matches them and that `THIRD_PARTY_NOTICES.md` lists the versions. To bump one, change the pin, run `node shared/check-vendor-notices.js --write` (it also patches marked), and update the notices and license texts. Shiki is built: after a Shiki or esbuild bump run `node shared/build-shiki.mjs` and put the printed SHA-256 and versions in the notices. gemoji is not on npm, so only its version is checked. A new vendored file needs a rule in the check script.

### Windows

The Rust host embeds the shared renderer in `shared/Web/`, not the built frontend, so its tests need no `npm run build`. CI also fails on unformatted Rust and on any clippy warning.

```powershell
cd windows
npm ci --engine-strict
npm test
npm run build
cd src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

To exercise a real WebView2 window, run the last two steps of the [Windows workflow](.github/workflows/desktop.yml) from `windows/`.

```powershell
npm run tauri build -- --no-bundle
npm run e2e -- src-tauri/target/release/quikan.exe
```

### Check a committed snapshot

Run [`scripts/verify-clean-checkout.sh`](scripts/verify-clean-checkout.sh) from the repository root in Bash. It exports `HEAD` to a temporary directory, then runs the vendor notices and shared strings checks, the renderer suite, Windows tests, frontend build, and the Rust format, clippy and test steps. Local edits stay out of that copy. Run XCTest separately.

Use `SKIP_RUST=1 scripts/verify-clean-checkout.sh` to skip the Rust steps.

## Windows shell rules

- The preview frame stays `sandbox="allow-scripts allow-modals"`, without `allow-same-origin`: it must not reach the app's commands.
- File paths never come from the web view as absolute paths. Rust takes them from the command line, a dialog, a drop, or a link that passed `paths::link_action`; the folder tree and search accept only relative paths, resolved through `paths::resolve_in_base` inside the open folder.
- A new `Quikan.*` call or message handler name must also be added to `host-shim.js`.

## Renderer pipeline rules

`shared/Web/` is a sandboxed-style pipeline with a strict contract:

- `renderer.html` enforces a restrictive Content-Security-Policy. Do not loosen it.
- All rendered HTML passes through DOMPurify before insertion.
- Local images and media are served through the custom `quikan-local://` scheme (`LocalSchemeHandler.swift` on the Mac, `protocol.rs` on Windows), which enforces path security and serves only media types. Keep new resource access inside it. The Mac type list must contain every entry of `media_mime`, and a test checks this.
- Renderer behavior changes require a matching e2e test in `shared/e2e/`. Search matching is deliberately duplicated: the preview's `findMatches` in `quikan-search.js`, the Mac editor's `EditorSearchController.ranges` and the Windows editor's `searchPattern` in `text.ts`. Their suites run the shared cases in `shared/fixtures/search-matches.json`; when you change one side, change the other and those cases with it. Word count and Markdown formatting are duplicated the same way (`text.ts` and Swift `WordCount`/`MarkdownFormat`) and share `shared/fixtures/word-count.json` and `markdown-format.json`.

## Conventions

- Swift 5.9, macOS 14 deployment target. SwiftUI preferred; AppKit where SwiftUI cannot reach.
- Code comments in this codebase are written in English.
- Every user-visible string goes through `Localizable.strings`. Keep every locale (`en`, `ja`, `zh-Hans`, `zh-Hant`, `es`, `de`, `ko`) in exact key parity; adding a key to one means adding it to all of them. Strings that both apps word the same live once for Windows in `windows/src/shared-strings.json`; `node scripts/check-strings.js` compares them with the Mac's files. Wording that follows each platform's own usage stays in `i18n.ts`.
- Entitlements: only edit `quikan.entitlements` through `entitlements.properties` in `macos/project.yml`, or regeneration silently drops your keys.
- Commit messages follow commitlint with the Conventional Commits format `type(scope): subject`. Types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` and `revert`. The scope is optional and names the area, such as `windows`, `toolbar` or `renderer`. The subject is short and imperative.

## Boundaries

- Do not hand-edit anything under `shared/Web/vendor/`; the scripts above write it.
- Do not bump a vendored library without updating `THIRD_PARTY_NOTICES.md` (versions and license texts) at the same time.
- Do not weaken the CSP, DOMPurify usage, or the `quikan-local://` path and type checks; the app is not App-Sandboxed, so the renderer is the security boundary.
- The update-check URLs live in `macos/quikan/Utilities/UpdateChecker.swift` and are part of the app's behavior, not documentation.

## Release Process

When a feature that could become a release is complete, point at the next step explicitly ("next is a notarized release"); do not leave notarization to be asked about later. The notarized build and upload steps live in the maintainer's personal `quikan-release` skill, because `build-notarize.sh` is gitignored.

## Before you finish

Run the checks in [Run the tests](#run-the-tests) that match the change, regenerate the project if `macos/project.yml` changed, and keep `Localizable.strings` in key parity. Say which suites did not run.
