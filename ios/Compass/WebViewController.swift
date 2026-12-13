import Network
import UIKit
import UserNotifications
import WebKit

/// The one screen of the app: a full-screen web view on the live Compass site.
///
/// What the shell adds to the plain web app:
/// - It tells the page it runs installed (navigator.standalone), so Compass
///   pads itself for the notch and the home indicator as it does on the
///   home screen.
/// - Web notifications become real iOS notifications.
/// - Offline, it opens the last copy it loaded (same origin, so the same data).
/// - Downloads, such as Backup, open the share sheet so they can be saved to Files.
/// - Links to other sites open in Safari; alert, confirm and prompt work.
/// - Pull down at the top to reload; the status bar follows Compass's theme.
final class WebViewController: UIViewController {
    static let home = URL(string: "https://navidnj2007-lgtm.github.io/compass/")!
    static let host = "navidnj2007-lgtm.github.io"
    static let darkBackground = UIColor(red: 9 / 255, green: 9 / 255, blue: 10 / 255, alpha: 1)
    static let lightBackground = UIColor(red: 245 / 255, green: 245 / 255, blue: 246 / 255, alpha: 1)

    private var webView: WKWebView!
    private let offlineView = OfflineView()
    private let monitor = NWPathMonitor()
    private var isOnline = true
    private var loadingFromCache = false
    private var notificationPermission = "default"
    private var downloads: [ObjectIdentifier: URL] = [:]

    // MARK: - Setup

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.applicationNameForUserAgent = "Mobile/15E148 Safari/604.1 CompassiOS/1.0"

        let controller = config.userContentController
        controller.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.add(WeakScriptHandler(self), name: "compass")

        webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = Self.darkBackground
        webView.scrollView.backgroundColor = Self.darkBackground
        webView.underPageBackgroundColor = Self.darkBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if #available(iOS 16.4, *) {
            webView.isInspectable = true
        }

        let refresh = UIRefreshControl()
        refresh.tintColor = .gray
        refresh.addTarget(self, action: #selector(pulledToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        let container = UIView()
        container.backgroundColor = Self.darkBackground
        webView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
        offlineView.translatesAutoresizingMaskIntoConstraints = false
        offlineView.isHidden = true
        offlineView.onRetry = { [weak self] in self?.load() }
        container.addSubview(offlineView)
        NSLayoutConstraint.activate([
            offlineView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            offlineView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            offlineView.topAnchor.constraint(equalTo: container.topAnchor),
            offlineView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
        view = container
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        monitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            DispatchQueue.main.async { self?.networkChanged(up) }
        }
        monitor.start(queue: DispatchQueue(label: "compass.network"))
        refreshNotificationPermission()
        load()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        view.window?.overrideUserInterfaceStyle = .dark
    }

    deinit {
        monitor.cancel()
    }

    // MARK: - Loading

    /// Loads the live site; `fromCache` opens the last copy without the network.
    private func load(fromCache: Bool = false) {
        loadingFromCache = fromCache
        var request = URLRequest(url: Self.home)
        request.cachePolicy = fromCache ? .returnCacheDataDontLoad : .useProtocolCachePolicy
        webView.load(request)
    }

    @objc private func pulledToRefresh() {
        load()
    }

    private func networkChanged(_ up: Bool) {
        let cameBack = up && !isOnline
        isOnline = up
        if cameBack && (!offlineView.isHidden || loadingFromCache) {
            load()
        }
    }

    private func loadFailed(_ error: Error) {
        webView.scrollView.refreshControl?.endRefreshing()
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        // 102: "frame load interrupted", which is what a download looks like.
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 { return }
        if !loadingFromCache {
            load(fromCache: true)
        } else {
            offlineView.isHidden = false
        }
    }

    // MARK: - Bridge to the page

    /// Runs before Compass's own scripts in every page load.
    private static let bridgeScript = """
    (function(){
      try { Object.defineProperty(navigator, 'standalone', { get: function(){ return true; }, configurable: true }); } catch (e) {}
      function post(m){ try { window.webkit.messageHandlers.compass.postMessage(m); } catch (e) {} }
      var permission = 'default';
      function CompassNotification(title, options){
        options = options || {};
        this.title = String(title || '');
        this.body = String(options.body || '');
        this.tag = String(options.tag || '');
        this.onclick = null; this.onclose = null; this.onshow = null; this.onerror = null;
        this.close = function(){};
        if (permission === 'granted') post({ type: 'notify', title: this.title, body: this.body, tag: this.tag });
      }
      Object.defineProperty(CompassNotification, 'permission', { get: function(){ return permission; } });
      CompassNotification.requestPermission = function(callback){
        return new Promise(function(resolve){
          window.__compassPermissionResolve = function(p){
            permission = p;
            if (typeof callback === 'function') { try { callback(p); } catch (e) {} }
            resolve(p);
          };
          post({ type: 'notifyPermission' });
        });
      };
      window.__compassSetPermission = function(p){ permission = p; };
      window.Notification = CompassNotification;
      window.CompassIOS = { version: '1.0' };
      function sendTheme(){ post({ type: 'theme', value: document.documentElement.getAttribute('data-theme') || 'dark' }); }
      document.addEventListener('DOMContentLoaded', function(){
        sendTheme();
        new MutationObserver(sendTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      });
    })();
    """

    private func refreshNotificationPermission() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let value: String
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral: value = "granted"
            case .denied: value = "denied"
            default: value = "default"
            }
            DispatchQueue.main.async {
                self.notificationPermission = value
                self.webView.evaluateJavaScript("window.__compassSetPermission && window.__compassSetPermission('\(value)')", completionHandler: nil)
            }
        }
    }

    fileprivate func handle(_ message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "notify":
            let content = UNMutableNotificationContent()
            content.title = body["title"] as? String ?? "Compass"
            content.body = body["body"] as? String ?? ""
            content.sound = .default
            let tag = body["tag"] as? String ?? ""
            let request = UNNotificationRequest(identifier: tag.isEmpty ? UUID().uuidString : tag, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
        case "notifyPermission":
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
                DispatchQueue.main.async {
                    let value = granted ? "granted" : "denied"
                    self.notificationPermission = value
                    self.webView.evaluateJavaScript("window.__compassPermissionResolve && window.__compassPermissionResolve('\(value)')", completionHandler: nil)
                }
            }
        case "theme":
            let light = (body["value"] as? String) == "light"
            view.window?.overrideUserInterfaceStyle = light ? .light : .dark
            let background = light ? Self.lightBackground : Self.darkBackground
            view.backgroundColor = background
            webView.backgroundColor = background
            webView.scrollView.backgroundColor = background
            webView.underPageBackgroundColor = background
        default:
            break
        }
    }

    // MARK: - Helpers

    private func openOutside(_ url: URL) {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }

    /// The controller that can present right now (alerts may stack).
    private func presenter() -> UIViewController {
        var top: UIViewController = self
        while let next = top.presentedViewController { top = next }
        return top
    }

    private func share(_ fileURL: URL) {
        let sheet = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        presenter().present(sheet, animated: true)
    }
}

