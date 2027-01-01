import CryptoKit
import Foundation
import Security

/// The keychain items the app and its share extension both read. The names are
/// also listed in `src/share/shared-items.ts`.
enum SharedItem: String, CaseIterable {
    case credentials
    case rotationCode = "rotation-code"
    case context
}

/// One keychain group both are entitled to: the extension's own application
/// identifier. Nothing else the app keeps in the keychain is in it. An item
/// never leaves this phone, and is readable once the phone has been unlocked
/// since it started, as the app's own sign-in is.
struct SharedKeychain {
    struct Failure: LocalizedError {
        let status: OSStatus
        var errorDescription: String? { "Keychain error \(status)" }
    }

    static let shared = SharedKeychain(
        service: "traycer.share",
        group: Bundle.main.object(forInfoDictionaryKey: "TraycerSharedKeychainGroup") as? String ?? "")

    let service: String
    let group: String

    func read(_ item: SharedItem) throws -> String? {
        var query = query(for: item)
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw Failure(status: status) }
        return (result as? Data).flatMap { String(data: $0, encoding: .utf8) }
    }

    func write(_ item: SharedItem, _ value: String) throws {
        let attributes = Self.attributes(value)
        var status = SecItemUpdate(query(for: item) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query(for: item).merging(attributes) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    /// Writes over `expected` only, or only where there is no item when that is
    /// `nil`; false when the item is another by now. One keychain call, so the
    /// app and the extension cannot both win. An item the app has removed is
    /// not made again, so a sign-out during a refresh stays one.
    func replace(_ item: SharedItem, expected: String?, with value: String) throws -> Bool {
        var query = query(for: item)
        let status: OSStatus
        if let expected {
            query[kSecAttrLabel as String] = Self.mark(expected)
            status = SecItemUpdate(query as CFDictionary, Self.attributes(value) as CFDictionary)
        } else {
            status = SecItemAdd(query.merging(Self.attributes(value)) { $1 } as CFDictionary, nil)
        }
        if status == errSecItemNotFound || status == errSecDuplicateItem { return false }
        guard status == errSecSuccess else { throw Failure(status: status) }
        return true
    }

    /// Tries every item, also after one that stays, and then says so.
    func removeAll() throws {
        let results = SharedItem.allCases.map { item in Result { try remove(item) } }
        for result in results { try result.get() }
    }

    func remove(_ item: SharedItem) throws {
        let status = SecItemDelete(query(for: item) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }

    /// An item carries a mark of its value, since a keychain query cannot ask
    /// for a value.
    private static func attributes(_ value: String) -> [String: Any] {
        [
            kSecValueData as String: Data(value.utf8),
            kSecAttrLabel as String: mark(value),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
    }

    private static func mark(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func query(for item: SharedItem) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: item.rawValue,
            kSecAttrAccessGroup as String: group,
        ]
    }
}
