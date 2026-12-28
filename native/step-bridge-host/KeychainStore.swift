import Foundation
import Security

struct PairedSecret: Codable {
    let pairId: String
    let key: Data
}

enum BridgeKeychain {
    private static let service = "com.theodontino.student-track.step-bridge"
    private static let account = "paired-step"

    static func load() -> PairedSecret? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(PairedSecret.self, from: data)
    }

    static func save(_ secret: PairedSecret) throws {
        let data = try JSONEncoder().encode(secret)
        let key: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemUpdate(key as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = key
            attributes.forEach { item[$0.key] = $0.value }
            let addStatus = SecItemAdd(item as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw BridgeHostError.keychain }
        } else if status != errSecSuccess {
            throw BridgeHostError.keychain
        }
    }

    static func delete() throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw BridgeHostError.keychain
        }
    }
}

enum BridgeHostError: Error {
    case configuration
    case keychain
    case random
    case invalidMessage
    case messageTooLarge
    case nodeUnavailable
}
