import SwiftUI

struct MainToolbar: ToolbarContent {
    @ObservedObject var session: DocumentSession

    private var documentVM: DocumentViewModel { session.document }
    private var renderVM: RenderViewModel { session.renderer }

    var body: some ToolbarContent {
        ToolbarItemGroup(placement: .navigation) {
            Button { session.perform(.back) } label: {
                Label("Back", systemImage: "chevron.backward")
            }
            .help("Back")
            .disabled(!renderVM.canGoBack)
            Button { session.perform(.forward) } label: {
                Label("Forward", systemImage: "chevron.forward")
            }
            .help("Forward")
            .disabled(!renderVM.canGoForward)
        }

        ToolbarItemGroup(placement: .primaryAction) {
            Button {
                session.perform(.toggleEditor)
            } label: {
                Label("Editor", systemImage: documentVM.isReadOnly ? "pencil.slash" : "pencil")
            }
            // String literals through a ternary become plain String and skip translation, so pass the key instead.
            .help(documentVM.isReadOnly
                ? LocalizedStringKey("Toggle Editor Mode (⌘E). This file is read-only and can't be edited.")
                : LocalizedStringKey("Toggle Editor Mode (⌘E)"))
            .disabled(!documentVM.hasDocument)

            // A read-only file has nothing to save, so the button exists only
            // while the file is editable.
            if session.isEditorMode && !documentVM.isReadOnly {
                Button {
                    session.perform(.save)
                } label: {
                    Label("Save", systemImage: "square.and.arrow.down")
                }
                .disabled(!documentVM.isDirty)
                .help("Save (⌘S)")
            }
        }

        ToolbarItem(id: "quikan.fontSize", placement: .primaryAction) {
            HStack(spacing: 0) {
                Button {
                    session.perform(.decreaseFontSize)
                } label: {
                    Label("Decrease Font Size", systemImage: "minus")
                        .labelStyle(.iconOnly)
                        .frame(width: 22)
                }
                .accessibilityLabel("Decrease Font Size")
                .help("Decrease Font Size (⌘-)")

                Button {
                    session.perform(.resetFontSize)
                } label: {
                    Text("\(Int(renderVM.fontSize))")
                        .monospacedDigit()
                        .font(.caption)
                        .frame(width: 20)
                }
                .accessibilityLabel("Reset Font Size")
                .accessibilityValue(Text("\(Int(renderVM.fontSize))"))
                .help("Reset Font Size (⌘0)")

                Button {
                    session.perform(.increaseFontSize)
                } label: {
                    Label("Increase Font Size", systemImage: "plus")
                        .labelStyle(.iconOnly)
                        .frame(width: 22)
                }
                .accessibilityLabel("Increase Font Size")
                .help("Increase Font Size (⌘+)")
            }
            .buttonStyle(.borderless)
            .padding(.horizontal, 6)
            .modifier(GlassCapsule())
        }
        .withoutSharedGlass()

        ToolbarItemGroup(placement: .primaryAction) {
            Menu {
                ThemeChoices(
                    followsSettings: renderVM.windowThemeOverride == nil, pinned: renderVM.windowThemeOverride
                ) { session.perform(.selectTheme($0)) }
            } label: {
                // Show the theme actually on screen, so the state is visible without opening the menu.
                Label(renderVM.theme.displayName, systemImage: "paintpalette")
            }
            .help("Select Theme")

            // ⇧⌘P, ⇧⌘E and ⌘P are assigned to the menu bar's Export / File menus
            Menu {
                Button("Export as PDF…") { session.perform(.export(.pdf)) }

                Button("Export as HTML…") { session.perform(.export(.html)) }

                Divider()

                Button("Print…") { session.perform(.export(.print)) }
            } label: {
                Label("Export", systemImage: "square.and.arrow.up")
            }
            .help("Export or Print")
            .disabled(!documentVM.hasDocument)
        }
    }
}

private extension ToolbarContent {
    // Not ToolbarSpacer: in a WindowGroup window SwiftUI moves the spacers to
    // the front of the toolbar, and the item joins its neighbour's glass.
    @ToolbarContentBuilder
    func withoutSharedGlass() -> some ToolbarContent {
        #if compiler(>=6.2) // Xcode 16 has no macOS 26 SDK.
        if #available(macOS 26, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
        #else
        self
        #endif
    }
}

private struct GlassCapsule: ViewModifier {
    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(macOS 26, *) {
            content.frame(height: 36).glassEffect(.regular, in: .capsule)
                .padding(.horizontal, 4) // the gap between the system's own capsules
        } else {
            content
        }
        #else
        content
        #endif
    }
}
