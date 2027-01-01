import AppKit
import Combine

/// Whether running as a unit-test host. NSClassFromString is checked too,
/// because some runners never set XCTestConfigurationFilePath.
enum TestEnvironment {
    static let isRunningUnitTests =
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
        || ProcessInfo.processInfo.environment["XCTestBundlePath"] != nil
        || ProcessInfo.processInfo.environment["XCTestSessionIdentifier"] != nil
        || NSClassFromString("XCTestCase") != nil
}

extension URL {
    /// The file alone, without the heading a link led to.
    var withoutFragment: URL { fragment == nil ? self : URL(fileURLWithPath: path) }
}

/// Where the recents list is recorded. NSDocumentController in production, swapped for a fake in tests.
@MainActor
protocol RecentDocumentControlling: AnyObject {
    var recentDocumentURLs: [URL] { get }
    func noteNewRecentDocumentURL(_ url: URL)
    func clearRecentDocuments(_ sender: Any?)
}

extension NSDocumentController: RecentDocumentControlling {}

/// SwiftUI menus do not observe NSDocumentController changes, so the list is
/// re-read and published on every record, every clear and every activation.
@MainActor
final class RecentDocuments: ObservableObject {
    static let shared = RecentDocuments(controller: defaultController())

    @Published private(set) var urls: [URL] = []

    private let controller: RecentDocumentControlling
    private var didBecomeActiveObserver: AnyCancellable?

    init(controller: RecentDocumentControlling, notificationCenter: NotificationCenter = .default) {
        self.controller = controller
        urls = controller.recentDocumentURLs
        // Follow changes made outside this app too (a clear from another app)
        didBecomeActiveObserver = notificationCenter
            .publisher(for: NSApplication.didBecomeActiveNotification)
            .sink { [weak self] _ in
                self?.reload()
            }
    }

    func note(url: URL) {
        controller.noteNewRecentDocumentURL(url.withoutFragment)
        urls = controller.recentDocumentURLs
    }

    func clear() {
        controller.clearRecentDocuments(nil)
        urls = controller.recentDocumentURLs
    }

    private func reload() {
        let latest = controller.recentDocumentURLs
        if latest != urls {
            urls = latest
        }
    }

    var welcomeItems: [(url: URL, title: String)] {
        let recent = Array(urls.prefix(3))
        return Array(zip(recent, Self.menuTitles(for: recent)))
    }

    /// The menu item's name. When several files in the list share a name, the
    /// parent folder name is appended to tell them apart
    /// (e.g. `README.md — docs`).
    nonisolated static func menuTitles(for urls: [URL]) -> [String] {
        var counts: [String: Int] = [:]
        for url in urls {
            counts[url.lastPathComponent, default: 0] += 1
        }
        return urls.map { url in
            let name = url.lastPathComponent
            guard counts[name, default: 0] > 1 else { return name }
            return "\(name) — \(url.deletingLastPathComponent().lastPathComponent)"
        }
    }

    /// The test host runs with the production bundle id, so writing through
    /// would leave test temp files in the user's recents. Record nothing
    /// during tests.
    private static func defaultController() -> RecentDocumentControlling {
        TestEnvironment.isRunningUnitTests
            ? DiscardingRecentDocumentController()
            : NSDocumentController.shared
    }
}

private final class DiscardingRecentDocumentController: RecentDocumentControlling {
    var recentDocumentURLs: [URL] {
        []
    }

    func noteNewRecentDocumentURL(_: URL) {}
    func clearRecentDocuments(_: Any?) {}
}
