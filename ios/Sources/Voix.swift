import Foundation

private let FEN = 400, PAS = 160, NFFT = 512, MEL = 80

/// Trames fbank façon Kaldi, calculées au fil de l'eau (10 ms par trame). Même calcul que public/moteur.js.
final class Trames {
    private var son = [Double](); private var n = 0, base = 0
    private var f = [[Float]](); private(set) var debut = 0
    var fin: Int { debut + f.count }
    private let fenetre = (0..<FEN).map { pow(0.5 - 0.5 * cos(2 * .pi * Double($0) / Double(FEN - 1)), 0.85) }
    private let cosT: [Double], sinT: [Double]
    private let inv: [Int] = (0..<NFFT).map { i in var r = 0; for b in 0..<9 where i & (1 << b) != 0 { r |= 1 << (8 - b) }; return r }
    private let bandes: [(Int, [Double])]
    private var re = [Double](repeating: 0, count: NFFT), im = [Double](repeating: 0, count: NFFT), tr = [Double](repeating: 0, count: FEN)

    init() {
        var co = [Double](), si = [Double](); for i in 0..<NFFT / 2 { let a = 2 * Double.pi * Double(i) / Double(NFFT); co.append(Foundation.cos(a)); si.append(Foundation.sin(a)) }; cosT = co; sinT = si
        func mel(_ x: Double) -> Double { 1127 * log(1 + x / 700) }
        let a = mel(20), d = (mel(7600) - a) / Double(MEL + 1)
        bandes = (0..<MEL).map { m in
            let g = a + Double(m) * d, c = g + d, h = c + d; var deb = -1; var w = [Double]()
            for k in 0..<NFFT / 2 { let x = mel(Double(k) * 16000 / Double(NFFT)); if x > g && x < h { if deb < 0 { deb = k }; w.append(x <= c ? (x - g) / d : (h - x) / d) } }
            return (max(deb, 0), w)
        }
    }

    func ajouter(_ x: [Int16]) {
        if son.count > 16000 * 8 { let d = son.count - 32000; son.removeFirst(d); base += d }
        son.append(contentsOf: x.map { Double($0) / 32768 }); n += x.count
        while true { let d = fin * PAS + PAS / 2 - FEN / 2; if d + FEN > n { break }; f.append(calculer(d)) }
        if f.count > 3000 { f.removeFirst(1500); debut += 1500 }
    }

    private func calculer(_ d: Int) -> [Float] {
        var m = 0.0
        for i in 0..<FEN { let p = d + i; tr[i] = son[(p < 0 ? -p - 1 : p) - base]; m += tr[i] }
        m /= Double(FEN); for i in 0..<FEN { tr[i] -= m }
        for i in stride(from: FEN - 1, to: 0, by: -1) { tr[i] -= 0.97 * tr[i - 1] }; tr[0] -= 0.97 * tr[0]
        for i in 0..<NFFT { re[i] = 0; im[i] = 0 }; for i in 0..<FEN { re[inv[i]] = tr[i] * fenetre[i] }
        re.withUnsafeMutableBufferPointer { re in im.withUnsafeMutableBufferPointer { im in
            var s = 2
            while s <= NFFT {
                let h = s / 2, q = NFFT / s; var i = 0
                while i < NFFT {
                    for j in 0..<h { let c = cosT[j * q], z = -sinT[j * q], a = i + j, b = a + h; let x = re[b] * c - im[b] * z, y = re[b] * z + im[b] * c; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y }
                    i += s
                }
                s *= 2
            }
        } }
        return bandes.map { k, w in var e = 0.0; for i in w.indices { e += w[i] * (re[k + i] * re[k + i] + im[k + i] * im[k + i]) }; return Float(log(max(e, 1.1920929e-7))) }
    }
    func trame(_ i: Int) -> [Float] { f[i - debut] }
}

struct Mot { var m: String; var t: Double; var f: Double }
struct Profil { let id: String; let es: [[Float]] }

