package fr.adeuxmains

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.nio.FloatBuffer
import kotlin.math.*

private const val FEN = 400
private const val PAS = 160
private const val NFFT = 512
private const val MEL = 80

/** Trames fbank façon Kaldi, calculées au fil de l'eau (10 ms par trame). Même calcul que public/moteur.js. */
class Trames {
    private val son = ShortArray(16000 * 8); private var n = 0L; private var base = 0L
    private val f = ArrayList<FloatArray>(); var debut = 0L; private set
    val fin get() = debut + f.size
    private val fenetre = DoubleArray(FEN) { (.5 - .5 * cos(2 * PI * it / (FEN - 1))).pow(.85) }
    private val bandes: List<Pair<Int, DoubleArray>>
    private val re = DoubleArray(NFFT); private val im = DoubleArray(NFFT); private val tr = DoubleArray(FEN)
    private val cosT = DoubleArray(NFFT / 2) { cos(2 * PI * it / NFFT) }; private val sinT = DoubleArray(NFFT / 2) { sin(2 * PI * it / NFFT) }
    private val inv = IntArray(NFFT) { Integer.reverse(it) ushr 23 }

    init {
        fun mel(x: Double) = 1127 * ln(1 + x / 700)
        val a = mel(20.0); val d = (mel(7600.0) - a) / (MEL + 1)
        bandes = List(MEL) { m ->
            val g = a + m * d; val c = g + d; val h = c + d; var deb = -1; val w = ArrayList<Double>()
            for (k in 0 until NFFT / 2) { val x = mel(k * 16000.0 / NFFT); if (x > g && x < h) { if (deb < 0) deb = k; w += if (x <= c) (x - g) / d else (h - x) / d } }
            deb to w.toDoubleArray()
        }
    }

    fun ajouter(x: ShortArray, l: Int) {
        if (n - base + l > son.size) { val d = n - 32000 - base; System.arraycopy(son, d.toInt(), son, 0, (n - base - d).toInt()); base += d }
        System.arraycopy(x, 0, son, (n - base).toInt(), l); n += l
        while (true) { val d = fin * PAS + PAS / 2 - FEN / 2; if (d + FEN > n) break; f += calculer(d) }
        if (f.size > 3000) { f.subList(0, 1500).clear(); debut += 1500 }
    }

    private fun calculer(d: Long): FloatArray {
        var m = 0.0
        for (i in 0 until FEN) { val p = d + i; tr[i] = son[((if (p < 0) -p - 1 else p) - base).toInt()] / 32768.0; m += tr[i] }
        m /= FEN; for (i in 0 until FEN) tr[i] -= m
        for (i in FEN - 1 downTo 1) tr[i] -= .97 * tr[i - 1]; tr[0] -= .97 * tr[0]
        re.fill(0.0); im.fill(0.0); for (i in 0 until FEN) re[inv[i]] = tr[i] * fenetre[i]
        var s = 2
        while (s <= NFFT) {
            val h = s / 2; val q = NFFT / s
            for (i in 0 until NFFT step s) for (j in 0 until h) {
                val c = cosT[j * q]; val z = -sinT[j * q]; val a = i + j; val b = a + h
                val x = re[b] * c - im[b] * z; val y = re[b] * z + im[b] * c
                re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y
            }
            s *= 2
        }
        return FloatArray(MEL) { b -> val (k, w) = bandes[b]; var e = 0.0; for (i in w.indices) e += w[i] * (re[k + i].pow(2) + im[k + i].pow(2)); ln(max(e, 1.1920929e-7)).toFloat() }
    }

    fun trame(i: Long) = f[(i - debut).toInt()]
}

/** Empreinte de voix (WeSpeaker CAM++). */
class Empreinte(modele: ByteArray) : AutoCloseable {
    private val env = OrtEnvironment.getEnvironment()
    private val s: OrtSession = env.createSession(modele, OrtSession.SessionOptions().apply { setIntraOpNumThreads(2) })
    fun calculer(t: Trames, a: Long, n: Int): FloatArray {
        val x = FloatArray(n * MEL); for (i in 0 until n) System.arraycopy(t.trame(a + i), 0, x, i * MEL, MEL)
        for (b in 0 until MEL) { var m = 0f; for (i in 0 until n) m += x[i * MEL + b]; m /= n; for (i in 0 until n) x[i * MEL + b] -= m }
        OnnxTensor.createTensor(env, FloatBuffer.wrap(x), longArrayOf(1, n.toLong(), MEL.toLong())).use { e ->
            s.run(mapOf(s.inputNames.first() to e)).use { r ->
                @Suppress("UNCHECKED_CAST") val v = (r[0].value as Array<FloatArray>)[0]
                val q = sqrt(v.sumOf { (it * it).toDouble() }).toFloat(); return FloatArray(v.size) { v[it] / q }
            }
        }
    }
    override fun close() = s.close()
}

