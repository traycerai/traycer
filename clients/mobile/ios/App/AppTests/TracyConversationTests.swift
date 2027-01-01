import XCTest
@testable import App

final class TracyConversationTests: XCTestCase {
    /// iOS keeps the id between launches and app updates, so it is pinned to
    /// the account rather than only equal within one run.
    func testIdentifierIsTheSameForOneAccountEveryTime() {
        XCTAssertEqual(TracyConversation.identifier(userId: "user-a"), "tracy-fc95297aa4f56781f0decb7d4bf59b14")
    }

    func testIdentifierDiffersBetweenAccounts() {
        XCTAssertNotEqual(
            TracyConversation.identifier(userId: "user-a"),
            TracyConversation.identifier(userId: "user-b"))
    }
}