func unite(_ v: [Float]) -> [Float] { let q = v.reduce(Float(0)) { $0 + $1 * $1 }.squareRoot(); return q == 0 ? v : v.map { $0 / q } }
func scal(_ a: [Float], _ b: [Float]) -> Float { var s: Float = 0; for i in 0..<min(a.count, b.count) { s += a[i] * b[i] }; return s }
func entiers(_ v: [Float]) -> [Int] { v.map { Int(($0 * 10000).rounded()) } }
/// Résume des fenêtres en une empreinte. Celles qui détonnent (autre voix, bruit) sont écartées.
func resumer(_ f: [[Float]]) -> ([Float], Double) {
    func moy(_ l: [[Float]]) -> [Float] { var m = [Float](repeating: 0, count: l[0].count); for e in l { for i in m.indices { m[i] += e[i] } }; return unite(m) }
    let m = moy(f), g = f.filter { scal($0, m) > 0.5 }; return (g.isEmpty ? m : moy(g), Double(g.count) / Double(f.count))
}

/// Suit qui parle et attribue une voix à chaque mot. Mêmes réglages que le site et qu'Android.
final class Voix {
    private struct Loc { var s: [Float]; var c: [Float]; var n: Int; var profil: String? }
    private struct Point { let t: Double; var v: Int? }
    private let calc: (Trames, Int, Int) -> [Float]?
    private let verrou = NSRecursiveLock()
    private let fen = 130, meme: Float = 0.45, neuf: Float = 0.34, max = 6
    private var pas = 40, pos = 0, locs = [Loc](), points = [Point](), doute = [([Float], Double)](), bruit: Double?
    private var profils = [Profil]()
    private(set) var parole = 0.0
    /// Non nul pendant l'enregistrement d'une voix : on récolte les empreintes sans rien classer.
    var collecte: [[Float]]?
    var connue: (Int, String?) -> Void = { _, _ in }
    var nombre: Int { avec { locs.count } }

    init(_ calc: @escaping (Trames, Int, Int) -> [Float]?) { self.calc = calc }
    private func avec<T>(_ f: () -> T) -> T { verrou.lock(); defer { verrou.unlock() }; return f() }
    func reprendre(_ v: Voix) { locs = v.avec { v.locs } }
    func oublier() { avec { locs = []; points = []; doute = [] } }

    func avancer(_ t: Trames) -> Bool {
        if t.fin < pos + fen { return false }
        if pos < t.debut { pos = t.debut }
        let a = pos, milieu = Double(a + fen / 2) / 100; pos += pas
        if partParole(t, a) < 0.45 { doute = []; return true }
        parole += Double(pas) / 100
        let d0 = DispatchTime.now().uptimeNanoseconds; guard let e = calc(t, a, fen) else { return true }
        let ms = Double(DispatchTime.now().uptimeNanoseconds - d0) / 1e6
        if collecte != nil { collecte!.append(e); return true }
        pas = min(110, Swift.max(40, Int((ms / 10 / 0.3).rounded())))
        avec { let v = classer(e, milieu); points.append(Point(t: milieu, v: v)); if points.count > 3000 { points.removeFirst(1000) } }
        return true
    }

    private func partParole(_ t: Trames, _ a: Int) -> Double {
        let l = (0..<fen).map { i -> Double in let v = t.trame(a + i); var s = 0.0; for b in 5..<60 { s += Double(v[b]) }; return s / 55 }
        let bas = l.sorted()[fen / 10]
        if let b = bruit { bruit = bas < b ? (bas + b) / 2 : b + min(0.05, bas - b) } else { bruit = bas }
        return Double(l.filter { $0 > bruit! + 2.2 }.count) / Double(fen)
    }

    private func apprendre(_ k: Int, _ e: [Float]) { let p = Swift.max(0.04, 1 / Float(locs[k].n + 1)); for i in e.indices { locs[k].s[i] = locs[k].s[i] * (1 - p) + e[i] * p }; locs[k].c = unite(locs[k].s); locs[k].n += 1 }
    private func proche(_ c: [Float], _ p: Profil) -> Float { p.es.map { scal(c, $0) }.max() ?? 0 }

