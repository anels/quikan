import SwiftUI

struct PreferencesView: View {
    enum Tab: String {
        case general, appearance, reading, editor, markdown

        @MainActor
        func restoreDefaults(in defaults: UserDefaults) {
            let keys: [String]
            switch self {
            case .general:
                keys = [DocumentViewModel.autoReloadKey, AppDelegate.showsWelcomeAfterLastCloseKey, "openMode"]
            case .appearance:
                AppearanceSnapshot().restore(to: defaults)
                return
            case .reading:
                keys = ["readingLineHeight", "paragraphSpacing", "wrapCodeBlocks", "outlineMaxLevel"]
            case .editor:
                keys = ["editorFont", "editorFontSize", "editorWordWrap", "syncScrolling"]
            case .markdown:
                keys = [RenderViewModel.pdfPageSizeKey, RenderViewModel.mathBracketDelimitersKey, RenderViewModel.showsFrontMatterKey]
            }
            for key in keys { defaults.removeObject(forKey: key) }
        }
    }

    /// Settings reopens on the pane last viewed.
    @AppStorage("settingsTab") private var selectedTab: Tab = .general

    var body: some View {
        TabView(selection: $selectedTab) {
            GeneralPrefsView()
                .settingsPane()
                .tabItem { Label("General", systemImage: "gearshape") }
                .tag(Tab.general)

            AppearancePrefsView()
                .settingsPane()
                .tabItem { Label("Appearance", systemImage: "paintbrush") }
                .tag(Tab.appearance)

            ReadingPrefsView()
                .settingsPane()
                .tabItem { Label("Reading", systemImage: "book") }
                .tag(Tab.reading)

            EditorPrefsView()
                .settingsPane()
                .tabItem { Label("Editor", systemImage: "square.and.pencil") }
                .tag(Tab.editor)

            MarkdownPrefsView()
                .settingsPane()
                .tabItem { Label("Markdown & Export", systemImage: "doc.text") }
                .tag(Tab.markdown)
        }
    }
}

private extension View {
    /// Let long forms scroll below the toolbar on smaller displays.
    func settingsPane() -> some View {
        formStyle(.grouped)
            .frame(width: 560)
            .frame(maxHeight: 520)
            .fixedSize(horizontal: false, vertical: true)
            // Keep the form below the toolbar so a fractional safe-area inset
            // cannot make a fitted pane appear scrollable.
            .padding(.top, 1)
    }
}

private struct ReadingPrefsView: View {
    @AppStorage("readingLineHeight") private var lineHeight = 1.6
    @AppStorage("paragraphSpacing") private var spacing = ParagraphSpacing.normal
    @AppStorage("wrapCodeBlocks") private var wrapCodeBlocks = false
    @AppStorage("outlineMaxLevel") private var outlineMaxLevel = 6
    @AppStorage(ReadingHistory.rememberKey) private var remember = true
    @State private var confirmingClear = false

    var body: some View {
        Form {
            Section {
                Picker("Line height", selection: $lineHeight) {
                    ForEach(14...20, id: \.self) { tenths in
                        let value = Double(tenths) / 10
                        Text(value, format: .number.precision(.fractionLength(1))).tag(value)
                    }
                }
                Picker("Paragraph spacing", selection: $spacing) {
                    Text("Compact").tag(ParagraphSpacing.compact)
                    Text("Standard").tag(ParagraphSpacing.normal)
                    Text("Relaxed").tag(ParagraphSpacing.relaxed)
                }
                Toggle("Wrap long lines in code blocks", isOn: $wrapCodeBlocks)
                Picker("Show headings through", selection: $outlineMaxLevel) {
                    ForEach(1...6, id: \.self) { level in
                        Text(verbatim: "H\(level)").tag(level)
                    }
                }
            }
            .onChange(of: ReadingStyle(lineHeight: lineHeight, paragraphSpacing: spacing, wrapCodeBlocks: wrapCodeBlocks)) {
                NotificationCenter.default.post(name: .readingStyleChanged, object: nil)
            }
            Section {
                Toggle(isOn: Binding(get: { remember }, set: { enabled in
                    remember = enabled
                    ReadingHistory.cancelPendingSaves(in: DocumentSession.defaults)
                })) {
                    Text("Remember reading positions")
                    Text("Stores positions for up to 200 files on this device. Turning this off stops saving and restoring positions. Saved positions are kept.")
                }
                Button("Clear Reading Positions…") { confirmingClear = true }
                    .confirmationDialog("Clear all reading positions?", isPresented: $confirmingClear, titleVisibility: .visible) {
                        Button("Clear Positions", role: .destructive) {
                            ReadingHistory.clear(in: DocumentSession.defaults)
                        }
                        Button("cancel_button", role: .cancel) {}
                    } message: {
                        Text("The recent files list and copies saved to show changes will be kept.")
                    }
            }
            Button("Reset Layout and Outline") { PreferencesView.Tab.reading.restoreDefaults(in: DocumentSession.defaults) }
        }
    }
}

private struct EditorPrefsView: View {
    @AppStorage("editorFont") private var family = ""
    @AppStorage(RenderViewModel.fontSizeKey) private var fontSize: Double = 16
    @AppStorage("editorFontSize") private var size = 0
    @AppStorage("editorWordWrap") private var wordWrap = true
    @AppStorage("syncScrolling") private var syncScrolling = true

    var body: some View {
        Form {
            Section {
                AppearancePrefsView.fontFamilyPicker("Editor font", defaultLabel: "System monospace", selection: $family)
                Picker("Size", selection: $size) {
                    Text(String(localized: "Use font size from Appearance") + " (\(Int(fontSize))pt)").tag(0)
                    Divider()
                    ForEach(10...32, id: \.self) { value in
                        Text("\(value)pt").tag(value)
                    }
                }
            }
            Section {
                Toggle("Wrap lines in the editor", isOn: $wordWrap)
                Toggle("Sync scrolling between editor and preview", isOn: $syncScrolling)
                    .onChange(of: syncScrolling) {
                        NotificationCenter.default.post(name: .syncScrollingChanged, object: nil)
                    }
            }
            Button("Reset This Tab") { PreferencesView.Tab.editor.restoreDefaults(in: DocumentSession.defaults) }
        }
    }
}
