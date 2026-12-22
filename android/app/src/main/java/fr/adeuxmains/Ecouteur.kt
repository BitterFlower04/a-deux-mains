package fr.adeuxmains

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.*
import android.speech.*
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.LinkedBlockingQueue
import kotlin.concurrent.thread

/**
 * Écoute continue : un seul micro, tenu par l'appli. Le son part à la fois vers le moteur vocal de Google
 * (par un tube, en session segmentée qui ne s'arrête qu'à notre demande) et vers le suivi des voix.
 */
class Ecouteur(private val ctx: Context, private val dire: (JSONObject) -> Unit) {
    enum class Moteur { APPAREIL, LIGNE, MICRO }

    private val main = Handler(Looper.getMainLooper())
    @Volatile var actif = false; private set
    @Volatile var pause = false
    var moteur = Moteur.APPAREIL; private set
    private var lexique = listOf<String>()

    // horloge commune : nombre d'échantillons captés
    @Volatile private var total = 0L
    private val anneau = ShortArray(16000 * 30)
    private var micro: AudioRecord? = null
    private var empreinte: Empreinte? = null
    private var voix: Voix? = null
    private val fileVoix = LinkedBlockingQueue<ShortArray>()

    private inner class Session(val depart: Long, val moteur: Moteur) {
        val file = LinkedBlockingQueue<ShortArray>(); var lecture: ParcelFileDescriptor? = null; @Volatile var close = false
        val ne = SystemClock.elapsedRealtime(); var entendu = false; val parole0 = voix?.parole ?: 0.0; var rec: SpeechRecognizer? = null; var acquis = ""
    }
    @Volatile private var session: Session? = null
    internal var oreille: RecognitionListener? = null // pour les tests
    private var id = 0; private var vus = ArrayList<Long>(); private var texte = ""; private var apresFinal = 0L; private var echecs = 0
    private class Phrase(val id: Int, val mots: List<Mot>, var cle: String)
    private val dernieres = ArrayDeque<Phrase>()

    fun lexique(l: List<String>) { lexique = l.take(100) }

