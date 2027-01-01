import Capacitor
import Intents

/// What the share extension needs from the app (`src/shared-sign-in.ts`): the
/// shared keychain items, and the conversation iOS may suggest in the share
/// sheet. iOS decides whether and where a donated conversation is shown.
@objc(ShareExtensionPlugin)
public class ShareExtensionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ShareExtensionPlugin"
    public let jsName = "ShareExtension"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "replace", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "donateTracy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "withdrawTracy", returnType: CAPPluginReturnPromise),
    ]

    @objc func get(_ call: CAPPluginCall) {
        guard let item = item(call) else { return }
        do {
            call.resolve(["value": try SharedKeychain.shared.read(item) ?? NSNull()])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let item = item(call) else { return }
        guard let value = call.getString("value") else {
            call.reject("value is required")
            return
        }
        do {
            try SharedKeychain.shared.write(item, value)
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func replace(_ call: CAPPluginCall) {
        guard let item = item(call) else { return }
        guard let value = call.getString("value") else {
            call.reject("value is required")
            return
        }
        do {
            let replaced = try SharedKeychain.shared.replace(
                item, expected: call.getString("expected"), with: value)
            call.resolve(["replaced": replaced])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let item = item(call) else { return }
        do {
            try SharedKeychain.shared.remove(item)
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        INInteraction.deleteAll()
        do {
            try SharedKeychain.shared.removeAll()
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func donateTracy(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId"), !userId.isEmpty else {
            call.reject("userId is required")
            return
        }
        let interaction = Self.tracyInteraction(userId: userId)
        interaction.donate { error in
            // A donation fails when its interaction is let go of before this.
            withExtendedLifetime(interaction) {
                if let error {
                    call.reject(error.localizedDescription)
                } else {
                    call.resolve()
                }
            }
        }
    }

    /// The app donates nothing but Tracy, so every donation is hers to remove.
    @objc func withdrawTracy(_ call: CAPPluginCall) {
        INInteraction.deleteAll { error in
            if let error {
                call.reject(error.localizedDescription)
            } else {
                call.resolve()
            }
        }
    }

    static func tracyInteraction(userId: String) -> INInteraction {
        let id = TracyConversation.identifier(userId: userId)
        let image = TracyConversation.avatar(side: 180).pngData().map { INImage(imageData: $0) }
        let tracy = INPerson(
            personHandle: INPersonHandle(value: id, type: .unknown),
            nameComponents: nil,
            displayName: TracyConversation.name,
            image: image,
            contactIdentifier: nil,
            customIdentifier: id)
        let intent = INSendMessageIntent(
            recipients: [tracy],
            outgoingMessageType: .outgoingMessageText,
            content: nil,
            speakableGroupName: INSpeakableString(spokenPhrase: TracyConversation.name),
            conversationIdentifier: id,
            serviceName: nil,
            sender: nil,
            attachments: nil)
        if let image { intent.setImage(image, forParameterNamed: \.speakableGroupName) }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.groupIdentifier = id
        return interaction
    }

    private func item(_ call: CAPPluginCall) -> SharedItem? {
        guard let item = call.getString("key").flatMap(SharedItem.init(rawValue:)) else {
            call.reject("key names no shared item")
            return nil
        }
        return item
    }
}
