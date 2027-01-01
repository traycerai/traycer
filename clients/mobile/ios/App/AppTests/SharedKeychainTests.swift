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

    func testReplaceExpectingNothingMakesAnAbsentItem() throws {
        XCTAssertTrue(try keychain.replace(.rotationCode, expected: nil, with: "first"))
        XCTAssertEqual(try keychain.read(.rotationCode), "first")
    }

    func testReplaceExpectingNothingRefusesAPresentItem() throws {
        try keychain.write(.rotationCode, "first")

        XCTAssertFalse(try keychain.replace(.rotationCode, expected: nil, with: "second"))
        XCTAssertEqual(try keychain.read(.rotationCode), "first")
    }

    /// The value a `replace` wrote is what the next one must expect.
    func testReplaceMatchesAValueThatReplaceWrote() throws {
        XCTAssertTrue(try keychain.replace(.credentials, expected: nil, with: "first"))
        XCTAssertTrue(try keychain.replace(.credentials, expected: "first", with: "second"))

        XCTAssertFalse(try keychain.replace(.credentials, expected: "first", with: "third"))
        XCTAssertEqual(try keychain.read(.credentials), "second")
    }

    func testRemoveTakesOneItemAndAcceptsAnAbsentOne() throws {
        for item in SharedItem.allCases {
            try keychain.write(item, item.rawValue)
        }

        try keychain.remove(.rotationCode)

        for item in SharedItem.allCases {
            XCTAssertEqual(try keychain.read(item), item == .rotationCode ? nil : item.rawValue, item.rawValue)
        }
        XCTAssertNoThrow(try keychain.remove(.rotationCode))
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
