import AVFoundation
import UIKit
import WebKit

@main final class App: UIResponder, UIApplicationDelegate {
    func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration { let c = UISceneConfiguration(name: nil, sessionRole: s.role); c.delegateClass = Scene.self; return c }
}
final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ s: UIScene, willConnectTo _: UISceneSession, options _: UIScene.ConnectionOptions) { guard let s = s as? UIWindowScene else { return }; let w = UIWindow(windowScene: s); w.rootViewController = Page(); w.makeKeyAndVisible(); window = w }
    func sceneDidEnterBackground(_ s: UIScene) { (window?.rootViewController as? Page)?.dormir() }
    func sceneWillEnterForeground(_ s: UIScene) { (window?.rootViewController as? Page)?.reveiller() }
}

/// Sert la page embarquée dans l'appli.
final class Fichiers: NSObject, WKURLSchemeHandler {
    private let types = ["html": "text/html", "js": "text/javascript", "mp4": "video/mp4", "png": "image/png", "webmanifest": "application/manifest+json", "json": "application/json"]
    func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
        guard let u = t.request.url, let base = Bundle.main.url(forResource: "site", withExtension: nil) else { return t.didFailWithError(URLError(.badURL)) }
        let f = base.appendingPathComponent(u.path == "/" ? "index.html" : u.path).standardizedFileURL
        guard f.path.hasPrefix(base.standardizedFileURL.path), let d = try? Data(contentsOf: f) else { t.didReceive(HTTPURLResponse(url: u, statusCode: 404, httpVersion: nil, headerFields: nil)!); t.didFinish(); return }
        var h = ["Content-Type": types[f.pathExtension] ?? "application/octet-stream", "Accept-Ranges": "bytes", "Content-Length": "\(d.count)"], corps = d, code = 200
        if let r = t.request.value(forHTTPHeaderField: "Range"), r.hasPrefix("bytes="), !d.isEmpty { // les vidéos sont lues par morceaux
            let p = r.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }; let a = min(p.first.flatMap { $0 } ?? 0, d.count - 1), b = min(p.count > 1 ? p[1] ?? d.count - 1 : d.count - 1, d.count - 1)
            if a <= b { corps = d.subdata(in: a..<b + 1); code = 206; h["Content-Range"] = "bytes \(a)-\(b)/\(d.count)"; h["Content-Length"] = "\(corps.count)" }
        }
        t.didReceive(HTTPURLResponse(url: u, statusCode: code, httpVersion: "HTTP/1.1", headerFields: h)!); t.didReceive(corps); t.didFinish()
    }
    func webView(_ w: WKWebView, stop t: WKURLSchemeTask) {}
}

