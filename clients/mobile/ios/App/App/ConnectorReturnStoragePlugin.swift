import Capacitor
import Foundation
import LocalAuthentication
import Security

@objc(ConnectorReturnStoragePlugin)
public class ConnectorReturnStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ConnectorReturnStoragePlugin"
    public let jsName = "ConnectorReturnStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readDeliveryHistory", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeDeliveryHistory", returnType: CAPPluginReturnPromise),
    ]

    private enum StorageError: Error { case unavailable }
    private static let failure = "Connector return storage unavailable"
    private static let service: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "ai.traycer.connector-returns.v1",
        kSecAttrSynchronizable as String: false,
    ]

    private func erase() throws {
        let status = SecItemDelete(Self.service as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw StorageError.unavailable }
    }

    private func directory() throws -> URL {
        var directory = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        ).appendingPathComponent("connector-returns", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory
    }

    @objc func readDeliveryHistory(_ call: CAPPluginCall) {
        do {
            let file = try directory().appendingPathComponent("deliveries")
            let history = try String(contentsOf: file, encoding: .utf8)
            call.resolve(["history": history])
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            call.resolve(["history": ""])
        } catch {
            call.reject(Self.failure)
        }
    }

    @objc func writeDeliveryHistory(_ call: CAPPluginCall) {
        do {
            guard let history = call.getString("history"), history.utf8.count <= 128 * 82 else {
                throw StorageError.unavailable
            }
            if !history.isEmpty {
                let entries = history.components(separatedBy: "\n")
                guard entries.count <= 128, entries.allSatisfy({
                    $0.range(of: "^[a-f0-9]{64} [0-9]{1,16}\\z", options: .regularExpression) != nil
                }) else { throw StorageError.unavailable }
            }
            let file = try directory().appendingPathComponent("deliveries")
            try Data(history.utf8).write(to: file, options: [.atomic, .completeFileProtection])
            call.resolve()
        } catch {
            call.reject(Self.failure)
        }
    }

    // Keychain items can outlive an uninstall. The marker lives in the app
    // container, excluded from backups. Erase before publishing a fresh one.
    private func installation() throws -> UUID {
        let marker = try directory().appendingPathComponent("installation")
        do {
            let text = try String(contentsOf: marker, encoding: .utf8)
            guard let id = UUID(uuidString: text) else { throw StorageError.unavailable }
            return id
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            try erase()
            let id = UUID()
            try Data(id.uuidString.utf8).write(to: marker, options: [.atomic, .completeFileProtection])
            return id
        }
    }

    private func query(_ call: CAPPluginCall) throws -> [String: Any] {
        guard let partition = call.getString("partition"), partition.utf8.count == 64,
              partition.allSatisfy({ $0.isHexDigit }) else { throw StorageError.unavailable }
        var query = Self.service
        query[kSecAttrAccount as String] = try installation().uuidString + "." + partition
        return query
    }

    @objc func read(_ call: CAPPluginCall) {
        do {
            var item = try query(call)
            item[kSecReturnData as String] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(item as CFDictionary, &result)
            if status == errSecItemNotFound {
                // The non-backup Keychain class requires a device passcode.
                var error: NSError?
                let available = LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
                call.resolve(["available": available, "value": NSNull()])
                return
            }
            guard status == errSecSuccess, let data = result as? Data,
                  let value = String(data: data, encoding: .utf8) else { throw StorageError.unavailable }
            call.resolve(["available": true, "value": value])
        } catch {
            call.reject(Self.failure)
        }
    }

    @objc func write(_ call: CAPPluginCall) {
        do {
            guard let value = call.getString("value") else { throw StorageError.unavailable }
            let item = try query(call)
            let data = Data(value.utf8)
            var add = item
            add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
            add[kSecValueData as String] = data
            let status = SecItemAdd(add as CFDictionary, nil)
            if status == errSecDuplicateItem {
                let changes = [kSecValueData as String: data]
                guard SecItemUpdate(item as CFDictionary, changes as CFDictionary) == errSecSuccess else {
                    throw StorageError.unavailable
                }
            } else if status != errSecSuccess {
                throw StorageError.unavailable
            }
            call.resolve()
        } catch {
            call.reject(Self.failure)
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        do {
            try erase()
            call.resolve()
        } catch {
            call.reject(Self.failure)
        }
    }
}
