import CryptoKit
import UIKit

/// Tracy as iOS names it in the share sheet.
enum TracyConversation {
    static let name = "Tracy"

    /// One id for one person's Tracy, the same on every donation, and no
    /// other account's. It carries no account id.
    static func identifier(userId: String) -> String {
        let digest = SHA256.hash(data: Data(userId.utf8)).prefix(16)
        return "tracy-" + digest.map { String(format: "%02x", $0) }.joined()
    }

    /// The app's own drawing of Tracy (`gui-app/src/components/bots/tracy-icon.ts`).
    private static let rows = [
        "...####...",
        ".########.",
        "##########",
        "##o####o##",
        "##o####o##",
        "##########",
        "##########",
        ".########.",
    ]

    static func avatar(side: CGFloat) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { context in
            UIColor(red: 9 / 255, green: 9 / 255, blue: 11 / 255, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: side, height: side))
            UIColor.white.setFill()
            let cell = (side * 0.6 / 10).rounded(.down)
            let left = ((side - cell * 10) / 2).rounded()
            let top = ((side - cell * CGFloat(rows.count)) / 2).rounded()
            for (y, row) in rows.enumerated() {
                for (x, mark) in row.enumerated() where mark == "#" {
                    context.fill(
                        CGRect(x: left + CGFloat(x) * cell, y: top + CGFloat(y) * cell, width: cell, height: cell))
                }
            }
        }
    }
}
