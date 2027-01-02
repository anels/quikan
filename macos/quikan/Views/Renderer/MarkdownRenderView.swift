import Combine
import SwiftUI
import WebKit

struct MarkdownRenderView: View {
    @State private var renderTask: Task<Void, Never>?
    @ObservedObject var documentVM: DocumentViewModel
    @ObservedObject var renderVM: RenderViewModel
    @ObservedObject var sidebarVM: SidebarViewModel
    /// Whether the editor pane is shown beside the preview; the scroll sync
    /// runs only while it is.
    var isEditorMode: Bool = false

    var body: some View {
        ZStack(alignment: .top) {
            ZStack(alignment: .bottomLeading) {
                WebRendererView(renderVM: renderVM, sidebarVM: sidebarVM)
                    .background(renderVM.theme.backgroundColor)

                if !renderVM.hoveredURL.isEmpty {
                    Text(renderVM.hoveredURL)
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 4))
                        .padding(6)
                        .transition(.opacity)
                }
            }
            .onReceive(
                documentVM.$text.removeDuplicates { $0.utf8.elementsEqual($1.utf8) }
            ) { newText in
                // Coalesce a keystroke burst into one re-render. The wait
                // scales with document size (renderDebounceMilliseconds).
                renderVM.documentTextChanged(newText)
                renderTask?.cancel()
                let delay = Self.renderDebounceMilliseconds(for: newText)
                renderTask = Task { [renderVM, documentVM] in
                    try? await Task.sleep(for: .milliseconds(delay))
                    guard !Task.isCancelled else { return }
                    renderVM.show(newText, folder: documentVM.fileURL?.deletingLastPathComponent())
                }
            }
            .onDisappear { renderTask?.cancel() }

            if renderVM.isPreviewInterrupted {
                PreviewInterruptedBanner {
                    renderVM.retryRendering(documentVM.text)
                }
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.15), value: renderVM.isPreviewInterrupted)
        .onAppear {
            renderVM.applyCurrentThemeAndFontSize()
            renderVM.setScrollSync(enabled: isEditorMode)
            renderVM.showDocument(documentVM.text, at: documentVM.fileURL)
        }
        // Move To and Save As change the folder without changing the text.
        .onChange(of: documentVM.fileURL) { _, fileURL in
            renderVM.showDocument(documentVM.text, at: fileURL)
        }
        .onChange(of: documentVM.forcedReloads) {
            renderVM.reloadDocument(documentVM.text)
        }
        .onChange(of: isEditorMode) { _, enabled in
            renderVM.setScrollSync(enabled: enabled)
        }
    }
}

/// Native rather than drawn in the web view, so it still shows when the
/// renderer is dead or empty. Stays until a render succeeds, not when the
/// alert is dismissed or Try Again is pressed.
private struct PreviewInterruptedBanner: View {
    let onTryAgain: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle")
                .foregroundColor(.orange)

            Text("preview_interrupted_message")
                .font(.callout)

            Spacer()

            Button("preview_try_again_button", action: onTryAgain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.regularMaterial)
        .cornerRadius(8)
        .shadow(radius: 4)
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }
}

extension MarkdownRenderView {

    /// Trailing-render wait in milliseconds, scaling with the document size so
    /// a burst of edits on a very large file coalesces into one re-render.
    static func renderDebounceMilliseconds(for text: String) -> Int {
        let length = text.utf16.count
        if length > 500_000 { return 500 }
        if length > 100_000 { return 300 }
        return 100
    }
}

