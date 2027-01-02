import CoreServices
import SwiftUI
import UniformTypeIdentifiers

struct GeneralPrefsView: View {
    @AppStorage("openMode") private var openMode = OpenMode.last
    @AppStorage(DocumentViewModel.restoreOnLaunchKey) private var restoreLastFile: Bool = true
    @AppStorage(DocumentViewModel.autoReloadKey) private var autoReload: Bool = true
    @AppStorage(AppDelegate.showsWelcomeAfterLastCloseKey) private var showsWelcomeAfterLastClose: Bool = false
    @AppStorage("appLanguage") private var appLanguage: String = AppLanguage.system
    @State private var isDefaultMarkdownApp = false

    var body: some View {
        Form {
            Section("Documents") {
                Picker("Open documents in", selection: $openMode) {
                    Text("Reading mode").tag(OpenMode.reading)
                    Text("Editing mode").tag(OpenMode.editor)
                    Text("Last used mode").tag(OpenMode.last)
                }
                Toggle("Reopen documents from last time on launch", isOn: $restoreLastFile)
                Toggle("Auto-reload file when changed on disk", isOn: $autoReload)
                Picker("After Closing the Last Document", selection: $showsWelcomeAfterLastClose) {
                    Text("Show Welcome Window").tag(LastWindowClosedAction.showWelcome.preferenceValue)
                    Text("Quit quikan").tag(LastWindowClosedAction.quit.preferenceValue)
                }
                .pickerStyle(.radioGroup)
            }

            Section {
                Picker(selection: $appLanguage) {
                    Text("System").tag(AppLanguage.system)
                    Text(verbatim: "English").tag("en")
                    Text(verbatim: "日本語").tag("ja")
                    Text(verbatim: "简体中文").tag("zh-Hans")
                    Text(verbatim: "Español").tag("es")
                    Text(verbatim: "Deutsch").tag("de")
                    Text(verbatim: "한국어").tag("ko")
                    Text(verbatim: "繁體中文").tag("zh-Hant")
                } label: {
                    Text("Language")
                    Text("Takes effect after you quit and reopen quikan.")
                }
                .onChange(of: appLanguage) { _, newValue in
                    AppLanguage.apply(newValue)
                }

                LabeledContent {
                    Button("Set as Default Markdown App") {
                        DefaultMarkdownApp.setAsDefault()
                        refreshDefaultStatus()
                    }
                    .disabled(isDefaultMarkdownApp)
                } label: {
                    Text("Default App")
                    Text(isDefaultMarkdownApp
                         ? String(localized: "quikan is the default app for .md and .markdown files.")
                         : String(localized: "Finder opens .md and .markdown files with the app you set here."))
                }
            }
            Button("Reset Open Mode, Auto-Reload, and Close Action") { PreferencesView.Tab.general.restoreDefaults(in: DocumentSession.defaults) }
        }
        .onAppear {
            refreshDefaultStatus()
        }
    }

    private func refreshDefaultStatus() {
        isDefaultMarkdownApp = DefaultMarkdownApp.isQuikanDefault()
    }
}

struct MarkdownPrefsView: View {
    @AppStorage(RenderViewModel.pdfPageSizeKey) private var pdfPageSizeRaw: String = PDFPageSize.a4.rawValue
    @AppStorage(RenderViewModel.mathBracketDelimitersKey) private var mathBracketDelimiters: Bool = false
    @AppStorage(RenderViewModel.showsFrontMatterKey) private var showsFrontMatter: Bool = false

    var body: some View {
        Form {
            // Pass the copy as a localized String. As a LocalizedStringKey it
            // would be read as Markdown and the backslashes of \( and \[
            // would vanish as escapes.
            Section("Math") {
                Toggle(isOn: $mathBracketDelimiters) {
                    Text(String(localized: "Treat \\( \\) and \\[ \\] as math delimiters"))
                    Text(String(localized: "When on, paired \\( \\) and \\[ \\] are shown as math, not brackets."))
                }
                .onChange(of: mathBracketDelimiters) { _, _ in
                    NotificationCenter.default.post(name: .mathOptionsChanged, object: nil)
                }
            }

            Section {
                Toggle(isOn: $showsFrontMatter) {
                    Text("Show front matter")
                    Text("The metadata at the top of a file is shown as a table above the text.")
                }
                .onChange(of: showsFrontMatter) { _, _ in
                    NotificationCenter.default.post(name: .frontMatterChanged, object: nil)
                }
            }

            Section("PDF") {
                Picker("Default Paper Size", selection: $pdfPageSizeRaw) {
                    ForEach(PDFPageSize.allCases, id: \.rawValue) { size in
                        Text(size.displayName).tag(size.rawValue)
                    }
                }
                .onChange(of: pdfPageSizeRaw) { _, newValue in
                    NotificationCenter.default.post(name: .pdfPageSizeChanged, object: newValue)
                }
            }
            Button("Reset This Tab") { PreferencesView.Tab.markdown.restoreDefaults(in: DocumentSession.defaults) }
        }
    }
}

/// Writes "AppleLanguages", which the system reads only at the next launch.
enum AppLanguage {
    static let system = "system"

    static func apply(_ code: String) {
        let defaults = UserDefaults.standard
        if code == system {
            defaults.removeObject(forKey: "AppleLanguages")
        } else {
            defaults.set([code], forKey: "AppleLanguages")
        }
    }
}

/// The system confirms a handler change with its own dialog; since macOS 12
/// the user must always approve it.
enum DefaultMarkdownApp {
    static func isQuikanDefault() -> Bool {
        currentHandler() == Bundle.main.bundleIdentifier
    }

    static func setAsDefault() {
        guard let bundleID = Bundle.main.bundleIdentifier else { return }
        // UTType.markdown alone may not cover a plain ".md" file, because
        // which UTI that extension resolves to depends on the system's
        // mapping; the extension-resolved types go in alongside it. (.txt is
        // left alone: the app keeps its declared alternate rank there, and
        // registering it would take over the user's global text-file
        // association.)
        for type in UTType.markdownFileTypes {
            LSSetDefaultRoleHandlerForContentType(
                type.identifier as CFString,
                .all,
                bundleID as CFString
            )
        }
    }

    private static func currentHandler() -> String? {
        guard let handler = LSCopyDefaultRoleHandlerForContentType(
            UTType.markdown.identifier as CFString,
            .all
        ) else { return nil }
        return handler.takeRetainedValue() as String
    }
}
