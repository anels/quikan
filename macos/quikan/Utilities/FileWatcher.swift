import Foundation

final class FileWatcher {
    private let queue = DispatchQueue(label: "com.quikan.filewatcher", qos: .utility)

    /// Coalesces one save's burst of events into a single reload. Atomic saves
    /// deliver one rename, so this only has to catch a second write right
    /// behind the first.
    private let debounceDelay: TimeInterval

    init(debounceDelay: TimeInterval = 0.15) {
        self.debounceDelay = debounceDelay
    }

    // start()/stop() are called from the main actor while events and re-attach
    // retries run on `queue`, so every access to the state below is serialised
    // by this lock. Without it a re-attach in flight could overwrite the source
    // installed by a concurrent start(), leaking its descriptor and leaving the
    // new file unwatched.
    //
    // A lock rather than dispatching onto the queue, because start() must take
    // effect synchronously: callers read the file and then start watching, so an
    // asynchronous attach would miss any write landing in between.
    private let lock = NSLock()

    /// Watches the file itself: the only way to see in-place writes, which do not
    /// touch the containing directory.
    private var fileSource: DispatchSourceFileSystemObject?

    /// Watches the containing directory, which usually outlives the file. It
    /// reports the file being removed and, crucially, coming back: a path that
    /// does not exist cannot be watched, so without this there is nothing left
    /// to notice a branch switch or a cloud sync restoring it.
    ///
    /// Deleting the directory itself orphans this source too. Watching further
    /// up only moves the problem, so that case recovers by reopening the
    /// document. For a document opened through a link there are two: the
    /// link's own directory, where it can be pointed elsewhere, and its target's.
    private var directorySources: [String: DispatchSourceFileSystemObject] = [:]

    private var debounceTimer: DispatchWorkItem?

    /// The path being watched. Retained so the watcher can re-attach to the same
    /// path after an editor's atomic save replaces the inode.
    private var watchedURL: URL?

    /// Bumped by every teardown, so a reload scheduled before a stop() (or a
    /// start() that re-attached) is recognizably stale when it fires.
    private var generation = 0

    /// The file at the last check, or nil while there was none, so a directory
    /// event can tell "the file came back" or "the link leads elsewhere" from
    /// unrelated churn among its siblings.
    private var watchedFile: FileIdentity?

    private struct FileIdentity: Equatable {
        let device: dev_t
        let inode: ino_t

        init?(at url: URL) {
            var info = stat()
            guard stat(url.path, &info) == 0 else { return nil }
            device = info.st_dev
            inode = info.st_ino
        }
    }

    var onChange: (() -> Void)?

    func start(url: URL) {
        lock.lock()
        defer { lock.unlock() }
        tearDownLocked()
        watchedURL = url
        attachFileLocked(url: url)
        attachDirectoriesLocked(for: url)
    }

    func stop() {
        lock.lock()
        defer { lock.unlock() }
        tearDownLocked()
    }

    /// The caller must hold `lock`.
    private func tearDownLocked() {
        debounceTimer?.cancel()
        debounceTimer = nil
        generation += 1
        watchedURL = nil
        watchedFile = nil
        fileSource?.cancel()
        fileSource = nil
        directorySources.values.forEach { $0.cancel() }
        directorySources = [:]
    }

    /// The caller must hold `lock`. Watches nothing while the file does not exist.
    private func attachFileLocked(url: URL) {
        fileSource?.cancel()
        fileSource = nil
        // Before opening: a file put in place in between is a change still to be seen.
        watchedFile = FileIdentity(at: url)

        let descriptor = open(url.path, O_EVTONLY)
        guard descriptor != -1 else { return }

        let newSource = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: descriptor,
            eventMask: [.write, .extend, .rename, .delete],
            queue: queue
        )

        newSource.setEventHandler { [weak self, weak newSource] in
            guard let self, let mask = newSource?.data else { return }
            handleFileEvent(mask: mask)
        }

        // Close the descriptor captured in this local constant, not the instance
        // property: a rapid stop() -> start() sequence would otherwise let this
        // handler close the *next* descriptor, killing the new watcher outright
        // or leaking the old fd.
        newSource.setCancelHandler {
            close(descriptor)
        }

