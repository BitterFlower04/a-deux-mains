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
