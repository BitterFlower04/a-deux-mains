import Foundation
import OnnxRuntimeBindings

/// Empreinte de voix (WeSpeaker CAM++).
final class Empreinte {
    private let env: ORTEnv, s: ORTSession, entree: String, sortie: String
    init(_ chemin: String) throws {
        env = try ORTEnv(loggingLevel: .warning); let o = try ORTSessionOptions(); try o.setIntraOpNumThreads(2)
        s = try ORTSession(env: env, modelPath: chemin, sessionOptions: o); entree = try s.inputNames()[0]; sortie = try s.outputNames()[0]
    }
    func calculer(_ t: Trames, _ a: Int, _ n: Int) -> [Float]? {
        var x = [Float](); x.reserveCapacity(n * 80); for i in 0..<n { x += t.trame(a + i) }
        for b in 0..<80 { var m: Float = 0; for i in 0..<n { m += x[i * 80 + b] }; m /= Float(n); for i in 0..<n { x[i * 80 + b] -= m } }
        do {
            let d = x.withUnsafeBytes { NSMutableData(bytes: $0.baseAddress!, length: $0.count) }
            let v = try ORTValue(tensorData: d, elementType: .float, shape: [1, NSNumber(value: n), 80])
            guard let r = try s.run(withInputs: [entree: v], outputNames: [sortie], runOptions: nil)[sortie] else { return nil }
            let o = try r.tensorData() as Data; return unite(o.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) })
        } catch { return nil }
    }
}