    /// Une voix suivie est-elle une voix enregistrée ? Décidé sur la moyenne de plusieurs fenêtres, avec un net écart sur la deuxième.
    private func identifier(_ k: Int) {
        let l = locs[k]; if l.n < 4 || l.profil == "!" { return }
        if let id = l.profil { if l.n == 20, (profils.first { $0.id == id }.map { proche(l.c, $0) } ?? 0) < 0.48 { locs[k].profil = nil; connue(k, nil) }; return }
        let q = profils.map { (proche(l.c, $0), $0.id) }.sorted { $0.0 > $1.0 }; guard let un = q.first else { return }
        if un.0 >= (l.n < 8 ? 0.6 : 0.55) && un.0 - (q.count > 1 ? q[1].0 : 0) >= 0.07 { locs[k].profil = un.1; connue(k, un.1) }
    }
    func enregistrees(_ l: [Profil]) { avec { profils = l; for k in locs.indices { if let p = locs[k].profil, p != "!", !l.contains(where: { $0.id == p }) { locs[k].profil = nil }; identifier(k) } } }
    /// La personne a corrigé le nom : on ne propose plus rien pour cette voix.
    func detacher(_ v: Int) { avec { if locs.indices.contains(v) { locs[v].profil = "!" } } }
    func empreinteDe(_ v: Int) -> [Float]? { avec { locs.indices.contains(v) && locs[v].n >= 20 ? locs[v].c : nil } }

    private func classer(_ e: [Float], _ t: Double) -> Int? {
        let n = locs.map { scal(e, $0.c) }, k = n.indices.max { n[$0] < n[$1] } ?? -1, s = k < 0 ? -1 : n[k]
        let libre = profils.filter { p in !locs.contains { $0.profil == p.id } }.map { proche(e, $0) }.max() ?? 0
        let autre = libre >= 0.5 && libre > s + 0.05 && locs.count < max // ressemble plus à une voix enregistrée pas encore entendue
        if s >= meme && !autre { apprendre(k, e); identifier(k); doute = []; return k }
        if (s < neuf || autre) && locs.count < max {
            let d = doute.first { t - $0.1 >= 0.75 && t - $0.1 < 2.5 && scal($0.0, e) > meme }
            if d != nil || locs.isEmpty {
                locs.append(Loc(s: e, c: e, n: 1, profil: nil)); let v = locs.count - 1
                if let d { apprendre(v, d.0); for i in points.indices where points[i].t >= d.1 && points[i].v == nil { points[i].v = v } }
                doute = []; return v
            }
            doute.append((e, t)); return nil
        }
        return k >= 0 && s > (meme + neuf) / 2 ? k : nil
    }

    private func qui(_ a: Double, _ b: Double) -> Int? {
        var c = [Int: Double]()
        for p in points.reversed() { if p.t < a - 0.8 { break }; if let v = p.v, p.t < b + 0.8 { c[v, default: 0] += 1 / (1 + 3 * Swift.max(0, a - p.t, p.t - b)) } }
        return c.max { $0.value < $1.value }?.key
    }

    func attribuer(_ mots: [Mot]) -> [Int?] {
        avec {
            var v = mots.map { qui($0.t, $0.f + 0.25) }; if v.isEmpty { return v }
            for i in v.indices.dropFirst() where v[i] == nil { v[i] = v[i - 1] }; for i in v.indices.dropLast().reversed() where v[i] == nil { v[i] = v[i + 1] }
            // Interruption : quelques mots d'une autre voix, encadrés par la même personne et confirmés par au moins deux mesures. Le lissage ne doit pas les effacer.
            var garde = Set<Int>(), d = 1
            while d < v.count - 1 {
                var f = d; while f + 1 < v.count, v[f + 1] == v[d] { f += 1 }
                if let x = v[d], x != v[d - 1], f < v.count - 1, v[f + 1] == v[d - 1], f - d < 12 {
                    let t0 = mots[d].t - 0.4, t1 = mots[f].f + 0.4; if points.filter({ $0.v == x && $0.t > t0 && $0.t < t1 }).count >= 2 { garde.formUnion(d...f) }
                }
                d = f + 1
            }
            var a = 0
            for i in mots.indices where ".!?…".contains(mots[i].m.last ?? " ") || i == mots.count - 1 || mots[i + 1].t - mots[i].f > 0.9 {
                let g = (a...i).filter { !garde.contains($0) }; var c = [Int: Int](); for j in g { if let x = v[j] { c[x, default: 0] += 1 } }
                if let m = c.max(by: { $0.value < $1.value }), Double(m.value) >= 0.7 * Double(g.count) { for j in g { v[j] = m.key } }
                else if i - a >= 2 { for j in a + 1..<i where !garde.contains(j) && v[j - 1] == v[j + 1] { v[j] = v[j - 1] } }
                a = i + 1
            }
            return v
        }
    }
}
