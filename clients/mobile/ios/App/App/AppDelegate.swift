import UIKit
import Capacitor

class AppDelegate: NSObject, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Before the scene connects, so before the bridge and its web view exist.
        CrashReporting.start()
        return true
    }

    // Forward APNs registration results to the Capacitor push-notifications
    // plugin. These two observers are the documented Capacitor wiring; without
    // them the JS `registration` / `registrationError` events never fire.
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }

    // The push binding's background URLSession (PushBindingPlugin.swift):
    // iOS relaunches the app in the background to deliver its answers.
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        guard identifier == PushBindingStore.backgroundSessionIdentifier else {
            completionHandler()
            return
        }
        PushBindingStore.shared.resumeBackgroundEvents(completionHandler)
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }

    func application(
        _ application: UIApplication,
        supportedInterfaceOrientationsFor window: UIWindow?
    ) -> UIInterfaceOrientationMask {
        ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)
    }
}

// SwiftUI owns the window and routes both cold and warm links through TraycerApp.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {}
