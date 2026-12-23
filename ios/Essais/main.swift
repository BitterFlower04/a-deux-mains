// Essai sur Mac : le même code que l'appli, sur des voix françaises enregistrées.
import AVFoundation
import Speech
setvbuf(stdout, nil, _IONBF, 0)
let dos = CommandLine.arguments[1], modele = CommandLine.arguments[2]
func lire(_ n: String) -> [Int16] { let d = try! Data(contentsOf: URL(fileURLWithPath: dos + "/" + n)); return d.dropFirst(44).withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) } }
func blocs(_ x: [Int16], _ n: Int = 1600) -> [[Int16]] { stride(from: 0, to: x.count, by: n).map { Array(x[$0..<min($0 + n, x.count)]) } }
let e = try! Empreinte(modele); let calc = { (t: Trames, a: Int, n: Int) in e.calculer(t, a, n) }
func profil(_ n: String) -> Profil { let v = Voix(calc), t = Trames(); v.collecte = []; for b in blocs(lire(n + ".wav")) { t.ajouter(b); while v.collecte!.count < 30, v.avancer(t) {} }; let (m, net) = resumer(v.collecte!); print("profil", n, v.collecte!.count, "fenêtres, netteté", net); return Profil(id: n, es: [unite(entiers(m).map(Float.init))]) }
do { // mêmes valeurs que le site ?
    let x = lire("lea.wav"), t = Trames(); for b in blocs(Array(x.prefix(16000 * 7))) { t.ajouter(b) }
    func f(_ v: ArraySlice<Float>) -> String { v.map { String(format: "%.3f", $0) }.joined(separator: " ") }
    print("T0", f(t.trame(0)[0..<8])); precondition(abs(t.trame(150)[0] + 8.629) < 0.01, "calcul différent du site"); print("T150", f(t.trame(150)[0..<8]), f(t.trame(150)[70..<80])); let d = Date(); let a = e.calculer(t, 100, 130)!; print("E100", f(a[0..<10]), "ms", Date().timeIntervalSince(d) * 1000); print("E400", f(e.calculer(t, 400, 130)![0..<10]))
}
let conv = lire("conversation.wav"), v = Voix(calc), t = Trames(); var noms = [Int: String]()
v.connue = { k, p in noms[k] = p }; v.enregistrees([profil("lea"), profil("paul")]); for b in blocs(conv) { t.ajouter(b); while v.avancer(t) {} }
let s = Double(conv.count) / 16000; print("voix", v.nombre, noms); print("chronologie", v.attribuer((1..<Int(s)).map { Mot(m: "m.", t: Double($0), f: Double($0) + 0.2) }).map { $0.map { noms[$0]?.prefix(1).description ?? "?" } ?? "." }.joined())
print(Set(noms.values) == ["lea", "paul"] ? "VOIX OK" : "VOIX KO")

func essayer(_ rapide: Bool) async {
    guard #available(macOS 26, *) else { return print("macOS trop ancien") }
    let ref = try! String(contentsOfFile: dos + "/conversation.txt", encoding: .utf8)
    func norme(_ s: String) -> [String] { s.lowercased().replacingOccurrences(of: "’", with: "'").map { $0.isLetter || $0.isNumber || $0 == "'" ? $0 : " " }.reduce("") { $0 + String($1) }.split(separator: " ").map(String.init) }
    print("SpeechTranscriber disponible", SpeechTranscriber.isAvailable, "langue", await MoteurNeuf.langue()?.identifier ?? "aucune")
    let m = MoteurNeuf(); var txt = [Mot](), vagues = 0, retards = [Double](); let t0 = Date(); var deb = Date()
    m.rendu = { r in if r.fini { txt += r.mots } else { vagues += 1; if vagues % 25 == 1 { print(String(format: "  à %.1f s : texte jusqu'à %.1f s", Date().timeIntervalSince(deb), r.mots.last?.f ?? 0)) }; if let x = r.mots.last { retards.append(Date().timeIntervalSince(deb) - x.f) } } }; m.fini = { e, h in print("fini", e ?? "sans erreur", h) }
    do { try await m.demarrer(lexique: [], rapide: rapide) { p in print("téléchargement", Int(p * 100), "%") } } catch { return print("ÉCHEC", Panne.texte(error), error) }
    print(m.nom, "prêt en", Date().timeIntervalSince(t0)); deb = Date()
    for b in blocs(conv) { m.ajouter(b); try? await Task.sleep(nanoseconds: 98_000_000) }; await m.terminer()
    let a = norme(ref), h = norme(txt.map(\.m).joined(separator: " ")); var d = Array(0...h.count)
    for i in 1...max(a.count, 1) where !a.isEmpty { var p = d[0]; d[0] = i; for j in stride(from: 1, through: h.count, by: 1) { let c = d[j]; d[j] = min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] == h[j - 1] ? 0 : 1)); p = c } }
    retards.sort(); print("rapide", rapide, "mots faux %", Double(d[h.count]) / Double(a.count) * 100, "affichages provisoires", vagues, "retard médian", retards.isEmpty ? -1 : retards[retards.count / 2])
    let q = v.attribuer(txt); var l = ""; var p: Int? = -9; for (x, k) in zip(txt, q) { if k != p { l += "\n[\(k.map { noms[$0] ?? "voix \($0 + 1)" } ?? "-")] "; p = k }; l += x.m + " " }; print(l)
}
await essayer(false); await essayer(true); print("FIN"); _exit(0)
