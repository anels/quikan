import AppKit
import SwiftUI

private final class WindowAttachView: NSView {
    var onAttach: ((NSWindow) -> Void)?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window {
            onAttach?(window)
        }
    }
}

struct WindowCloseInterceptor: NSViewRepresentable {
    let session: DocumentSession

    private var documentVM: DocumentViewModel { session.document }

    func makeNSView(context _: Context) -> NSView {
        let view = WindowAttachView()
        let documentVM = documentVM
        // Registering on landing in the window lets later restored windows be
        // placed relative to this one (updateNSView's registration is async
        // and can miss the moment).
        view.onAttach = { window in
            documentVM.registerWindow(window)
            // Give the WindowGroup's first window the same tab identifier a window made by AppDelegate gets
            window.tabbingIdentifier = DocumentWindowRegistry.tabbingIdentifier
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        context.coordinator.documentVM = documentVM
        context.coordinator.exportVM = session.exporter
        let session = session
        let documentVM = documentVM
        DispatchQueue.main.async {
            // Do not re-register on updates after the window closed
            guard let window = nsView.window, !context.coordinator.didClose else { return }
            window.delegate = context.coordinator
            session.window = window
            // A window made by AppDelegate can become key before it reaches
            // the session, so report that share here. Do not call when nothing
            // changed: update refreshes published values, which ripples into
            // menu revalidation.
            let summary = Coordinator.KeyStateSummary(
                owner: ObjectIdentifier(documentVM),
                isKey: window.isKeyWindow,
                isReadOnly: documentVM.isReadOnly
            )
            if summary != context.coordinator.lastKeyState {
                context.coordinator.lastKeyState = summary
                KeyDocumentState.shared.update(
                    owner: documentVM,
                    isKey: window.isKeyWindow,
                    isReadOnly: documentVM.isReadOnly
                )
            }
            // Re-apply on every update, so a SwiftUI-imposed identifier on the WindowGroup window cannot erase it
            if window.tabbingIdentifier != DocumentWindowRegistry.tabbingIdentifier {
                window.tabbingIdentifier = DocumentWindowRegistry.tabbingIdentifier
            }
            // Register as a per-call urlProvider, because the file on screen can change
            documentVM.registerWindow(window)
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(documentVM: documentVM, exportVM: session.exporter)
    }

    final class Coordinator: NSObject, NSWindowDelegate {
        struct KeyStateSummary: Equatable {
            let owner: ObjectIdentifier
            let isKey: Bool
            let isReadOnly: Bool
        }

        var documentVM: DocumentViewModel
        var exportVM: ExportViewModel?
        private(set) var didClose = false
        var lastKeyState: KeyStateSummary?

        init(documentVM: DocumentViewModel, exportVM: ExportViewModel? = nil) {
            self.documentVM = documentVM
            self.exportVM = exportVM
        }

        func windowWillClose(_ notification: Notification) {
            didClose = true
            // Remove a closed window from the registry at once. Waiting for the
            // weak reference to die would fail to front the existing window
            // when the same file is reopened immediately after closing.
            if let window = notification.object as? NSWindow {
                DocumentWindowRegistry.shared.register(window: window, url: nil)
            }
            // Keep the closed window's read-only state from leaving Save disabled in the menu
            KeyDocumentState.shared.windowClosed(owner: documentVM)
            NotificationCenter.default.post(
                name: .documentWindowWillClose,
                object: nil,
                userInfo: ["hasDocument": documentVM.hasDocument]
            )
            documentVM.forgetClosedDocument()
        }

        func windowShouldClose(_ window: NSWindow) -> Bool {
            // AppDelegate also consults this method before terminating the process.
            guard exportVM?.isExporting != true else {
                window.makeKeyAndOrderFront(nil)
                return false
            }
            guard documentVM.isDirty else { return true }

            window.makeKeyAndOrderFront(nil)
            // Closing a tab group confirms on background tabs too, so bring the tab forward to make clear which one is being confirmed
            if let tabGroup = window.tabGroup, tabGroup.selectedWindow !== window {
                tabGroup.selectedWindow = window
            }

            return documentVM.confirmClose()
        }
    }
}
