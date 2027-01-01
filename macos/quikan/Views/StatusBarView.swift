import SwiftUI

/// Latin words are runs of non-whitespace with a letter or digit; each CJK
/// ideograph, kana or hangul syllable counts as one. Reading time assumes 220
/// Latin words or 300 CJK characters per minute.
enum WordCount {
    struct Counts: Equatable, Sendable {
        var words: Int
        /// Rounded-up minutes; 0 when the document has no words.
        var readingMinutes: Int
    }

    static func counts(of text: String) -> Counts {
        var cjkCount = 0
        var latinWords = 0
        var runHasWordCharacter = false
        for scalar in text.unicodeScalars {
            if isCJK(scalar) {
                cjkCount += 1
            } else if scalar.properties.isWhitespace {
                if runHasWordCharacter {
                    latinWords += 1
                    runHasWordCharacter = false
                }
            } else if isWordCharacter(scalar) {
                runHasWordCharacter = true
            }
        }
        if runHasWordCharacter {
            latinWords += 1
        }

        let minutes = Double(latinWords) / 220.0 + Double(cjkCount) / 300.0
        return Counts(
            words: latinWords + cjkCount,
            readingMinutes: minutes > 0 ? max(1, Int(minutes.rounded(.up))) : 0
        )
    }

    private static func isWordCharacter(_ scalar: Unicode.Scalar) -> Bool {
        scalar.properties.isAlphabetic || scalar.properties.numericType != nil
    }

    /// CJK ideographs and syllabaries. Punctuation (。、（)) is deliberately
    /// not counted: it is not a word in any reading.
    static func isCJK(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3040...0x30FF,      // Hiragana + Katakana
             0x31B0...0x31BF,      // Bopomofo Extended (counts like kana)
             0x31F0...0x31FF,      // Katakana phonetic extensions
             0x3400...0x4DBF,      // CJK Unified Ideographs Extension A
             0x4E00...0x9FFF,      // CJK Unified Ideographs
             0xAC00...0xD7A3,      // Hangul syllables (0xD7A4-0xD7AF unassigned)
             0xF900...0xFAFF,      // CJK Compatibility Ideographs
             0xFF66...0xFF9D,      // Halfwidth Katakana
             0x20000...0x2FA1F:    // CJK Unified Ideographs Extensions B-F
            return true
        default:
            return false
        }
    }
}

/// Documents over 100k UTF-16 units are recounted on a 400 ms trailing
/// debounce instead of on every keystroke.
struct StatusBarView: View {
    let text: String

    @State private var largeResult: (text: String, counts: WordCount.Counts)?

    var body: some View {
        let largeText = text.utf16.count > 100_000 ? text : nil
        let counts = largeText == nil ? WordCount.counts(of: text)
            : largeResult.flatMap { $0.text == text ? $0.counts : nil }
        HStack(spacing: 14) {
            if let counts {
                Text(Self.wordCountText(counts.words))
                if counts.readingMinutes > 0 {
                    Text(Self.readingTimeText(counts.readingMinutes))
                }
            } else {
                ProgressView().controlSize(.mini)
            }
            Spacer()
        }
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
        .textSelection(.enabled)
        .accessibilityElement(children: .combine)
        .task(id: largeText) {
            guard let largeText else {
                largeResult = nil
                return
            }
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            let computation = Task.detached(priority: .utility) { WordCount.counts(of: largeText) }
            let counts = await withTaskCancellationHandler {
                await computation.value
            } onCancel: {
                computation.cancel()
            }
            guard !Task.isCancelled else { return }
            largeResult = (largeText, counts)
        }
    }

    /// Separated out so the plural rules can be exercised by unit tests.
    static func wordCountText(_ count: Int) -> String {
        String(format: NSLocalizedString("statusbar_word_count", comment: "Status bar word count"), count)
    }

    static func readingTimeText(_ minutes: Int) -> String {
        String(format: NSLocalizedString("statusbar_reading_time", comment: "Status bar estimated reading time"), minutes)
    }
}
