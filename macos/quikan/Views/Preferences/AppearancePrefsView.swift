import SwiftUI

/// Only appearance belongs to Revert. Preserve missing defaults as well as explicit choices.
@MainActor
struct AppearanceSnapshot {
    private static let keys = [
        ThemePreference.followKey, ThemePreference.fixedKey, ThemePreference.lightKey, ThemePreference.darkKey,
        PreviewPageWidth.widthKey, PreviewPageWidth.unlimitedKey, RenderViewModel.fontSizeKey,
        PreviewFont.bodyKey, PreviewFont.headingKey, PreviewFont.codeKey
    ]
    private let saved: [String: Any]

    init() { saved = [:] }

    init(_ defaults: UserDefaults) {
        var values: [String: Any] = [:]
        for key in Self.keys { values[key] = defaults.object(forKey: key) }
        saved = values
    }

    func restore(to defaults: UserDefaults) {
        let previousSize = defaults.double(forKey: RenderViewModel.fontSizeKey)
        for key in Self.keys {
            defaults.set(saved[key], forKey: key)
        }
        let center = NotificationCenter.default
        center.post(name: .previewThemeChanged, object: nil)
        center.post(name: .previewFontsChanged, object: nil)
        center.post(name: .previewPageWidthChanged, object: nil)
        let size = defaults.double(forKey: RenderViewModel.fontSizeKey)
        if size != previousSize { center.post(name: .previewFontSizeChanged, object: size > 0 ? size : 16.0) }
    }
}

struct AppearancePrefsView: View {
    var preview: DocumentSession? = nil
    var previewWidth: CGFloat = 0
    @State private var availableWidth: Int?
    @Environment(\.dismiss) private var dismiss
    @State private var original: AppearanceSnapshot?
    @State private var themePreference = ThemePreference.load(from: DocumentSession.defaults)
    @AppStorage(PreviewPageWidth.widthKey) private var pageWidth = PreviewPageWidth.defaultWidth
    @AppStorage(PreviewPageWidth.unlimitedKey) private var unlimitedWidth = false
    @AppStorage(RenderViewModel.fontSizeKey) private var fontSize: Double = 16
    @AppStorage(PreviewFont.bodyKey) private var bodyFont: String = ""
    @AppStorage(PreviewFont.headingKey) private var headingFont: String = ""
    @AppStorage(PreviewFont.codeKey) private var codeFont: String = PreviewFont.defaultCodeFont

    /// Enumerating fonts is expensive (every family, plus per-family member
    /// enumeration for the monospace test). body runs each render, so
    /// enumerate once and reuse.
    private static let fontFamilies: [String] = NSFontManager.shared.availableFontFamilies.sorted {
        $0.localizedStandardCompare($1) == .orderedAscending
    }

    /// Families where every face is monospaced. A family with exactly one
    /// monospaced face (Osaka-Mono in Osaka) is excluded: naming the family
    /// would pick a non-monospaced face.
    private static let monospacedFamilyNames: Set<String> = {
        let manager = NSFontManager.shared
        let fixedPitchNames = Set(manager.availableFontNames(with: .fixedPitchFontMask) ?? [])
        return Set(manager.availableFontFamilies.filter { family in
            let names = (manager.availableMembers(ofFontFamily: family) ?? []).compactMap { $0.first as? String }
            return !names.isEmpty && names.allSatisfy(fixedPitchNames.contains)
        })
    }()

    private var codeFontChoices: PreviewFont.CodeFontChoices {
        PreviewFont.codeFontChoices(
            families: Self.fontFamilies,
            monospaced: Self.monospacedFamilyNames,
            current: codeFont
        )
    }