    fun demarrer(m: Moteur) { // fil principal
        arreter(false); actif = true; pause = false; echecs = 0; moteur = m; vus.clear(); texte = ""; apresFinal = total
        if (m == Moteur.APPAREIL && !SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)) moteur = Moteur.LIGNE
        if (moteur == Moteur.LIGNE && !SpeechRecognizer.isRecognitionAvailable(ctx)) { actif = false; erreur("Aucun moteur vocal trouvé. Installez ou activez « Reconnaissance et synthèse vocales de Google » depuis le Play Store."); return }
        if (moteur != Moteur.MICRO && !ouvrirMicro()) { actif = false; erreur("Le micro est déjà utilisé par une autre appli."); return }
        etat("demarre"); if (moteur == Moteur.APPAREIL) verifierLangue() else ouvrirSession(total)
        main.postDelayed(::surveiller, 1000)
    }

    fun arreter(prevenir: Boolean = true) {
        val etait = actif; actif = false; main.removeCallbacksAndMessages(null)
        if (etait && texte.isNotBlank()) publier(texte, true, null)
        fermerSession(); micro?.let { runCatching { it.stop() }; it.release() }; micro = null; fileVoix.offer(ShortArray(0))
        if (etait && prevenir) etat("arrete")
    }

    fun oublier() { voix?.oublier(); dernieres.clear() }
    fun fermer() { arreter(false) }

    /* ---------- micro ---------- */
    @SuppressLint("MissingPermission")
    private fun ouvrirMicro(): Boolean {
        val min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val r = try { AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 32000)) } catch (e: Exception) { return false }
        if (r.state != AudioRecord.STATE_INITIALIZED) { r.release(); return false }
        runCatching { r.startRecording() }; if (r.recordingState != AudioRecord.RECORDSTATE_RECORDING) { r.release(); return false }
        micro = r
        thread(name = "micro", priority = Thread.MAX_PRIORITY) {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
            while (micro === r) {
                val b = ShortArray(800); val n = r.read(b, 0, b.size); if (n <= 0) { if (micro !== r) break; Thread.sleep(20); continue }
                if (pause) continue // le téléphone parle : on ne s'écoute pas soi-même
                recevoir(if (n == b.size) b else b.copyOf(n))
            }
        }
        suivreVoix(); return true
    }

    internal fun recevoir(b: ShortArray) {
        synchronized(anneau) {
            for (i in b.indices) anneau[((total + i) % anneau.size).toInt()] = b[i]
            total += b.size; session?.file?.offer(b)
        }
        fileVoix.offer(b)
    }

    @Volatile private var suivi = 0
    private fun suivreVoix() {
        fileVoix.clear(); val moi = ++suivi
        val depart = total
        thread(name = "voix", priority = Thread.NORM_PRIORITY) {
            try {
                val e = empreinte ?: Empreinte(ctx.assets.open("voix.onnx").use { it.readBytes() }).also { empreinte = it }
                val anciennes = voix; val v = Voix { t, a, n -> e.calculer(t, a, n) }; anciennes?.let { v.reprendre(it) }
                val t = Trames(); decalage = depart / 16000.0; voix = v
                while (suivi == moi && micro != null) {
                    val x = fileVoix.poll(500, java.util.concurrent.TimeUnit.MILLISECONDS) ?: continue; if (x.isEmpty()) continue
                    t.ajouter(x, x.size); if (fileVoix.size > 200) continue // en retard : on rattrape sans tout classer
                    var bouge = false; while (v.avancer(t)) bouge = true
                    if (bouge) main.post(::revoir)
                }
            } catch (e: Throwable) { Log.w("voix", e); main.post { etat("sansvoix") } }
        }
    }
    @Volatile private var decalage = 0.0

    /* ---------- moteur vocal ---------- */
    private fun intention() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM); putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR")
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true); putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
        putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)
        if (lexique.isNotEmpty()) putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(lexique))
        if (Build.VERSION.SDK_INT >= 34) putExtra(RecognizerIntent.EXTRA_REQUEST_WORD_TIMING, true)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
    }

    private fun verifierLangue() {
        val r = SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx); var repondu = false
        fun suite(ok: Boolean) { if (repondu) return; repondu = true; r.destroy(); if (!actif) return; if (!ok) { moteur = Moteur.LIGNE; etat("ligne") }; ouvrirSession(apresFinal) }
        main.postDelayed({ suite(true) }, 2500)
        try {
            r.checkRecognitionSupport(intention(), ctx.mainExecutor, object : RecognitionSupportCallback {
                override fun onSupportResult(s: RecognitionSupport) {
                    fun a(l: List<String>) = l.any { it.startsWith("fr", true) }
                    if (a(s.installedOnDeviceLanguages)) return suite(true)
                    if (a(s.supportedOnDeviceLanguages) || a(s.pendingOnDeviceLanguages)) { if (!repondu) { r.triggerModelDownload(intention()); etat("telecharge") } }
                    suite(false)
                }
                override fun onError(e: Int) = suite(true)
            })
        } catch (e: Exception) { suite(true) }
    }

    private fun ouvrirSession(depuis: Long) {
        if (!actif) return
        fermerSession(); val s: Session; val i = intention()
        synchronized(anneau) { // le son capté pendant le redémarrage est rejoué : rien n'est perdu
            val d = depuis.coerceIn(maxOf(0, total - anneau.size), total); s = Session(d, moteur)
            if (moteur != Moteur.MICRO && total > d) s.file.offer(ShortArray((total - d).toInt()) { k -> anneau[((d + k) % anneau.size).toInt()] })
            session = s
        }
        if (moteur == Moteur.MICRO) { i.putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS); i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 15000) }
        else {
            val (lire, ecrire) = ParcelFileDescriptor.createPipe(); s.lecture = lire
            i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, lire); i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT); i.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16000)
            i.putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
            thread(name = "tube") {
                try { ParcelFileDescriptor.AutoCloseOutputStream(ecrire).use { o -> while (!s.close) { val x = s.file.take(); if (x.isEmpty()) break; val b = ByteArray(x.size * 2); for (k in x.indices) { b[2 * k] = x[k].toByte(); b[2 * k + 1] = (x[k].toInt() shr 8).toByte() }; o.write(b) } } } catch (_: java.io.IOException) {}
            }
        }
        val r = if (moteur == Moteur.APPAREIL) SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx) else SpeechRecognizer.createSpeechRecognizer(ctx)
        s.rec = r; val o = Oreille(s); oreille = o; r.setRecognitionListener(o); try { r.startListening(i) } catch (e: Exception) { Log.w("ecoute", e); main.postDelayed({ if (session === s) suivante(s, true) }, 500) }
    }

    private fun fermerSession() { val s = session ?: return; session = null; s.close = true; s.file.offer(ShortArray(0)); s.rec?.let { runCatching { it.cancel() }; runCatching { it.destroy() } }; runCatching { s.lecture?.close() } }

    /** Enchaîne sur une nouvelle session, sans trou. */
    private fun suivante(s: Session, echec: Boolean) {
        if (session !== s || !actif) return
        if (texte.isNotBlank()) { publier(texte, true, null); apresFinal = total }
        val court = SystemClock.elapsedRealtime() - s.ne < 1500; echecs = if (echec && court && !s.entendu) echecs + 1 else 0
        if (echecs >= 4 && !changerMoteur()) return
        val d = maxOf(apresFinal, total - 16000 * 8); fermerSession(); main.postDelayed({ ouvrirSession(d) }, if (echecs == 0) 30L else 250L * echecs)
    }

    private fun changerMoteur(): Boolean {
        echecs = 0
        moteur = when (moteur) { Moteur.APPAREIL -> Moteur.LIGNE; Moteur.LIGNE -> { val m = micro; micro = null; m?.let { runCatching { it.stop() }; it.release() }; fileVoix.offer(ShortArray(0)); Moteur.MICRO }; Moteur.MICRO -> { arreter(false); erreur("Le moteur vocal du téléphone ne répond pas. Vérifiez que « Reconnaissance et synthèse vocales de Google » est à jour."); return false } }
        etat(if (moteur == Moteur.LIGNE) "ligne" else "micro"); return true
    }

    /** Si on entend parler mais que rien n'est transcrit, ce moteur ignore notre son : on passe au suivant. */
    private fun surveiller() {
        if (!actif) return
        session?.let { s -> val v = voix; if (!s.entendu && s.moteur != Moteur.MICRO && v != null && v.parole - s.parole0 > 7 && SystemClock.elapsedRealtime() - s.ne > 9000 && changerMoteur()) ouvrirSession(total - 16000 * 8) }
        main.postDelayed(::surveiller, 1000)
    }

    private inner class Oreille(val s: Session) : RecognitionListener {
        private fun ok() = session === s && actif
        private fun premier(b: Bundle?): String { // certains moteurs répètent tout le début de la session
            val t = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().trim()
            return if (s.acquis.length > 12 && t.startsWith(s.acquis, true)) t.substring(s.acquis.length).trim() else t
        }
        override fun onPartialResults(b: Bundle?) { if (!ok()) return; val t = (premier(b) + " " + b?.getStringArrayList("android.speech.extra.UNSTABLE_TEXT")?.firstOrNull().orEmpty()).trim(); if (t.isEmpty()) return; s.entendu = true; texte = t; publier(t, false, null) }
        override fun onSegmentResults(b: Bundle) { if (!ok()) return; val t = premier(b).ifEmpty { texte }; if (t.isNotEmpty()) { s.entendu = true; publier(t, true, b); s.acquis = (s.acquis + " " + t).trim() }; apresFinal = total }
        override fun onResults(b: Bundle?) { if (!ok()) return; val t = premier(b).ifEmpty { texte }; if (t.isNotEmpty()) { s.entendu = true; publier(t, true, b); apresFinal = total }; suivante(s, false) }
        override fun onEndOfSegmentedSession() { if (ok()) suivante(s, false) }
        override fun onError(e: Int) {
            if (!ok()) return; Log.w("ecoute", "erreur $e, moteur $moteur")
            when (e) {
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> { if (++echecs > 2) { if (changerMoteur()) suivante(s, false) } else suivante(s, true) }
                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE, SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> { if (moteur == Moteur.APPAREIL && e == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) runCatching { s.rec?.triggerModelDownload(intention()) }; if (changerMoteur()) suivante(s, false) }
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> { etat("reseau"); suivante(s, true) }
                else -> suivante(s, true)
            }
        }
        override fun onReadyForSpeech(p: Bundle?) { if (ok()) etat("pret") }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(v: Float) {}
        override fun onBufferReceived(b: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(t: Int, p: Bundle?) {}
    }

    /* ---------- phrases ---------- */
    private fun publier(t: String, fini: Boolean, b: Bundle?) {
        val m = t.split(Regex("\\s+")).filter { it.isNotEmpty() }; if (m.isEmpty()) return
        while (vus.size > m.size) vus.removeAt(vus.size - 1); while (vus.size < m.size) vus += total
        val mots = dates(m, b) ?: m.mapIndexed { i, x -> val s = vus[i] / 16000.0 - .55; Mot(x, s, s + .2) } // heure d'apparition, moins le délai du moteur
        val v = attribuer(mots); envoyer(id, mots, v, fini)
        if (fini) { dernieres.addLast(Phrase(id, mots, v.toString())); if (dernieres.size > 4) dernieres.removeFirst(); id++; vus.clear(); texte = "" } else enCours = mots
    }
    private var enCours = listOf<Mot>()

    /** Heures données par le moteur (Android 14+), si elles sont crédibles. */
    private fun dates(m: List<String>, b: Bundle?): List<Mot>? {
        if (Build.VERSION.SDK_INT < 34 || b == null) return null
        val s = session ?: return null; val p = runCatching { b.getParcelableArrayList(SpeechRecognizer.RECOGNITION_PARTS, RecognitionPart::class.java) }.getOrNull() ?: return null
        if (p.size != m.size) return null
        val h = p.map { s.depart / 16000.0 + it.timestampMillis / 1000.0 }; val fin = total / 16000.0
        if (h.zipWithNext().any { it.first > it.second } || h.last() > fin || h.last() < fin - 12 || h.first() == h.last() && h.size > 2) return null
        return m.mapIndexed { i, x -> Mot(x, h[i], h[i] + .2) }
    }

    private fun attribuer(m: List<Mot>): List<Int?> { val v = voix ?: return m.map { null }; if (moteur == Moteur.MICRO) return m.map { null }; val d = decalage; return v.attribuer(m.map { Mot(it.m, it.t - d, it.f - d) }) }
    private fun envoyer(i: Int, m: List<Mot>, v: List<Int?>, fini: Boolean) { val a = JSONArray(); m.forEachIndexed { k, x -> a.put(JSONArray().put(x.m).put(v[k] ?: JSONObject.NULL)) }; dire(JSONObject().put("type", "phrase").put("id", i).put("mots", a).put("fini", fini)) }
    private fun revoir() { // une voix reconnue après coup recolore les phrases récentes
        if (!actif) return; if (texte.isNotBlank() && enCours.isNotEmpty()) envoyer(id, enCours, attribuer(enCours), false)
        for (p in dernieres) { val v = attribuer(p.mots); if (v.toString() != p.cle) { p.cle = v.toString(); envoyer(p.id, p.mots, v, true) } }
    }
    private fun etat(e: String) = dire(JSONObject().put("type", "etat").put("e", e).put("moteur", moteur.name))
    private fun erreur(m: String) = dire(JSONObject().put("type", "erreur").put("m", m))
}
