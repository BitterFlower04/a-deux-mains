package fr.adeuxmains
import android.Manifest
import android.content.*
import android.os.*
import android.speech.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.*
import org.robolectric.annotation.Config
import org.robolectric.shadows.*
import java.time.Duration

@RunWith(RobolectricTestRunner::class) @Config(sdk = [34])
class AppliTest {
    private fun b(t: String) = Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(t)) }
    private fun passer(ms: Long) = ShadowLooper.idleMainLooper(ms, java.util.concurrent.TimeUnit.MILLISECONDS)

    @Test fun ouverture() { val a = Robolectric.buildActivity(MainActivity::class.java).setup().get(); assertTrue(Shadows.shadowOf(a.web).lastLoadedUrl.endsWith("site/index.html")) }

    @Test fun enchainement() {
        val app = RuntimeEnvironment.getApplication(); Shadows.shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        val recus = ArrayList<JSONObject>(); val e = Ecouteur(app) { recus += it }
        e.demarrer(Ecouteur.Moteur.APPAREIL); passer(3500); assertTrue(e.actif)
        val s = { Shadows.shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer()) }
        val i = s().lastRecognizerIntent; assertNotNull(i.getParcelableExtra<ParcelFileDescriptor>(RecognizerIntent.EXTRA_AUDIO_SOURCE)); assertEquals(RecognizerIntent.EXTRA_AUDIO_SOURCE, i.getStringExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION))
        e.recevoir(ShortArray(16000)); e.oreille!!.onPartialResults(b("bonjour à")); passer(50); e.oreille!!.onSegmentResults(b("Bonjour à tous.")); passer(50)
        e.oreille!!.onPartialResults(b("Bonjour à tous. On mange")); passer(50)
        val avant = ShadowSpeechRecognizer.getLatestSpeechRecognizer(); e.oreille!!.onError(SpeechRecognizer.ERROR_SERVER_DISCONNECTED); passer(1000)
        assertNotSame(avant, ShadowSpeechRecognizer.getLatestSpeechRecognizer()); assertTrue(e.actif)
        e.oreille!!.onSegmentResults(b("dans dix minutes")); passer(50)
        val f = recus.filter { it.optString("type") == "phrase" && it.getBoolean("fini") }.map { p -> val m = p.getJSONArray("mots"); (0 until m.length()).joinToString(" ") { m.getJSONArray(it).getString(0) } }
        println("phrases $f"); assertEquals(listOf("Bonjour à tous.", "On mange", "dans dix minutes"), f)
        e.arreter(); assertFalse(e.actif)
    }

    @Test fun repli() {
        val app = RuntimeEnvironment.getApplication(); Shadows.shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO); ShadowSpeechRecognizer.setIsOnDeviceRecognitionAvailable(true)
        Shadows.shadowOf(app.packageManager).addServiceIfNotPresent(ComponentName("g", "g")); Shadows.shadowOf(app.packageManager).addIntentFilterForService(ComponentName("g", "g"), IntentFilter(RecognitionService.SERVICE_INTERFACE))
        ComponentName("com.google.android.tts", "x.Service").let { c -> Shadows.shadowOf(app.packageManager).addServiceIfNotPresent(c); Shadows.shadowOf(app.packageManager).addIntentFilterForService(c, IntentFilter(RecognitionService.SERVICE_INTERFACE)) }
        val recus = ArrayList<JSONObject>(); val e = Ecouteur(app) { recus += it }; e.demarrer(Ecouteur.Moteur.APPAREIL); passer(3500)
        repeat(40) { if (e.actif) { e.oreille!!.onError(SpeechRecognizer.ERROR_CLIENT); passer(4500) } }
        println("etats " + recus.filter { it.optString("type") != "phrase" }.map { it.optString("e") + ":" + it.optString("moteur") + it.optString("m").take(30) }); println("journal " + e.diagnostic()); assertFalse(e.actif)
        val essais = recus.filter { it.optString("e") == "moteur" }.map { it.getString("moteur") }; assertEquals(listOf("APPAREIL", "GOOGLE", "LIGNE", "MICRO"), essais)
    }

    @Test fun lecture() { // en micro direct, on n'écoute pas la réponse lue par le téléphone
        val app = RuntimeEnvironment.getApplication(); Shadows.shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        Shadows.shadowOf(app.packageManager).addServiceIfNotPresent(ComponentName("g", "g")); Shadows.shadowOf(app.packageManager).addIntentFilterForService(ComponentName("g", "g"), IntentFilter(RecognitionService.SERVICE_INTERFACE))
        val recus = ArrayList<JSONObject>(); val e = Ecouteur(app) { recus += it }; e.demarrer(Ecouteur.Moteur.MICRO); passer(500)
        val o = e.oreille!!; assertNull(Shadows.shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer()).lastRecognizerIntent.getParcelableExtra<ParcelFileDescriptor>(RecognizerIntent.EXTRA_AUDIO_SOURCE))
        e.pause = true; o.onPartialResults(b("merci")); assertTrue(recus.none { it.optString("type") == "phrase" }); e.pause = false; passer(100); assertNotSame(o, e.oreille); e.oreille!!.onPartialResults(b("de rien")); assertTrue(recus.any { it.optString("type") == "phrase" }); e.arreter()
    }
}
