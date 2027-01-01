import SwiftUI
import Capacitor

@main
struct TraycerApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            TraycerBridge()
                .ignoresSafeArea()
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}

private struct TraycerBridge: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> BridgeViewController {
        BridgeViewController()
    }

    func updateUIViewController(_ controller: BridgeViewController, context: Context) {}
}