data class Mot(val m: String, val t: Double, val f: Double)

/** Voix enregistrée par l'utilisateur : une ou plusieurs empreintes. */
class Profil(val id: String, val es: List<FloatArray>)
fun unite(v: FloatArray): FloatArray { val q = sqrt(v.sumOf { (it * it).toDouble() }).toFloat().let { if (it == 0f) 1f else it }; return FloatArray(v.size) { v[it] / q } }
fun entiers(v: FloatArray) = IntArray(v.size) { (v[it] * 10000).roundToInt() }
/** Résume des fenêtres en une empreinte. Celles qui détonnent (autre voix, bruit) sont écartées. */
fun resumer(f: List<FloatArray>): Pair<FloatArray, Double> {
    fun moy(l: List<FloatArray>) = unite(FloatArray(l[0].size) { i -> var s = 0f; for (e in l) s += e[i]; s })
    val m = moy(f); val g = f.filter { e -> var s = 0f; for (i in e.indices) s += e[i] * m[i]; s > .5f }
    return (if (g.isEmpty()) m else moy(g)) to g.size / f.size.toDouble()
}

/** Suit qui parle et attribue une voix à chaque mot. Mêmes réglages que la version web. */
class Voix(private val calc: (Trames, Long, Int) -> FloatArray) {
    private class Loc(var s: FloatArray, var c: FloatArray, var n: Int, var profil: String? = null)
    private class Point(val t: Double, @Volatile var v: Int?)
    private val fen = 130; private var pas = 40; private val meme = .45f; private val neuf = .34f; private val max = 6
    private val locs = ArrayList<Loc>(); private val points = ArrayList<Point>(); private var pos = 0L
    private val doute = ArrayList<Pair<FloatArray, Double>>(); private var bruit: Double? = null
    /** Secondes de parole entendues depuis le début, pour vérifier que la transcription suit. */
    @Volatile var parole = 0.0; private set

    /** Non nul pendant l'enregistrement d'une voix : on récolte les empreintes sans rien classer. */
    var collecte: ArrayList<FloatArray>? = null
    var connue: (Int, String?) -> Unit = { _, _ -> }
    private var profils = listOf<Profil>()

    /** Garde les voix déjà connues quand on relance l'écoute. */
    fun reprendre(v: Voix) { synchronized(v) { locs += v.locs } }

    @Synchronized fun oublier() { locs.clear(); points.clear(); doute.clear() }

    fun avancer(t: Trames): Boolean {
        if (t.fin < pos + fen) return false
        if (pos < t.debut) pos = t.debut
        val a = pos; val milieu = (a + fen / 2) / 100.0; pos += pas
        if (partParole(t, a) < .45) { doute.clear(); return true }
        parole += pas / 100.0
        val d0 = System.nanoTime(); val e = calc(t, a, fen); val ms = (System.nanoTime() - d0) / 1e6
        collecte?.let { it += e; return true }
        pas = (ms / 10 / .3).roundToInt().coerceIn(40, 110)
        synchronized(this) { points += Point(milieu, classer(e, milieu)); if (points.size > 3000) points.subList(0, 1000).clear() }
        return true
    }

    private fun partParole(t: Trames, a: Long): Double {
        val l = DoubleArray(fen) { i -> val v = t.trame(a + i); var s = 0.0; for (b in 5 until 60) s += v[b]; s / 55 }
        val bas = l.sortedArray()[fen / 10]; val b = bruit
        bruit = if (b == null) bas else if (bas < b) (bas + b) / 2 else b + min(.05, bas - b)
        return l.count { it > bruit!! + 2.2 } / fen.toDouble()
    }

    private fun cos(a: FloatArray, b: FloatArray): Float { var s = 0f; for (i in a.indices) s += a[i] * b[i]; return s }
    private fun apprendre(l: Loc, e: FloatArray) { val p = max(.04f, 1f / (l.n + 1)); var q = 0f; for (i in e.indices) { l.s[i] = l.s[i] * (1 - p) + e[i] * p; q += l.s[i] * l.s[i] }; q = sqrt(q); l.c = FloatArray(e.size) { l.s[it] / q }; l.n++ }

