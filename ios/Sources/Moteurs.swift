import AVFoundation
import Speech

/// Texte rendu par un moteur. Les heures sont en secondes depuis le début de la session.
struct Rendu { let mots: [Mot]; let fini: Bool }

protocol Moteur: AnyObject {
    var rendu: (Rendu) -> Void { get set }
    /// Appelé une fois quand le moteur s'arrête de lui-même. « heure » : tout ce qui précède est déjà rendu.
    var fini: (_ erreur: String?, _ heure: Double) -> Void { get set }
    func ajouter(_ x: [Int16])
    func arreter()
}

func tampon(_ x: [Int16]) -> AVAudioPCMBuffer {
    let f = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    let b = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: AVAudioFrameCount(x.count))!; b.frameLength = AVAudioFrameCount(x.count)
    x.withUnsafeBufferPointer { b.int16ChannelData![0].update(from: $0.baseAddress!, count: x.count) }; return b
}

/// Convertit un son au fil de l'eau, sans perdre d'échantillons entre deux morceaux.
final class Convertisseur {
    let sortie: AVAudioFormat; private let c: AVAudioConverter; private let rapport: Double
    init?(_ de: AVAudioFormat, _ vers: AVAudioFormat) { guard let c = AVAudioConverter(from: de, to: vers) else { return nil }; self.c = c; c.primeMethod = .none; sortie = vers; rapport = vers.sampleRate / de.sampleRate }
    func passer(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let o = AVAudioPCMBuffer(pcmFormat: sortie, frameCapacity: AVAudioFrameCount(Double(b.frameLength) * rapport) + 64) else { return nil }
        var donne = false; var e: NSError?
        c.convert(to: o, error: &e) { _, s in if donne { s.pointee = .noDataNow; return nil }; donne = true; s.pointee = .haveData; return b }
        return e == nil && o.frameLength > 0 ? o : nil
    }
}

/// Découpe un texte daté en mots.
func mots(_ t: AttributedString, heure: (AttributedString.Runs.Run) -> (Double, Double)?, defaut: Double) -> [Mot] {
    var r = [Mot](), colle = false, d = defaut
    for run in t.runs {
        let s = String(t[run.range].characters), h = heure(run) ?? (d, d); d = h.1
        let p = s.split(whereSeparator: \.isWhitespace).map(String.init); if p.isEmpty { colle = false; continue }
        let pas = (h.1 - h.0) / Double(p.count)
        for (i, m) in p.enumerated() {
            let a = h.0 + Double(i) * pas
            if i == 0 && colle && !(s.first?.isWhitespace ?? true) && !r.isEmpty { r[r.count - 1].m += m; r[r.count - 1].f = a + pas } else { r.append(Mot(m: m, t: a, f: a + pas)) }
        }
        colle = !(s.last?.isWhitespace ?? true)
    }
    return r
}

/// iOS 26 et plus : le moteur de Notes et de Dictaphone, continu et sur l'appareil.
@available(iOS 26, macOS 26, *)
final class MoteurNeuf: Moteur {
    var rendu: (Rendu) -> Void = { _ in }; var fini: (String?, Double) -> Void = { _, _ in }
    private var analyseur: SpeechAnalyzer?, flux: AsyncStream<AnalyzerInput>.Continuation?, format: AVAudioFormat?, conv: Convertisseur?, tache: Task<Void, Never>?
    private var arrete = false, dernier = 0.0
    private(set) var nom = ""

    static func langue() async -> Locale? {
        let fr = Locale(identifier: "fr-FR")
        if SpeechTranscriber.isAvailable, let l = await SpeechTranscriber.supportedLocale(equivalentTo: fr) { return l }
        return await DictationTranscriber.supportedLocale(equivalentTo: fr)
    }

