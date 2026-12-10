import Foundation

/// Masks every email address in a native crash report's text, in any script.
///
/// An address is a local part of letters, marks, digits and the symbols
/// `._%+!#$&'*/=?^`{|}~-`, an `@` or full-width `＠`, and a domain of at least
/// two labels of letters, marks, digits and hyphens joined by single stops
/// (`.`, `．`, `。`, `｡`), the last label at least two long.
///
/// A scan, not a regular expression: a pattern that may start at any
/// character backtracks over every run that has no `@`, which grows with the
/// square of the text and runs while a crash or hang is being reported. Here
/// only an `@` starts the work, and from it the local part is read back at
/// most 64 characters and the domain forward at most 255; both stop at the
/// next `@`, so the whole text is read a bounded number of times.
enum EmailMask {
    static let replacement = "<email>"
    private static let maxLocalPart = 64
    private static let maxDomain = 255
    private static let atSigns: Set<Unicode.Scalar> = ["@", "＠"]
    private static let labelStops: Set<Unicode.Scalar> = [".", "．", "。", "｡"]
    private static let localPartSymbols = Set("._%+!#$&'*/=?^`{|}~-".unicodeScalars)

    static func masking(_ text: String) -> String {
        guard text.unicodeScalars.contains(where: { atSigns.contains($0) }) else { return text }
        let scalars = Array(text.unicodeScalars)
        var masked = String.UnicodeScalarView()
        var copied = 0
        var index = 0
        while index < scalars.count {
            guard atSigns.contains(scalars[index]) else {
                index += 1
                continue
            }
            var start = index
            while start > copied, index - start < maxLocalPart, isLocalPart(scalars[start - 1]) {
                start -= 1
            }
            if start < index, let end = domainEnd(scalars, from: index + 1) {
                masked.append(contentsOf: scalars[copied..<start])
                masked.append(contentsOf: replacement.unicodeScalars)
                copied = end
                index = end
            } else {
                index += 1
            }
        }
        masked.append(contentsOf: scalars[copied...])
        return String(masked)
    }

    /// Where the domain that starts at `start` ends: after its last label of
    /// two or more characters, once there are at least two labels. `nil` when
    /// no such domain follows, or an empty label cuts it short first.
    private static func domainEnd(_ scalars: [Unicode.Scalar], from start: Int) -> Int? {
        let limit = min(scalars.count, start + maxDomain)
        var index = start
        var labels = 0
        var end: Int?
        while index < limit {
            let labelStart = index
            while index < limit, isLabel(scalars[index]) {
                index += 1
            }
            let length = index - labelStart
            if length == 0 { break }
            labels += 1
            if labels >= 2, length >= 2 {
                end = index
            }
            guard index < limit, labelStops.contains(scalars[index]) else { break }
            index += 1
        }
        return end
    }

    private static func isLocalPart(_ scalar: Unicode.Scalar) -> Bool {
        isLetterMarkOrDigit(scalar) || localPartSymbols.contains(scalar)
    }

    private static func isLabel(_ scalar: Unicode.Scalar) -> Bool {
        isLetterMarkOrDigit(scalar) || scalar == "-"
    }

    private static func isLetterMarkOrDigit(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .nonspacingMark, .spacingMark, .enclosingMark,
             .decimalNumber, .letterNumber, .otherNumber:
            return true
        default:
            return false
        }
    }
}