        fileSource = newSource
        newSource.resume()
    }

    /// The caller must hold `lock`.
    private func attachDirectoriesLocked(for url: URL) {
        let folders = Set([url, url.resolvingSymlinksInPath()].map { $0.deletingLastPathComponent().path })
        for (path, source) in directorySources where !folders.contains(path) {
            source.cancel()
            directorySources[path] = nil
        }
        for path in folders where directorySources[path] == nil {
            attachDirectoryLocked(path: path)
        }
    }

    /// The caller must hold `lock`.
    private func attachDirectoryLocked(path: String) {
        let descriptor = open(path, O_EVTONLY)
        guard descriptor != -1 else { return }

        let newSource = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: descriptor,
            eventMask: [.write, .extend, .delete, .rename],
            queue: queue
        )

        newSource.setEventHandler { [weak self] in
            self?.handleDirectoryEvent()
        }

        newSource.setCancelHandler {
            close(descriptor)
        }

        directorySources[path] = newSource
        newSource.resume()
    }

    /// Most editors (VS Code, vim, NSDocument) and this app's own `save()`
    /// perform an atomic save: they write a temporary file and rename it over
    /// the original, which replaces the inode. The original
    /// descriptor is then left pointing at an orphaned inode and no further
    /// event is ever delivered, so rename/delete must re-attach to the path.
    private func handleFileEvent(mask: DispatchSource.FileSystemEvent) {
        lock.lock()
        defer { lock.unlock() }

        // A stop() may have run between this event firing and the lock being
        // acquired, in which case there is nothing left to watch or report.
        guard let url = watchedURL else { return }

        if mask.contains(.rename) || mask.contains(.delete) {
            // Re-open immediately: after an atomic save the replacement is
            // already in place. If it is not, the directory source will pick the
            // file up whenever it reappears, however long that takes.
            attachFileLocked(url: url)
            // It may be a link that leads to another folder now.
            if watchedFile != nil { attachDirectoriesLocked(for: url) }
        }
        scheduleReloadLocked()
    }

    /// The directory churns for unrelated reasons, so this only acts on the
    /// file appearing, disappearing or being another one, which the file source
    /// cannot report.
    private func handleDirectoryEvent() {
        lock.lock()
        defer { lock.unlock() }

        guard let url = watchedURL else { return }

        let fileNow = FileIdentity(at: url)
        guard fileNow != watchedFile else { return }

        watchedFile = fileNow
        if fileNow != nil {
            // The file came back (branch switch, cloud sync, delete + recreate)
            // or the link leads to another: re-attach and reload, since no file
            // event announced it. While it is gone the directories stay as they
            // are: its target's cannot be found then.
            attachFileLocked(url: url)
            attachDirectoriesLocked(for: url)
        }
        scheduleReloadLocked()
    }

    /// The caller must hold `lock`.
    private func scheduleReloadLocked() {
        // The first event starts the batch so continuous writes cannot defer it forever.
        guard debounceTimer == nil else { return }
        let scheduledGeneration = generation
        let item = DispatchWorkItem { [weak self] in
            guard let self else { return }
            // Read the callback under the lock so a concurrent stop() cannot be
            // followed by a stale notification.
            lock.lock()
            guard generation == scheduledGeneration else {
                lock.unlock()
                return
            }
            debounceTimer = nil
            let handler = watchedURL != nil ? onChange : nil
            lock.unlock()
            guard let handler else { return }
            DispatchQueue.main.async { [weak self] in
                // The hop to the main queue opens a second window for a stop();
                // the generation check closes it, since every teardown bumps.
                guard let self else { return }
                self.lock.lock()
                let live = self.generation == scheduledGeneration && self.watchedURL != nil
                self.lock.unlock()
                guard live else { return }
                handler()
            }
        }
        debounceTimer = item
        queue.asyncAfter(deadline: .now() + debounceDelay, execute: item)
    }

    deinit {
        // Cancel directly: dispatching onto the queue here would capture a
        // self that is already being deallocated. The cancel handler closes the
        // descriptor, and no further events can be delivered once cancelled.
        debounceTimer?.cancel()
        fileSource?.cancel()
        directorySources.values.forEach { $0.cancel() }
    }
}