    /// Prépare le français (téléchargé une fois par le système), puis démarre.
    func demarrer(lexique: [String], rapide: Bool = false, progres: @escaping (Double) -> Void) async throws {
        guard let l = await Self.langue() else { throw Panne("français non proposé par le nouveau moteur") }
        let module: any SpeechModule; let suite: AsyncThrowingStream<(AttributedString, Bool), Error>
        if SpeechTranscriber.isAvailable, await SpeechTranscriber.supportedLocale(equivalentTo: l) != nil {
            let t = SpeechTranscriber(locale: l, transcriptionOptions: [], reportingOptions: rapide ? [.volatileResults, .fastResults] : [.volatileResults], attributeOptions: [.audioTimeRange])
            nom = "SpeechTranscriber"; module = t; suite = Self.lire(t.results) { ($0.text, $0.isFinal) }
        } else {
            let t = DictationTranscriber(locale: l, contentHints: [.farField], transcriptionOptions: [.punctuation], reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [.audioTimeRange])
            nom = "DictationTranscriber"; module = t; suite = Self.lire(t.results) { ($0.text, $0.isFinal) }
        }
        if let q = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
            let o = q.progress.observe(\.fractionCompleted, options: [.initial]) { p, _ in progres(p.fractionCompleted) }
            defer { o.invalidate() }; try await q.downloadAndInstall()
        }
        let a = SpeechAnalyzer(modules: [module]); analyseur = a
        if !lexique.isEmpty { let c = AnalysisContext(); c.contextualStrings[.general] = lexique; try? await a.setContext(c) }
        guard let f = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { throw Panne("aucun format de son accepté") }
        format = f; try await a.prepareToAnalyze(in: f)
        let (s, c) = AsyncStream<AnalyzerInput>.makeStream(); flux = c
        tache = Task { [weak self] in
            var e: String?
            do { for try await (t, fin) in suite { guard let self, !self.arrete else { break }
                let m = mots(t, heure: { r in r.audioTimeRange.map { ($0.start.seconds, $0.end.seconds) } }, defaut: self.dernier)
                if fin, let x = m.last { self.dernier = x.f }; self.rendu(Rendu(mots: m, fini: fin)) } } catch let x { e = Panne.texte(x) }
            guard let self, !self.arrete else { return }; self.arrete = true; self.fini(e, self.dernier)
        }
        try await a.start(inputSequence: s)
    }
    private static func lire<S: AsyncSequence & Sendable>(_ s: S, _ f: @escaping @Sendable (S.Element) -> (AttributedString, Bool)) -> AsyncThrowingStream<(AttributedString, Bool), Error> where S.Element: Sendable {
        AsyncThrowingStream { c in let t = Task { do { for try await x in s { c.yield(f(x)) }; c.finish() } catch { c.finish(throwing: error) } }; c.onTermination = { _ in t.cancel() } }
    }
    func ajouter(_ x: [Int16]) {
        guard let flux, let format, !arrete else { return }; let b = tampon(x)
        if b.format == format { flux.yield(AnalyzerInput(buffer: b)); return }
        if conv == nil { conv = Convertisseur(b.format, format) }; if let o = conv?.passer(b) { flux.yield(AnalyzerInput(buffer: o)) }
    }
    /// Pour les essais sur fichier : laisse finir le texte en attente.
    func terminer() async { flux?.finish(); try? await analyseur?.finalizeAndFinishThroughEndOfInput(); await tache?.value }
    func arreter() { arrete = true; flux?.finish(); tache?.cancel(); let a = analyseur; Task { await a?.cancelAndFinishNow() } }
}

/// Avant iOS 26 : la dictée classique, relancée à chaque silence pour rester continue.
final class MoteurAncien: Moteur {
    var rendu: (Rendu) -> Void = { _ in }; var fini: (String?, Double) -> Void = { _, _ in }
    private let q = SFSpeechAudioBufferRecognitionRequest(); private var tache: SFSpeechRecognitionTask?, rec: SFSpeechRecognizer?
    private var arrete = false, acquis = [Mot](), vus = [Mot](), change = Date(), veille: Timer?
    let local: Bool

    init?(lexique: [String]) {
        guard let r = SFSpeechRecognizer(locale: Locale(identifier: "fr-FR")), r.isAvailable else { return nil }
        rec = r; local = r.supportsOnDeviceRecognition
        q.shouldReportPartialResults = true; q.requiresOnDeviceRecognition = local; q.taskHint = .dictation; q.addsPunctuation = true; q.contextualStrings = lexique
    }
    func demarrer() { // fil principal
        rec?.queue = .main
        tache = rec?.recognitionTask(with: q) { [weak self] r, e in
            guard let self, !self.arrete else { return }
            if let r {
                let m = r.bestTranscription.segments.map { Mot(m: $0.substring, t: $0.timestamp, f: $0.timestamp + $0.duration) }.filter { !$0.m.isEmpty }
                if m.count + 2 < self.vus.count && m.first?.m.lowercased() != self.vus.first?.m.lowercased() { self.acquis += self.vus } // certains iOS repartent de zéro après un silence
                if !m.isEmpty { if m.map(\.m) != self.vus.map(\.m) { self.change = Date() }; self.vus = m; self.rendu(Rendu(mots: self.acquis + m, fini: false)) }
            }
            if e != nil || r?.isFinal == true { self.clore(e.map { Panne.texte($0) }) }
        }
        veille = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self, !self.arrete, !self.vus.isEmpty else { return }; let d = Date().timeIntervalSince(self.change), n = self.acquis.count + self.vus.count
            if d > 1.6 || (n > 45 && d > 0.7) { self.clore(nil) }
        }
    }
    private func clore(_ e: String?) {
        guard !arrete else { return }; let m = acquis + vus; arreter(); if !m.isEmpty { rendu(Rendu(mots: m, fini: true)) }
        let d = m.last.map { $0.f } ?? 0; fini(m.isEmpty ? e : nil, d)
    }
    func ajouter(_ x: [Int16]) { if !arrete { q.append(tampon(x)) } }
    func arreter() { arrete = true; veille?.invalidate(); q.endAudio(); tache?.cancel(); tache = nil }
}

struct Panne: Error { let m: String; init(_ m: String) { self.m = m }; static func texte(_ e: Error) -> String { (e as? Panne)?.m ?? { let n = e as NSError; return "\(n.domain) \(n.code)" }() } }
