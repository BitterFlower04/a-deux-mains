import AVFoundation
import Speech
import UIKit

/// Écoute continue : un seul micro, partagé entre le moteur vocal d'Apple et le suivi des voix.
final class Ecouteur {
    enum Choix: String { case APPAREIL, ANCIEN }
    private let dire: ([String: Any]) -> Void
    private let son = AVAudioEngine(); private var conv: Convertisseur?, branche = false
    private let file = DispatchQueue(label: "son", qos: .userInteractive), fileVoix = DispatchQueue(label: "voix", qos: .userInitiated)
    // horloge commune : nombre d'échantillons captés (file « son »)
    private var total = 0, anneau = [Int16](repeating: 0, count: 16000 * 30), sessionSon: Moteur?
    private let verrouTotal = NSLock(); private var heure: Double { verrouTotal.lock(); defer { verrouTotal.unlock() }; return Double(total) / 16000 }

    private(set) var actif = false, apprend = false, voulu = Choix.APPAREIL, moteur = Choix.APPAREIL
    var pause = false
    private var essai = 0, echecs = 0, moteurCourant: Moteur?, depart = 0.0, lexique = [String](), interrompu = false
    private var id = 0, vus = [Double](), texte = [Mot](), dernieres = [(id: Int, mots: [Mot], cle: [Int?])]()
    private var empreinte: Empreinte?, voix: Voix?, trames = Trames(), decalage = 0.0, retard = 0
    private var profils = [Profil](), retenir = Set<Int>()

