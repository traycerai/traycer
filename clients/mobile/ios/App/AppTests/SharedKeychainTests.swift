import XCTest
@testable import App

final class SharedKeychainTests: XCTestCase {
    /// The app's real group under a service of its own, so no run touches a
    /// sign-in already on the device.
    private let keychain = SharedKeychain(service: "traycer.share.tests", group: SharedKeychain.shared.group)

    override func setUpWithError() throws {
        try keychain.removeAll()
    }

    override func tearDownWithError() throws {
        try keychain.removeAll()
    }

    func testReplaceWritesOverTheExpectedValue() throws {
        try keychain.write(.credentials, "spent")

        XCTAssertTrue(try keychain.replace(.credentials, expected: "spent", with: "refreshed"))
        XCTAssertEqual(try keychain.read(.credentials), "refreshed")
    }

    func testReplaceRefusesAChangedItem() throws {
        try keychain.write(.credentials, "from the app")

        XCTAssertFalse(try keychain.replace(.credentials, expected: "spent", with: "refreshed"))
        XCTAssertEqual(try keychain.read(.credentials), "from the app")
    }

    func testReplaceDoesNotRemakeARemovedItem() throws {
        try keychain.write(.credentials, "spent")
        try keychain.removeAll()

        XCTAssertFalse(try keychain.replace(.credentials, expected: "spent", with: "refreshed"))
        XCTAssertNil(try keychain.read(.credentials))
    }

    func testRemoveAllRemovesEveryItemAndAcceptsAnEmptyGroup() throws {
        for item in SharedItem.allCases {
            try keychain.write(item, item.rawValue)
        }

        try keychain.removeAll()

        for item in SharedItem.allCases {
            XCTAssertNil(try keychain.read(item), item.rawValue)
        }
        XCTAssertNoThrow(try keychain.removeAll())
    }
}
