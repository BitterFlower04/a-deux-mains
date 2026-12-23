import Foundation

/// Empreinte de voix (WeSpeaker CAM++).
final class Empreinte {
    private let v: OpaquePointer
    init(_ chemin: String) throws {
        var e = [CChar](repeating: 0, count: 200); guard let v = adm_ouvrir(chemin, &e) else { throw Panne("modèle de voix : " + String(cString: e)) }; self.v = v
    }
    deinit { adm_fermer(v) }
    func calculer(_ t: Trames, _ a: Int, _ n: Int) -> [Float]? {
        var x = [Float](); x.reserveCapacity(n * 80); for i in 0..<n { x += t.trame(a + i) }
        for b in 0..<80 { var m: Float = 0; for i in 0..<n { m += x[i * 80 + b] }; m /= Float(n); for i in 0..<n { x[i * 80 + b] -= m } }
        var o = [Float](repeating: 0, count: 1024); let k = adm_calculer(v, x, Int32(n), &o, 1024); return k > 0 ? unite(Array(o.prefix(Int(k)))) : nil
    }
}
