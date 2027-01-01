import XCTest
@testable import Quikan

final class DocumentCloseTrackerTests: XCTestCase {
    func test_lastDocumentClosed_showsWelcome() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: true)

        XCTAssertTrue(sut.consumeForLastWindowClosed())
    }

    func test_welcomeClosed_quits() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: false)

        XCTAssertFalse(sut.consumeForLastWindowClosed())
    }

    func test_mixedTabGroup_documentFirstThenWelcome_showsWelcome() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: true)
        sut.windowWillClose(hadDocument: false)

        XCTAssertTrue(sut.consumeForLastWindowClosed())
    }

    func test_mixedTabGroup_welcomeFirstThenDocument_showsWelcome() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: false)
        sut.windowWillClose(hadDocument: true)

        XCTAssertTrue(sut.consumeForLastWindowClosed())
    }

    func test_documentClosedWhileOtherWindowsRemain_thenWelcomeClosedLater_quits() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: true)
        sut.closingFinished(windowsRemain: true)
        sut.windowWillClose(hadDocument: false)

        XCTAssertFalse(sut.consumeForLastWindowClosed())
    }

    func test_closingFinishedWithoutRemainingWindows_keepsRecordForLastWindowDecision() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: true)
        sut.closingFinished(windowsRemain: false)

        XCTAssertTrue(sut.consumeForLastWindowClosed())
    }

    func test_consume_resetsRecord() {
        var sut = DocumentCloseTracker()
        sut.windowWillClose(hadDocument: true)
        _ = sut.consumeForLastWindowClosed()

        XCTAssertFalse(sut.consumeForLastWindowClosed())
    }
}

/// What happens after the last window closes. Quitting is the default; the welcome window is opt-in (#13 behavior).
final class LastWindowClosedActionTests: XCTestCase {
    @MainActor
    func test_closeChoicesUseTheExistingPreferenceAndDefaultToQuit() throws {
        let settings = try makeDefaults()
        let key = AppDelegate.showsWelcomeAfterLastCloseKey
        func action() -> LastWindowClosedAction {
            .decide(isTerminating: false, closedDocument: true, showsWelcome: settings.bool(forKey: key))
        }
        XCTAssertEqual(action(), .quit)
        for choice in [LastWindowClosedAction.showWelcome, .quit] {
            settings.set(choice.preferenceValue, forKey: key)
            XCTAssertEqual(action(), choice)
        }
    }

    func test_welcomeOn_lastDocumentClosed_showsWelcome() {
        XCTAssertEqual(
            LastWindowClosedAction.decide(isTerminating: false, closedDocument: true, showsWelcome: true),
            .showWelcome
        )
    }

    func test_welcomeOn_welcomeClosed_quits() {
        XCTAssertEqual(
            LastWindowClosedAction.decide(isTerminating: false, closedDocument: false, showsWelcome: true),
            .quit
        )
    }

    func test_welcomeOff_lastDocumentClosed_quits() {
        XCTAssertEqual(
            LastWindowClosedAction.decide(isTerminating: false, closedDocument: true, showsWelcome: false),
            .quit
        )
    }

    /// When off, closing the launch welcome window or an empty new document quits too
    func test_welcomeOff_welcomeClosed_quits() {
        XCTAssertEqual(
            LastWindowClosedAction.decide(isTerminating: false, closedDocument: false, showsWelcome: false),
            .quit
        )
    }

    func test_terminating_quitsRegardlessOfSetting() {
        for closedDocument in [true, false] {
            for showsWelcome in [true, false] {
                XCTAssertEqual(
                    LastWindowClosedAction.decide(
                        isTerminating: true,
                        closedDocument: closedDocument,
                        showsWelcome: showsWelcome
                    ),
                    .quit
                )
            }
        }
    }
}