    var body: some View {
        Form {
            if let preview {
                Section {
                    Text("Changes apply to all documents.").foregroundStyle(.secondary)
                    TemporaryThemeNotice(renderer: preview.renderer)
                }
            } else if let session = DocumentSession.frontDocument {
                Button {
                    session.appearancePreview = AppearanceSnapshot(DocumentSession.defaults)
                    dismiss()
                    session.window?.makeKeyAndOrderFront(nil)
                } label: {
                    Label("Adjust Beside Document", systemImage: "sidebar.right")
                }
                .help(Text(verbatim: session.document.saveName))
                TemporaryThemeNotice(renderer: session.renderer, documentName: session.document.saveName)
            }

            Section("Theme") {
                Toggle("Follow System Appearance", isOn: $themePreference.followsSystem)

                if themePreference.followsSystem {
                    themePicker("Light Theme", selection: $themePreference.light, themes: MarkdownTheme.lightThemes)
                    themePicker("Dark Theme", selection: $themePreference.dark, themes: MarkdownTheme.darkThemes)
                } else {
                    themePicker("Theme", selection: $themePreference.fixed, themes: MarkdownTheme.all)
                    Text(verbatim: themePreference.rememberedThemes)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }

            Section("Maximum Page Width") {
                HStack {
                    Toggle("Unlimited", isOn: $unlimitedWidth)
                    Spacer()
                    Slider(value: Binding(
                        get: { Double(PreviewPageWidth.clamped(pageWidth)) },
                        set: { pageWidth = Int($0) }
                    ), in: Double(PreviewPageWidth.range.lowerBound)...Double(PreviewPageWidth.range.upperBound), step: 20) {
                        Text("Page Width")
                    }
                    .labelsHidden()
                    .frame(maxWidth: 190)
                    .disabled(unlimitedWidth)
                    Text("\(PreviewPageWidth.clamped(pageWidth)) px")
                        .monospacedDigit()
                        .frame(width: 62, alignment: .trailing)
                        .opacity(unlimitedWidth ? 0 : 1)
                }
                if let preview {
                    if let availableWidth {
                        Text(verbatim: String(format: NSLocalizedString("available_width_format", comment: ""), availableWidth))
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    Button("View Without Panel") { preview.comparingWidth = true }
                        .task(id: previewWidth) {
                            guard let web = preview.renderer.webView,
                                  let width = await WKWebViewRendererBridge.availableWidth(in: web),
                                  !Task.isCancelled else { return }
                            availableWidth = width
                        }
                }
            }
            .onChange(of: unlimitedWidth ? nil : pageWidth) { _, _ in
                NotificationCenter.default.post(name: .previewPageWidthChanged, object: nil)
            }

            Section("Font") {
                LabeledContent("Size") {
                    HStack {
                        // Not with onChange(of: fontSize). Toolbar and ⌘+ changes are
                        // saved under the same key, so they notify too and a
                        // window-local change would leak to every window.
                        Slider(value: Binding(
                            get: { fontSize },
                            set: { newValue in
                                fontSize = newValue
                                NotificationCenter.default.post(name: .previewFontSizeChanged, object: newValue)
                            }
                        ), in: 10 ... 32, step: 1)
                        .labelsHidden()
                        Text("\(Int(fontSize))pt")
                            .monospacedDigit()
                            .frame(width: 44, alignment: .trailing)
                    }
                    .frame(maxWidth: 260)
                }

                Self.fontFamilyPicker("Body Font", defaultLabel: "System", selection: $bodyFont)
                Self.fontFamilyPicker("Heading Font", defaultLabel: "Same as Body", selection: $headingFont)

                let choices = codeFontChoices
                Picker("Code Font", selection: $codeFont) {
                    if let unavailable = choices.unavailable {
                        Text(unavailable).tag(unavailable)
                        Divider()
                    }
                    ForEach(choices.monospaced, id: \.self) { name in
                        Text(name).tag(name)
                    }
                    if !choices.monospaced.isEmpty {
                        Divider()
                    }
                    ForEach(choices.others, id: \.self) { name in
                        Text(name).tag(name)
                    }
                }
            }
            if preview == nil { adjustmentActions }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if preview != nil {
                adjustmentActions
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.bar)
                    .overlay(alignment: .top) { Divider() }
            }
        }
        .onChange(of: [bodyFont, headingFont, codeFont]) { _, _ in
            NotificationCenter.default.post(name: .previewFontsChanged, object: nil)
        }
        .onAppear {
            original = preview?.appearancePreview ?? AppearanceSnapshot(DocumentSession.defaults)
            themePreference = ThemePreference.load(from: DocumentSession.defaults)
        }
        .onReceive(NotificationCenter.default.publisher(for: .previewThemeChanged)) { _ in
            themePreference = ThemePreference.load(from: DocumentSession.defaults)
        }
        .onChange(of: themePreference) { _, newValue in
            guard newValue != ThemePreference.load(from: DocumentSession.defaults) else { return }
            newValue.save(to: DocumentSession.defaults)
            NotificationCenter.default.post(name: .previewThemeChanged, object: nil)
        }
    }

    private var adjustmentActions: some View {
        HStack {
            Button("Revert Appearance") { original?.restore(to: DocumentSession.defaults) }
            Spacer()
            if let preview {
                Button("Done") { preview.appearancePreview = nil }
            } else {
                Button("Reset This Tab") { PreferencesView.Tab.appearance.restoreDefaults(in: DocumentSession.defaults) }
            }
        }
    }

    static func fontFamilyPicker(_ title: LocalizedStringKey, defaultLabel: LocalizedStringKey, selection: Binding<String>) -> some View {
        let family = selection.wrappedValue
        return Picker(title, selection: selection) {
            Text(defaultLabel).tag("")
            if !family.isEmpty, !Self.fontFamilies.contains(family) {
                Text(family).tag(family)
            }
            Divider()
            ForEach(Self.fontFamilies, id: \.self) { name in
                Text(name).tag(name)
            }
        }
    }

    private func themePicker(
        _ label: LocalizedStringKey,
        selection: Binding<MarkdownTheme>,
        themes: [MarkdownTheme]
    ) -> some View {
        Picker(label, selection: selection) {
            ForEach(themes) { theme in
                Text(theme.displayName).tag(theme)
            }
        }
    }
}

private struct TemporaryThemeNotice: View {
    @ObservedObject var renderer: RenderViewModel
    var documentName: String?

    var body: some View {
        if renderer.windowThemeOverride != nil {
            LabeledContent {
                Button("Use Settings Theme") { renderer.useSettingsTheme() }
            } label: {
                if let documentName { Text(verbatim: documentName).lineLimit(1) }
                Text("This window uses a temporary theme.")
            }
        }
    }
}
