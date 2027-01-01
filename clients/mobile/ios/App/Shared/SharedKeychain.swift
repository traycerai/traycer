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
        let attributes: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        var status = SecItemUpdate(query(for: item) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query(for: item).merging(attributes) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    /// Writes over `expected` only. An item the app has removed is not made
    /// again, so a sign-out during a refresh stays one.
    func replace(_ item: SharedItem, expected: String, with value: String) throws -> Bool {
        guard try read(item) == expected else { return false }
        let status = SecItemUpdate(
            query(for: item) as CFDictionary, [kSecValueData as String: Data(value.utf8)] as CFDictionary)
        if status == errSecItemNotFound { return false }
        guard status == errSecSuccess else { throw Failure(status: status) }
        return true
    }

    func removeAll() throws {
        for item in SharedItem.allCases {
            let status = SecItemDelete(query(for: item) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
        }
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
