import Capacitor
import StoreKit

/// The App Store country of the person's Apple account
/// (`src/app-storefront.ts`), as StoreKit spells it: three letters, such as
/// `USA`. It is the account's, whatever the phone's language, region or network
/// says, and `null` where the phone doesn't tell.
@objc(AppStorefrontPlugin)
public class AppStorefrontPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppStorefrontPlugin"
    public let jsName = "AppStorefront"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
    ]

    private var updates: Task<Void, Never>?

    override public func load() {
        updates = Task { @MainActor [weak self] in
            for await storefront in Storefront.updates {
                self?.notifyListeners("change", data: ["country": storefront.countryCode])
            }
        }
    }

    deinit {
        updates?.cancel()
    }

    @objc func get(_ call: CAPPluginCall) {
        Task { @MainActor in
            if let storefront = await Storefront.current {
                call.resolve(["country": storefront.countryCode])
            } else {
                call.resolve(["country": NSNull()])
            }
        }
    }
}