    init(_ dire: @escaping ([String: Any]) -> Void) {
        self.dire = { o in if Thread.isMainThread { dire(o) } else { DispatchQueue.main.async { dire(o) } } }
        let c = NotificationCenter.default
        c.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in // appel, Siri, autre appli
            guard let self, let t = (n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init) else { return }
            if t == .began { self.interrompu = self.actif; if self.actif { self.note("interrompu"); self.fermerMicro() }; if self.apprend { self.finApprendre(); self.dire(["type": "apprendErreur", "m": "Enregistrement interrompu. Recommencez quand vous êtes prêt."]) } }
            else if self.interrompu { self.interrompu = false; self.reprendre() }
        }
        c.addObserver(forName: .AVAudioEngineConfigurationChange, object: son, queue: .main) { [weak self] _ in guard let self, self.actif || self.apprend, !self.interrompu else { return }; self.note("micro changé"); self.fermerMicro(); self.reprendre() }
    }

    /* ---------- journal technique : jamais de paroles dedans ---------- */
    private var journal = [String](); private let t0 = Date()
    func note(_ m: String) { let l = String(format: "%.1f s  ", Date().timeIntervalSince(t0)) + m; print("ecoute", l); DispatchQueue.main.async { self.journal.append(l); if self.journal.count > 70 { self.journal.removeFirst() } } }
    func diagnostic() -> String {
        var u = utsname(); uname(&u); let modele = withUnsafeBytes(of: &u.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        return (["À deux mains \(v) · \(modele) · iOS \(UIDevice.current.systemVersion)", "Demandé \(voulu) · utilisé \(moteur) · dictée autorisée : \(SFSpeechRecognizer.authorizationStatus() == .authorized)"] + journal).joined(separator: "\n")
    }

    /* ---------- commandes de la page (fil principal) ---------- */
    func lexique(_ l: [String]) { lexique = Array(l.prefix(100)) }
    func demarrer(_ c: Choix) {
        arreter(prevenir: false); actif = true; pause = false; voulu = c; moteur = c; echecs = 0; texte = []; vus = []; note("demande \(c)")
        guard ouvrirMicro() else { actif = false; return erreur("Le micro n’a pas pu démarrer. Fermez l’appli qui l’utilise, puis réessayez.") }
        etat("demarre"); ouvrirSession(depuis: heure)
    }
    func arreter(prevenir: Bool = true) {
        let etait = actif; actif = false; apprend = false; interrompu = false; essai += 1
        if etait, !texte.isEmpty { publier(texte, true) }
        fermerSession(); fermerMicro(); if etait && prevenir { etat("arrete") }
    }
    func oublier() { voix?.oublier(); dernieres = []; retenir = [] }
    func profils(_ l: [Profil]) { profils = l; voix?.enregistrees(l) }
    func detacher(_ v: Int) { voix?.detacher(v) }
    func retenir(_ v: Int) { retenir.insert(v); surVoix() }
    private func surVoix() { for v in retenir { if let e = voix?.empreinteDe(v) { retenir.remove(v); dire(["type": "empreinte", "v": v, "e": entiers(e), "net": 1.0]) } } }
    /// Écoute une personne parler seule une quinzaine de secondes. Le son n'est pas gardé.
    func apprendre() {
        arreter(prevenir: false); pause = false; apprend = true; note("enregistrement d'une voix")
        if !ouvrirMicro() { apprend = false; dire(["type": "apprendErreur", "m": "Le micro n’a pas pu démarrer."]) }
    }
    func finApprendre() { if apprend { apprend = false; if !actif { fermerMicro() } } }

    /* ---------- micro ---------- */
    private func ouvrirMicro() -> Bool {
        do {
            let s = AVAudioSession.sharedInstance(); try s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothA2DP]); try s.setActive(true)
            let e = son.inputNode, f = e.outputFormat(forBus: 0); guard f.sampleRate > 0, f.channelCount > 0 else { note("aucune entrée micro"); return false }
            let vers = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
            guard let c = Convertisseur(f, vers) else { note("format micro refusé"); return false }; conv = c
            preparerVoix()
            e.installTap(onBus: 0, bufferSize: 2048, format: f) { [weak self] b, _ in
                guard let self, !self.pause, let o = c.passer(b), let p = o.int16ChannelData else { return } // pendant une réponse lue, on ne s'écoute pas soi-même
                self.recevoir(Array(UnsafeBufferPointer(start: p[0], count: Int(o.frameLength))))
            }
            branche = true; son.prepare(); try son.start(); return true
        } catch { note("micro : \(Panne.texte(error))"); fermerMicro(); return false }
    }
    private func fermerMicro() { if branche { son.inputNode.removeTap(onBus: 0); branche = false }; son.stop() }
    private func reprendre() {
        guard actif || apprend else { return }
        if !ouvrirMicro() { let a = apprend; arreter(prevenir: false); if a { dire(["type": "apprendErreur", "m": "Le micro a été coupé."]) } else { erreur("Le micro a été coupé. Appuyez sur Écouter pour reprendre.") } }
    }
    func recevoir(_ x: [Int16]) {
        file.async {
            for (i, v) in x.enumerated() { self.anneau[(self.total + i) % self.anneau.count] = v }
            self.verrouTotal.lock(); self.total += x.count; self.verrouTotal.unlock(); self.sessionSon?.ajouter(x)
        }
        fileVoix.async { self.suivre(x) }
    }

    /* ---------- voix ---------- */
    private func preparerVoix() {
        let h = heure, apprendre = apprend, connus = profils
        fileVoix.async {
            if self.empreinte == nil { do { guard let c = Bundle.main.path(forResource: "voix", ofType: "onnx") else { throw Panne("modèle absent") }; self.empreinte = try Empreinte(c) } catch { self.note("couleurs impossibles : \(Panne.texte(error))"); if apprendre { self.dire(["type": "apprendErreur", "m": "Cet iPhone n’arrive pas à analyser les voix."]) } else { self.etat("sansvoix") } } }
            let e = self.empreinte, v = Voix { t, a, n in e?.calculer(t, a, n) }; self.trames = Trames()
            if apprendre { v.collecte = [] }
            v.connue = { [weak self] k, p in self?.note(p == nil ? "voix \(k + 1) : reconnaissance retirée" : "voix \(k + 1) reconnue"); self?.dire(["type": "connue", "v": k, "p": p ?? NSNull()]) }
            DispatchQueue.main.sync { if !apprendre { if let a = self.voix { v.reprendre(a) }; self.voix = v; self.decalage = h } }
            if !apprendre { v.enregistrees(connus) }; self.voixSon = v
        }
    }
    private var voixSon: Voix?
    private func suivre(_ x: [Int16]) {
        guard let v = voixSon else { return }; trames.ajouter(x)
        if v.collecte != nil {
            let n = v.collecte!.count; if n >= 30 { return }; while v.collecte!.count < 30, v.avancer(trames) {}
            let r = v.collecte!; if r.count != n { dire(["type": "apprend", "p": Double(r.count) / 30]) }
            if r.count >= 30 { let (m, net) = resumer(r); DispatchQueue.main.async { if self.apprend { self.finApprendre(); self.note(String(format: "voix enregistrée, netteté %.2f", net)); self.dire(["type": "empreinte", "v": -1, "e": entiers(m), "net": net]) } } }
            return
        }
        var bouge = false; while v.avancer(trames) { bouge = true }
        if bouge { DispatchQueue.main.async { if !self.retenir.isEmpty { self.surVoix() }; self.revoir() } }
    }

    /* ---------- moteur vocal ---------- */
    private func ouvrirSession(depuis: Double) {
        guard actif else { return }; essai += 1; let e = essai; depart = depuis
        if moteur == .APPAREIL, #available(iOS 26, *) {
            let m = MoteurNeuf(); let mots = lexique
            Task { @MainActor in
                do {
                    var dit = -1; self.surveiller(e)
                    try await m.demarrer(lexique: mots) { p in DispatchQueue.main.async { let c = Int(p * 100); if self.essai == e, c / 5 != dit { dit = c / 5; self.avance = Date(); self.dire(["type": "etat", "e": "progres", "p": c, "moteur": self.moteur.rawValue, "couleurs": true]) } } }
                    guard self.essai == e, self.actif else { return m.arreter() }
                    self.note("\(m.nom) prêt"); if dit >= 0 { self.etat("telechargefini") }; self.brancher(m, e, depuis: dit >= 0 ? self.heure : depuis)
                } catch { guard self.essai == e, self.actif else { return }; self.note("nouveau moteur : \(Panne.texte(error))"); self.changer() }
            }
        } else {
            if moteur == .APPAREIL { note("iOS antérieur à 26 : dictée classique"); moteur = .ANCIEN; etat("moteur") }
            SFSpeechRecognizer.requestAuthorization { a in DispatchQueue.main.async {
                guard self.essai == e, self.actif else { return }
                guard a == .authorized else { self.arreter(prevenir: false); return self.erreur("La reconnaissance vocale est bloquée. Autorisez-la dans Réglages, Applis, À deux mains.") }
                guard let m = MoteurAncien(lexique: self.lexique) else { self.arreter(prevenir: false); return self.erreur("La dictée en français n’est pas disponible. Activez-la dans Réglages, Général, Clavier.") }
                if self.echecs == 0, self.moteurCourant == nil { self.note("dictée classique, sur l'appareil : \(m.local)") }
                self.brancher(m, e, depuis: depuis); m.demarrer()
            } }
        }
    }
    /// Si Apple tarde à installer le français, la dictée classique prend le relais. L'installation continue pour la fois suivante.
    private var avance = Date()
    private func surveiller(_ e: Int) {
        avance = Date()
        func voir() { DispatchQueue.main.asyncAfter(deadline: .now() + 2) { guard self.essai == e, self.actif, self.moteurCourant == nil, self.moteur == .APPAREIL else { return }
            if Date().timeIntervalSince(self.avance) > 15 { self.note("le français n'arrive pas, relais"); self.etat("relais"); self.changer() } else { voir() } } }
        voir()
    }
    private func brancher(_ m: Moteur, _ e: Int, depuis: Double) {
        moteurCourant = m
        m.rendu = { [weak self] r in DispatchQueue.main.async { guard let self, self.moteurCourant === m, !r.mots.isEmpty else { return }; self.echecs = 0; self.recu(r) } }
        m.fini = { [weak self] x, h in DispatchQueue.main.async {
            guard let self, self.moteurCourant === m, self.actif else { return }; if let x { self.note("\(self.moteur) : \(x)") }
            if !self.texte.isEmpty { self.publier(self.texte, true) }
            let fin = h > 0 ? self.depart + h : self.heure; self.moteurCourant = nil; self.file.async { self.sessionSon = nil }
            if x != nil { self.echecs += 1 }; if self.echecs >= 5 { return self.changer() }
            let s = max(fin, self.heure - 8); if self.echecs == 0 { self.ouvrirSession(depuis: s) } else { let n = self.essai; DispatchQueue.main.asyncAfter(deadline: .now() + 0.3 * Double(self.echecs)) { if self.essai == n { self.ouvrirSession(depuis: s) } } }
        } }
        file.sync { // le son capté pendant le démarrage est rejoué : rien n'est perdu
            let d = min(self.total, max(Int(depuis * 16000), self.total - self.anneau.count, 0)); self.depart = Double(d) / 16000
            var i = d; while i < self.total { let n = min(self.total - i, 1600); m.ajouter((0..<n).map { self.anneau[(i + $0) % self.anneau.count] }); i += n }
            self.sessionSon = m
        }
        etat("pret")
    }
    private func fermerSession() { let m = moteurCourant; moteurCourant = nil; file.async { self.sessionSon = nil }; m?.arreter() }
    private func changer() {
        fermerSession(); echecs = 0
        if moteur == .APPAREIL { moteur = .ANCIEN; etat("moteur"); ouvrirSession(depuis: max(0, heure - 8)) }
        else { arreter(prevenir: false); erreur("Le moteur vocal de l’iPhone ne répond pas. Redémarrez l’iPhone, puis envoyez le diagnostic (onglet Plus).") }
    }

    /* ---------- phrases ---------- */
    private func recu(_ r: Rendu) {
        let sur = (r.mots.last?.f ?? 0) > 0; while vus.count > r.mots.count { vus.removeLast() }; while vus.count < r.mots.count { vus.append(heure - 0.6) }
        let m = r.mots.enumerated().map { i, x in sur ? Mot(m: x.m, t: x.t + depart, f: x.f + depart) : Mot(m: x.m, t: vus[i], f: vus[i] + 0.2) } // sans heure : celle de l'apparition
        publier(m, r.fini)
    }
    private func publier(_ m: [Mot], _ fini: Bool) {
        let v = attribuer(m); envoyer(id, m, v, fini)
        if fini { dernieres.append((id, m, v)); if dernieres.count > 4 { dernieres.removeFirst() }; id += 1; vus = []; texte = [] } else { texte = m }
    }
    private func attribuer(_ m: [Mot]) -> [Int?] { let d = decalage; return voix?.attribuer(m.map { Mot(m: $0.m, t: $0.t - d, f: $0.f - d) }) ?? m.map { _ in nil } }
    private func envoyer(_ i: Int, _ m: [Mot], _ v: [Int?], _ fini: Bool) { dire(["type": "phrase", "id": i, "mots": zip(m, v).map { [$0.m, $1.map { $0 as Any } ?? NSNull(), $0.t, $0.f] as [Any] }, "fini": fini]) }
    private func revoir() { // une voix reconnue après coup recolore les phrases récentes
        guard actif else { return }; if !texte.isEmpty { envoyer(id, texte, attribuer(texte), false) }
        for i in dernieres.indices { let v = attribuer(dernieres[i].mots); if v != dernieres[i].cle { dernieres[i].cle = v; envoyer(dernieres[i].id, dernieres[i].mots, v, true) } }
    }
    private func etat(_ e: String) { dire(["type": "etat", "e": e, "moteur": moteur.rawValue, "couleurs": e != "sansvoix"]) }
    private func erreur(_ m: String) { dire(["type": "erreur", "m": m]) }
}
