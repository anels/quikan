import SwiftUI

struct PreferencesView: View {
    enum Tab: String {
        case general, appearance, markdown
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

            MarkdownPrefsView()
                .settingsPane()
                .tabItem { Label("Markdown", systemImage: "doc.text") }
                .tag(Tab.markdown)
        }
    }
}

private extension View {
    /// One grouped form per pane; the window takes the pane's own height.
    func settingsPane() -> some View {
        formStyle(.grouped)
            .frame(width: 500)
            .fixedSize(horizontal: false, vertical: true)
            // Keep the form below the toolbar so a fractional safe-area inset
            // cannot make a fitted pane appear scrollable.
            .padding(.top, 1)
    }
}