    /** Une voix suivie est-elle une voix enregistrée ? Décidé sur la moyenne de plusieurs fenêtres, avec un net écart sur la deuxième. */
    private fun identifier(k: Int) {
        val l = locs[k]; if (l.n < 4 || l.profil == "!") return
        if (l.profil != null) { if (l.n == 20 && (profils.firstOrNull { it.id == l.profil }?.let { proche(l.c, it) } ?: 0f) < .48f) { l.profil = null; connue(k, null) }; return }
        val q = profils.map { proche(l.c, it) to it.id }.sortedByDescending { it.first }; if (q.isEmpty()) return
        if (q[0].first >= (if (l.n < 8) .6f else .55f) && q[0].first - (q.getOrNull(1)?.first ?: 0f) >= .07f) { l.profil = q[0].second; connue(k, l.profil) }
    }
    private fun proche(c: FloatArray, p: Profil) = p.es.maxOf { cos(c, it) }
    @Synchronized fun enregistrees(l: List<Profil>) { profils = l; for (k in locs.indices) { val x = locs[k]; if (x.profil != null && x.profil != "!" && l.none { it.id == x.profil }) x.profil = null; identifier(k) } }
    /** La personne a corrigé le nom : on ne propose plus rien pour cette voix. */
    @Synchronized fun detacher(v: Int) { locs.getOrNull(v)?.profil = "!" }
    /** Empreinte d'une voix entendue, si elle a assez parlé. */
    @Synchronized fun empreinteDe(v: Int): FloatArray? = locs.getOrNull(v)?.takeIf { it.n >= 20 }?.c

    private fun classer(e: FloatArray, t: Double): Int? {
        val k = locs.indices.maxByOrNull { cos(e, locs[it].c) } ?: -1; val s = if (k < 0) -1f else cos(e, locs[k].c)
        val libre = profils.filter { p -> locs.none { it.profil == p.id } }.maxOfOrNull { proche(e, it) } ?: 0f
        val autre = libre >= .5f && libre > s + .05f && locs.size < max // ressemble plus à une voix enregistrée pas encore entendue
        if (s >= meme && !autre) { apprendre(locs[k], e); identifier(k); doute.clear(); return k }
        if ((s < neuf || autre) && locs.size < max) {
            val d = doute.firstOrNull { t - it.second >= .75 && t - it.second < 2.5 && cos(it.first, e) > meme }
            if (d != null || locs.isEmpty()) {
                val l = Loc(e.copyOf(), e, 1); if (d != null) apprendre(l, d.first); locs += l; val v = locs.size - 1
                if (d != null) for (p in points) if (p.t >= d.second && p.v == null) p.v = v
                doute.clear(); return v
            }
            doute += e to t; return null
        }
        return if (k >= 0 && s > (meme + neuf) / 2) k else null
    }

    private fun qui(a: Double, b: Double): Int? {
        val c = HashMap<Int, Double>()
        for (i in points.indices.reversed()) { val p = points[i]; if (p.t < a - .8) break; val v = p.v ?: continue; if (p.t < b + .8) c.merge(v, 1 / (1 + 3 * max(0.0, max(a - p.t, p.t - b))), Double::plus) }
        return c.maxByOrNull { it.value }?.key
    }

    @Synchronized fun attribuer(mots: List<Mot>): List<Int?> {
        val v = mots.map { qui(it.t, it.f + .25) }.toMutableList()
        for (i in 1 until v.size) v[i] = v[i] ?: v[i - 1]; for (i in v.size - 2 downTo 0) v[i] = v[i] ?: v[i + 1]
        // Interruption : quelques mots d'une autre voix, encadrés par la même personne et confirmés par au moins deux mesures. Le lissage ne doit pas les effacer.
        val garde = HashSet<Int>(); var d = 1
        while (d < v.size - 1) {
            var f = d; while (f + 1 < v.size && v[f + 1] == v[d]) f++
            if (v[d] != null && v[d] != v[d - 1] && f < v.size - 1 && v[f + 1] == v[d - 1] && f - d < 12 && points.count { it.v == v[d] && it.t > mots[d].t - .4 && it.t < mots[f].f + .4 } >= 2) for (k in d..f) garde += k
            d = f + 1
        }
        var a = 0
        for (i in mots.indices) if (mots[i].m.last() in ".!?…" || i == mots.size - 1 || mots[i + 1].t - mots[i].f > .9) {
            val g = (a..i).filter { it !in garde }; val c = g.mapNotNull { v[it] }.groupingBy { it }.eachCount().maxByOrNull { it.value }
            if (c != null && c.value >= .7 * g.size) for (j in g) v[j] = c.key else for (j in a + 1 until i) if (j !in garde && v[j - 1] == v[j + 1]) v[j] = v[j - 1]
            a = i + 1
        }
        return v
    }
}