final class Page: UIViewController, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply, AVSpeechSynthesizerDelegate {
    private var web: WKWebView!, ecouteur: Ecouteur!; private let lecteur = AVSpeechSynthesizer(); private var lu = [ObjectIdentifier: String](), relance: Ecouteur.Choix?
    private var fonce = true; override var preferredStatusBarStyle: UIStatusBarStyle { fonce ? .lightContent : .darkContent }

    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = UIColor(red: 15 / 255, green: 27 / 255, blue: 61 / 255, alpha: 1)
        ecouteur = Ecouteur { [weak self] o in self?.dire(o) }; lecteur.delegate = self
        let c = WKWebViewConfiguration(); c.setURLSchemeHandler(Fichiers(), forURLScheme: "adm"); c.allowsInlineMediaPlayback = true; c.mediaTypesRequiringUserActionForPlayback = []
        let noms = ["demarrer", "arreter", "oublier", "lexique", "profils", "retenir", "detacher", "apprendre", "dire", "taire", "partager", "partagerFichier", "diagnostic", "copier", "barre"]
        let js = "window.NatifApple=true;window.Natif=Object.fromEntries(\(noms).map(n=>[n,(...a)=>webkit.messageHandlers.natif.postMessage([n,...a])]));"
        c.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)); c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "natif")
        web = WKWebView(frame: view.bounds, configuration: c); web.autoresizingMask = [.flexibleWidth, .flexibleHeight]; web.uiDelegate = self; web.navigationDelegate = self
        web.scrollView.contentInsetAdjustmentBehavior = .never; web.scrollView.bounces = false; web.isOpaque = false; web.backgroundColor = view.backgroundColor; view.addSubview(web)
        web.load(URLRequest(url: URL(string: "adm://app/index.html")!))
    }
    private func dire(_ o: [String: Any]) { guard let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) else { return }; web.evaluateJavaScript("window.natifMessage&&natifMessage(\(s));0") }

    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler r: @escaping (Any?, String?) -> Void) {
        guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == "adm", let a = m.body as? [Any], let n = a.first as? String else { return r(nil, "refusé") }
        func t(_ i: Int) -> String { a.count > i ? a[i] as? String ?? "" : "" }; func v(_ i: Int) -> Int { a.count > i ? (a[i] as? NSNumber)?.intValue ?? -1 : -1 }
        func liste(_ s: String) -> [String] { (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String] ?? [] }
        var rep: Any?
        switch n {
        case "demarrer": ecouteur.lexique(liste(t(2))); micro({ self.ecran(true); self.ecouteur.demarrer(Ecouteur.Choix(rawValue: t(1)) ?? .APPAREIL) }) { self.dire(["type": "erreur", "m": $0]) }
        case "arreter": relance = nil; ecran(false); ecouteur.arreter()
        case "oublier": ecouteur.oublier()
        case "lexique": ecouteur.lexique(liste(t(1)))
        case "profils": let l = (try? JSONSerialization.jsonObject(with: Data(t(1).utf8))) as? [[String: Any]] ?? []
            ecouteur.profils(l.compactMap { o in guard let i = o["id"] as? String, let e = o["es"] as? [[NSNumber]], !e.isEmpty else { return nil }; return Profil(id: i, es: e.map { unite($0.map(\.floatValue)) }) })
        case "retenir": ecouteur.retenir(v(1))
        case "detacher": ecouteur.detacher(v(1))
        case "apprendre": micro({ self.ecran(true); self.ecouteur.apprendre() }) { self.dire(["type": "apprendErreur", "m": $0]) }
        case "dire": lecteur.stopSpeaking(at: .immediate); let x = AVSpeechUtterance(string: t(1)); x.voice = AVSpeechSynthesisVoice(language: "fr-FR"); lu[ObjectIdentifier(x)] = t(2); ecouteur.pause = true; lecteur.speak(x)
        case "taire": lecteur.stopSpeaking(at: .immediate); ecouteur.pause = false
        case "partager": montrer([t(1)])
        case "partagerFichier": let f = FileManager.default.temporaryDirectory.appendingPathComponent(t(1).replacingOccurrences(of: "[^\\w.-]", with: "_", options: .regularExpression)); if (try? t(2).write(to: f, atomically: true, encoding: .utf8)) != nil { montrer([f]) }
        case "diagnostic": rep = ecouteur.diagnostic()
        case "barre": fonce = (a.count > 1 ? a[1] as? Bool : nil) ?? true; setNeedsStatusBarAppearanceUpdate()
        case "copier": UIPasteboard.general.string = t(1)
        default: return r(nil, "inconnu")
        }
        r(rep, nil)
    }
    private func ecran(_ o: Bool) { UIApplication.shared.isIdleTimerDisabled = o }
    private func micro(_ f: @escaping () -> Void, _ non: @escaping (String) -> Void) { AVAudioApplication.requestRecordPermission { ok in DispatchQueue.main.async { ok ? f() : non("Le micro est bloqué. Autorisez-le dans Réglages, Applis, À deux mains.") } } }
    private func montrer(_ x: [Any]) { let a = UIActivityViewController(activityItems: x, applicationActivities: nil); a.popoverPresentationController?.sourceView = view; a.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0); present(a, animated: true) }

    func dormir() { if ecouteur.apprend { ecouteur.finApprendre(); dire(["type": "apprendErreur", "m": "Enregistrement interrompu. Recommencez quand vous êtes prêt."]) }; if ecouteur.actif { relance = ecouteur.voulu; ecouteur.arreter(prevenir: false) } }
    func reveiller() { if let r = relance { relance = nil; ecouteur.demarrer(r) } }

    private func fin(_ x: AVSpeechUtterance) { DispatchQueue.main.async { guard let i = self.lu.removeValue(forKey: ObjectIdentifier(x)) else { return }; if self.lu.isEmpty { self.ecouteur.pause = false }; self.dire(["type": "parole", "id": i]) } }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish x: AVSpeechUtterance) { fin(x) }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel x: AVSpeechUtterance) { fin(x) }

    func webView(_ w: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler d: @escaping (WKPermissionDecision) -> Void) { d(o.protocol == "adm" && type == .camera ? .grant : .deny) }
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler d: @escaping (WKNavigationActionPolicy) -> Void) { // les liens extérieurs s'ouvrent dans Safari
        guard let u = a.request.url, a.targetFrame?.isMainFrame ?? true, u.scheme != "adm", u.scheme != "about", u.scheme != "blob" else { return d(.allow) }; UIApplication.shared.open(u); d(.cancel)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? { if let u = a.request.url, u.scheme != "adm" { UIApplication.shared.open(u) }; return nil }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { ecouteur.arreter(prevenir: false); w.reload() }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        #if DEBUG
        if let j = ProcessInfo.processInfo.environment["ESSAI_JS"] { w.evaluateJavaScript(j + ";0") { _, e in if let e { print("ESSAI", e) } } }
        #endif
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler c: @escaping () -> Void) { let a = UIAlertController(title: nil, message: m, preferredStyle: .alert); a.addAction(UIAlertAction(title: "OK", style: .default) { _ in c() }); present(a, animated: true) }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler c: @escaping (Bool) -> Void) { let a = UIAlertController(title: nil, message: m, preferredStyle: .alert); a.addAction(UIAlertAction(title: "Annuler", style: .cancel) { _ in c(false) }); a.addAction(UIAlertAction(title: "OK", style: .default) { _ in c(true) }); present(a, animated: true) }
}
