import SwiftUI
import UserNotifications

/// Compass for iPhone and iPad: the Compass web app in a native shell.
///
/// The shell loads the same address as the browser
/// (https://navidnj2007-lgtm.github.io/compass/), so sync, the assistant and
/// Notion keep working with no server change, and every update to the web app
/// arrives on the next launch. See WebViewController for what the shell adds.
@main
struct CompassApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            CompassView()
                .ignoresSafeArea()
                .background(Color(red: 9 / 255, green: 9 / 255, blue: 10 / 255))
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    /// Show Compass's own notifications (focus block over, and so on) even
    /// while the app is open, which is when they are sent.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }
}

struct CompassView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> WebViewController {
        WebViewController()
    }

    func updateUIViewController(_ uiViewController: WebViewController, context: Context) {}
}
