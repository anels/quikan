import XCTest

final class MacCLITests: XCTestCase {
    func testBundledLauncherOpensFilesThroughTheLinkedApp() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: dir) }

        let app = Bundle.main.bundleURL
        let launcher = app.appendingPathComponent("Contents/Resources/quikan")
        XCTAssertTrue(fm.isExecutableFile(atPath: launcher.path))
        let link = dir.appendingPathComponent("quikan")
        try fm.createSymbolicLink(at: link, withDestinationURL: launcher)

        // Capture the Launch Services request without launching a GUI in CI.
        let stub = dir.appendingPathComponent("open")
        try Data("#!/bin/sh\nprintf '%s\\n' \"$@\"\nexit 17\n".utf8).write(to: stub)
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: stub.path)
        func run(_ arguments: [String], status: Int32, locale: String = "C") throws -> String {
            let process = Process()
            process.executableURL = link
            process.currentDirectoryURL = dir
            process.arguments = arguments
            process.environment = ["PATH": dir.path + ":/usr/bin:/bin", "LANG": locale]
            let output = Pipe()
            process.standardOutput = output
            process.standardError = output
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            XCTAssertEqual(process.terminationStatus, status)
            return String(decoding: data, as: UTF8.self)
        }

        let absolute = dir.appendingPathComponent("星 空.md").path
        for name in ["README.md", "--args", "星 空.md"] {
            try Data().write(to: dir.appendingPathComponent(name))
        }
        // zsh resolves /tmp to /private/tmp, unlike Foundation's URL normalization.
        let path = try XCTUnwrap(realpath(app.path, nil))
        defer { free(path) }
        let request = "-a\n\(String(cString: path))\n"
        XCTAssertEqual(try run([], status: 17), request)
        XCTAssertEqual(try run(["README.md", absolute, "--args"], status: 17),
                       request + "./README.md\n\(absolute)\n./--args\n")
        XCTAssertEqual(try run(["README.md", "missing.md"], status: 1),
                       "quikan: not a file or folder: missing.md\n")
        XCTAssertEqual(try run([".", dir.path], status: 17), request + "./.\n\(dir.path)\n")
        for (locale, message) in [
            ("zh_CN.UTF-8", "不是文件或文件夹"),
            ("zh_TW.UTF-8", "不是檔案或資料夾"),
            ("ja_JP.UTF-8", "ファイルでもフォルダでもありません"),
            ("de_DE.UTF-8", "Weder Datei noch Ordner"),
            ("es_ES.UTF-8", "No es un archivo ni una carpeta"),
            ("ko_KR.UTF-8", "파일이나 폴더가 아닙니다"),
            ("fr_FR.UTF-8", "not a file or folder"),
        ] {
            XCTAssertEqual(try run(["missing.md"], status: 1, locale: locale),
                           "quikan: \(message): missing.md\n", locale)
        }
    }
}
