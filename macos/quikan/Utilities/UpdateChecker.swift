import AppKit

/// No in-app update, only a link to the releases page. The check never runs
/// automatically.
@MainActor
final class UpdateChecker {
    static let shared = UpdateChecker()

    struct Release: Equatable {
        /// The version with the leading v stripped ("1.10.0")
        let version: String
        let pageURL: URL
    }

    enum Outcome: Equatable {
        case updateAvailable(Release)
        case upToDate
        case failed
    }

    typealias Loader = (URLRequest) async throws -> (Data, URLResponse)

    static let latestReleaseAPI = URL(string: "https://api.github.com/repos/anels/quikan/releases/latest")!
    nonisolated static let releasesPage = URL(string: "https://github.com/anels/quikan/releases")!

    private let load: Loader
    private var isChecking = false

    init(load: @escaping Loader = { try await URLSession.shared.data(for: $0) }) {
        self.load = load
    }

    // MARK: - Decision

    /// Pulls the version and page out of the releases/latest JSON. GitHub does not return drafts or pre-releases.
    nonisolated static func parseRelease(_ data: Data) -> Release? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tag = object["tag_name"] as? String,
              versionComponents(tag) != nil
        else { return nil }
        let page = (object["html_url"] as? String).flatMap(URL.init(string:)).flatMap(releasePage) ?? releasesPage
        return Release(version: normalized(tag), pageURL: page)
    }

    /// The button opens this page in the browser, so it must be one of this
    /// app's release pages on GitHub, never a page the response names.
    private nonisolated static func releasePage(_ url: URL) -> URL? {
        guard url.scheme == "https", url.host == releasesPage.host, url.port == nil,
              url.user == nil, url.password == nil,
              url.path.hasPrefix(releasesPage.path + "/"),
              // The browser resolves "..", even written as %2e%2e, so it could leave the prefix.
              !url.pathComponents.contains(where: { $0 == ".." || $0 == "." })
        else { return nil }
        return url
    }

    /// Compares versions numerically. A string comparison would rank 1.10.0
    /// older than 1.9.0. A version that cannot be read numerically never
    /// counts as newer.
    nonisolated static func isNewer(_ candidate: String, than current: String) -> Bool {
        guard var lhs = versionComponents(candidate), var rhs = versionComponents(current) else { return false }
        let count = max(lhs.count, rhs.count)
        lhs += Array(repeating: 0, count: count - lhs.count)
        rhs += Array(repeating: 0, count: count - rhs.count)
        return rhs.lexicographicallyPrecedes(lhs)
    }

    nonisolated static func outcome(latest: Release?, currentVersion: String) -> Outcome {
        guard let latest else { return .failed }
        return isNewer(latest.version, than: currentVersion) ? .updateAvailable(latest) : .upToDate
    }

    private nonisolated static func normalized(_ version: String) -> String {
        version.hasPrefix("v") || version.hasPrefix("V") ? String(version.dropFirst()) : version
    }

    private nonisolated static func versionComponents(_ version: String) -> [Int]? {
        let parts = normalized(version).split(separator: ".", omittingEmptySubsequences: false)
        let numbers = parts.compactMap { Int($0) }
        guard !parts.isEmpty, numbers.count == parts.count, numbers.allSatisfy({ $0 >= 0 }) else { return nil }
        return numbers
    }

    // MARK: - Fetching

    /// Fetches the latest release. nil when unreachable, not 200, or the JSON cannot be read.
    func fetchLatestRelease() async -> Release? {
        var request = URLRequest(url: Self.latestReleaseAPI, timeoutInterval: 15)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await load(request),
              (response as? HTTPURLResponse)?.statusCode == 200
        else { return nil }
        return Self.parseRelease(data)
    }

    static var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    }

    // MARK: - Presentation

    /// Called from the menu. Reports the result in an alert; repeated choices while checking still fetch only once.
    func checkForUpdates() async {
        guard !isChecking else { return }
        isChecking = true
        defer { isChecking = false }

        let current = Self.currentVersion
        let outcome = await Self.outcome(latest: fetchLatestRelease(), currentVersion: current)
        present(outcome, currentVersion: current)
    }

    private func present(_ outcome: Outcome, currentVersion: String) {
        let alert = NSAlert()
        var pageToOpen: URL?
        switch outcome {
        case let .updateAvailable(release):
            alert.messageText = String(
                format: NSLocalizedString("update_available_title", comment: ""),
                release.version
            )
            alert.informativeText = String(
                format: NSLocalizedString("update_available_message", comment: ""), currentVersion
            )
            alert.addButton(withTitle: NSLocalizedString("update_open_release_page_button", comment: ""))
            alert.addButton(withTitle: NSLocalizedString("update_later_button", comment: ""))
            pageToOpen = release.pageURL
        case .upToDate:
            alert.messageText = NSLocalizedString("up_to_date_title", comment: "")
            alert.informativeText = String(format: NSLocalizedString("up_to_date_message", comment: ""), currentVersion)
            alert.addButton(withTitle: NSLocalizedString("OK", comment: ""))
        case .failed:
            // Even when the check fails, keep the releases page openable so the user can look themselves
            alert.messageText = NSLocalizedString("update_check_failed_title", comment: "")
            alert.informativeText = NSLocalizedString("update_check_failed_message", comment: "")
            alert.alertStyle = .warning
            alert.addButton(withTitle: NSLocalizedString("update_open_release_page_button", comment: ""))
            alert.addButton(withTitle: NSLocalizedString("cancel_button", comment: ""))
            pageToOpen = Self.releasesPage
        }

        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn, let pageToOpen {
            NSWorkspace.shared.open(pageToOpen)
        }
    }
}
