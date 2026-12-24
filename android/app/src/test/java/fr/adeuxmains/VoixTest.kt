package fr.adeuxmains
import org.junit.Assert.*
import org.junit.Test
import java.io.File
class VoixTest {
    /** Quatre personnes : A B A C D B C D A B. Chaque tour doit garder sa voix. */
    @Test fun quatreVoix() {
        val o = File("/home/claude/voix/w/mix.wav"); org.junit.Assume.assumeTrue(o.exists())
        val b = o.readBytes(); val x = ShortArray((b.size - 44) / 2) { ((b[45 + 2 * it].toInt() shl 8) or (b[44 + 2 * it].toInt() and 255)).toShort() }
        val e = Empreinte(File("../../public/modeles/voix.onnx").readBytes()); val v = Voix { t, a, n -> e.calculer(t, a, n) }; val t = Trames()
        for (i in x.indices step 800) { val c = x.copyOfRange(i, minOf(i + 800, x.size)); t.ajouter(c, c.size); while (v.avancer(t)); }
        val m = (1..36).map { Mot("m", it.toDouble(), it + .2) }; println("voix " + v.attribuer(m.map { it.copy(m = "m.") }).joinToString("") { it?.toString() ?: "." })
        assertEquals(4, v.attribuer(m.map { it.copy(m = "m.") }).filterNotNull().toSet().size)
    }
}

class ProfilTest {
    private fun son(f: String): ShortArray { val b = File("/home/claude/mls/w/$f").readBytes(); val z = java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN).asFloatBuffer(); return ShortArray(b.size / 4) { (z.get(it) * 32767).toInt().coerceIn(-32768, 32767).toShort() } }
    /** Une interruption d'une seconde et demie garde sa propre voix, sans déteindre sur la phrase. */
    @Test fun interruption() {
        org.junit.Assume.assumeTrue(File("/home/claude/mls/w").exists())
        val l = File("/home/claude/mls/w").list()!!.filter { it.endsWith(".f32") }.sorted(); val e = Empreinte(File("../../public/modeles/voix.onnx").readBytes()); val v = Voix { t, a, n -> e.calculer(t, a, n) }; val t = Trames()
        fun s(p: String, i: Int, a: Double, d: Double) = son(l.filter { it.startsWith(p + "_") }[i]).let { it.copyOfRange((a * 16000).toInt(), minOf(((a + d) * 16000).toInt(), it.size)) }
        val P = listOf(s("1770", 0, .5, 6.0), s("6318", 0, .5, 6.0), s("1770", 1, .5, 4.5), s("6318", 1, 1.5, 1.5), s("1770", 1, 5.0, 4.5)); var k = 0; val mots = ArrayList<Mot>(); val vrai = ArrayList<Int>()
        P.forEachIndexed { i, x -> var q = k / 16000.0 + .1; while (q < (k + x.size) / 16000.0 - .2) { mots += Mot("mot", q, q + .25); vrai += i; q += .3 }; if (i < 2) mots[mots.size - 1] = Mot("mot.", mots.last().t, mots.last().f); for (j in x.indices step 800) { val c = x.copyOfRange(j, minOf(j + 800, x.size)); t.ajouter(c, c.size); while (v.avancer(t)); }; k += x.size }
        t.ajouter(ShortArray(24000), 24000); while (v.avancer(t)); val r = v.attribuer(mots); println("interruption " + r.joinToString("") + " / " + vrai.joinToString(""))
        val a = r[5]; val b = r.indices.filter { vrai[it] == 3 }; assertTrue(b.count { r[it] != a } >= b.size - 2); val c = r.indices.filter { vrai[it] == 2 || vrai[it] == 4 }; assertTrue(c.count { r[it] == a } >= c.size - 2)
    }
    /** Enregistrée sur un livre, reconnue sur un autre ; une inconnue reste sans nom. */
    @Test fun reconnue() {
        org.junit.Assume.assumeTrue(File("/home/claude/mls/w").exists())
        val l = File("/home/claude/mls/w").list()!!.filter { it.endsWith(".f32") }.sorted(); val e = Empreinte(File("../../public/modeles/voix.onnx").readBytes()); val calc = { t: Trames, a: Long, n: Int -> e.calculer(t, a, n) }
        fun jouer(v: Voix, t: Trames, x: ShortArray) { for (i in x.indices step 800) { val c = x.copyOfRange(i, minOf(i + 800, x.size)); t.ajouter(c, c.size); while (v.avancer(t)); } }
        val P = listOf("1770", "6318", "10087").map { s -> val r = ArrayList<FloatArray>(); val v = Voix(calc).also { it.collecte = r }; val t = Trames(); val ch = l.first { it.startsWith(s + "_") }.substringBeforeLast("_"); l.filter { it.startsWith(ch + "_") }.forEach { jouer(v, t, son(it)) }; val (m, net) = resumer(r.take(30)); assertTrue(net > .7); Profil(s, listOf(unite(FloatArray(m.size) { entiers(m)[it].toFloat() }))) }
        for (s in listOf("1770", "6318", "10087", "1591", "4724")) { var vu: String? = null; val v = Voix(calc); v.connue = { _, p -> vu = p }; v.enregistrees(P); jouer(v, Trames(), son(l.last { it.startsWith(s + "_") })); println("profil $s -> $vu"); assertEquals(if (s.length > 4 || s in listOf("1770", "6318")) s else null, vu) }
    }
}
