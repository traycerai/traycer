#if DEBUG
import Capacitor
import SecureStoragePlugin
import Security
import XCTest

final class SecureStorageUpgradeTests: XCTestCase {
    // Recreate the generic-password record written by 0.13's SwiftKeychainWrapper.
    // Use a unique account so the test never reads or changes a user's sign-in.
    func testLegacyItemIsReadableThroughTheNewPlugin() throws {
        let key = "traycer.credentials.test.\(UUID().uuidString)"
        let value = #"{"token":"fixture","refreshToken":"fixture-refresh","savedAt":"2026-08-05T00:00:00.000Z","user":{"id":"fixture","email":"user@example.test","name":"Test"}}"#
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "cap_sec",
            kSecAttrGeneric as String: Data(key.utf8),
            kSecAttrAccount as String: Data(key.utf8),
            kSecAttrSynchronizable as String: false
        ]
        var item = query
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        item[kSecValueData as String] = Data(value.utf8)
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else {
            return XCTFail("Fixture insertion failed (\(status))")
        }
        defer { SecItemDelete(query as CFDictionary) }

        // The plugin exposes get: and keys: through the Objective-C bridge.
        let plugin = SecureStoragePlugin()
        func read(_ method: String) throws -> Any {
            var result: Any?
            let call = try XCTUnwrap(CAPPluginCall(
                callbackId: "fixture", methodName: method, options: ["key": key],
                success: { response, _ in result = response?.data?["value"] },
                error: { _ in XCTFail("Secure storage \(method) failed") }
            ))
            let selector = NSSelectorFromString(method + ":")
            guard plugin.responds(to: selector) else {
                throw NSError(domain: "Missing plugin method", code: 1)
            }
            _ = plugin.perform(selector, with: call)
            return try XCTUnwrap(result)
        }
        XCTAssertTrue(try XCTUnwrap(read("keys") as? [String]).contains(key))
        XCTAssertEqual(try read("get") as? String, value)
    }
}
#endif