// MARK: - Navigation

extension WebViewController: WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else {
            decisionHandler(.allow)
            return
        }
        switch scheme {
        case "http", "https":
            let isSubframe = navigationAction.targetFrame.map { !$0.isMainFrame } ?? false
            if url.host == Self.host || isSubframe {
                decisionHandler(.allow)
            } else {
                openOutside(url)
                decisionHandler(.cancel)
            }
        case "about", "blob", "data", "javascript":
            decisionHandler(.allow)
        default:
            // mailto:, tel:, shortcuts:, and other apps
            openOutside(url)
            decisionHandler(.cancel)
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.scrollView.refreshControl?.endRefreshing()
        offlineView.isHidden = true
        webView.evaluateJavaScript("window.__compassSetPermission && window.__compassSetPermission('\(notificationPermission)')", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        webView.scrollView.refreshControl?.endRefreshing()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

// MARK: - Windows and dialogs

extension WebViewController: WKUIDelegate {
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            if url.host == Self.host {
                webView.load(navigationAction.request)
            } else if let scheme = url.scheme?.lowercased(), scheme != "about", scheme != "blob" {
                openOutside(url)
            }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        presenter().present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        presenter().present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { field in field.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text ?? "") })
        presenter().present(alert, animated: true)
    }
}

// MARK: - Downloads

extension WebViewController: WKDownloadDelegate {
    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let name = suggestedFilename.isEmpty ? "Compass download" : suggestedFilename
        let destination = folder.appendingPathComponent(name)
        try? FileManager.default.removeItem(at: destination)
        downloads[ObjectIdentifier(download)] = destination
        completionHandler(destination)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        share(file)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
        let alert = UIAlertController(title: "Download failed", message: error.localizedDescription, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        presenter().present(alert, animated: true)
    }
}

// MARK: - Script messages without a retain cycle

private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var owner: WebViewController?

    init(_ owner: WebViewController) {
        self.owner = owner
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.handle(message)
    }
}

// MARK: - Offline screen

private final class OfflineView: UIView {
    var onRetry: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = WebViewController.darkBackground

        let title = UILabel()
        title.text = "You're offline"
        title.font = .systemFont(ofSize: 22, weight: .bold)
        title.textColor = .white

        let detail = UILabel()
        detail.text = "Compass hasn't been opened online on this device yet, so there is no copy to show. Connect and try again."
        detail.font = .systemFont(ofSize: 15)
        detail.textColor = UIColor(white: 0.62, alpha: 1)
        detail.numberOfLines = 0
        detail.textAlignment = .center

        var config = UIButton.Configuration.filled()
        config.title = "Try again"
        config.baseBackgroundColor = UIColor(red: 1, green: 106 / 255, blue: 43 / 255, alpha: 1)
        config.baseForegroundColor = UIColor(red: 20 / 255, green: 8 / 255, blue: 3 / 255, alpha: 1)
        config.cornerStyle = .medium
        let button = UIButton(configuration: config)
        button.addTarget(self, action: #selector(retry), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [title, detail, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -32),
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    @objc private func retry() {
        onRetry?()
    }
}
