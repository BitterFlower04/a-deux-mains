package fr.adeuxmains

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.*
import android.provider.Settings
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
    /** APPAREIL : service vocal du système. GOOGLE : celui de l'appli « Reconnaissance et synthèse vocales ». LIGNE : service par défaut. MICRO : service par défaut, qui ouvre lui-même le micro. */
    enum class Moteur { APPAREIL, GOOGLE, LIGNE, MICRO }

    private val main = Handler(Looper.getMainLooper())
    @Volatile var actif = false; private set
    /** Vrai pendant que le téléphone lit une réponse (fil principal). */
    @Volatile var pause = false; set(v) { val a = field; field = v; if (a != v && actif && moteur == Moteur.MICRO) { if (v) { if (texte.isNotBlank()) publier(texte, true, null); fermerSession() } else ouvrirSession(total) } }
    var moteur = Moteur.APPAREIL; private set
    var voulu = Moteur.APPAREIL; private set
    private val restants = ArrayDeque<Moteur>()
    private var depuisMoteur = 0L; private var paroleMoteur = 0.0; private var entenduMoteur = false
    @Volatile private var muet = false // un autre service tient le micro : on ne capte que du silence

    /* ---------- journal technique : jamais de paroles dedans ---------- */
    private val journal = ArrayDeque<String>(); private val t0 = SystemClock.elapsedRealtime()
    internal fun note(m: String) { Log.i("ecoute", m); synchronized(journal) { journal.addLast("%.1f s  %s".format(java.util.Locale.ROOT, (SystemClock.elapsedRealtime() - t0) / 1000.0, m)); if (journal.size > 70) journal.removeFirst() } }
    private fun version(p: String) = runCatching { ctx.packageManager.getPackageInfo(p, 0).versionName }.getOrNull() ?: "absent"
    private fun services() = runCatching { ctx.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0).map { ComponentName(it.serviceInfo.packageName, it.serviceInfo.name) } }.getOrDefault(emptyList())
    private val google by lazy { services().firstOrNull { it.packageName == "com.google.android.tts" } }
    fun diagnostic(): String = buildString {
        appendLine("À deux mains ${version(ctx.packageName)} · ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} (${Build.VERSION.SDK_INT})")
        appendLine("Services : " + services().joinToString { it.flattenToShortString() + " " + version(it.packageName) }.ifEmpty { "aucun" })
        appendLine("Par défaut : " + (runCatching { Settings.Secure.getString(ctx.contentResolver, "voice_recognition_service") }.getOrNull() ?: "inconnu"))
        appendLine("Sur l'appareil : " + SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx) + " · demandé $voulu · utilisé $moteur")
        synchronized(journal) { journal.forEach { appendLine(it) } }
    }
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
        arreter(false); pause = false; actif = true; vus.clear(); texte = ""; apresFinal = total; voulu = m; note("demande $m")
        restants.clear(); restants += when (m) { Moteur.MICRO -> listOf(Moteur.MICRO); Moteur.LIGNE -> listOf(Moteur.LIGNE, Moteur.APPAREIL, Moteur.GOOGLE, Moteur.MICRO); else -> listOf(Moteur.APPAREIL, Moteur.GOOGLE, Moteur.LIGNE, Moteur.MICRO) }
        if (!ouvrirMicro() && m != Moteur.MICRO) { actif = false; erreur("Le micro est déjà utilisé par une autre appli."); return }
        etat("demarre"); main.postDelayed(::surveiller, 1000); moteurSuivant(total)
    }

    private fun existe(m: Moteur) = when (m) { Moteur.APPAREIL -> SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx); Moteur.GOOGLE -> google != null; else -> SpeechRecognizer.isRecognitionAvailable(ctx) }
    private fun creer(m: Moteur) = when (m) { Moteur.APPAREIL -> SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx); Moteur.GOOGLE -> SpeechRecognizer.createSpeechRecognizer(ctx, google); else -> SpeechRecognizer.createSpeechRecognizer(ctx) }

    /** Passe au premier moteur restant présent sur ce téléphone. */
    private fun moteurSuivant(depuis: Long) {
        fermerSession(); var m = restants.removeFirstOrNull(); while (m != null && !existe(m)) { note("$m absent"); m = restants.removeFirstOrNull() }
        if (m == null) { note("plus aucun moteur"); arreter(false); erreur("Aucun moteur vocal ne répond. Mettez à jour « Reconnaissance et synthèse vocales de Google » dans le Play Store, puis envoyez le diagnostic (onglet Plus)."); return }
        utiliser(m); note("essai $m"); etat("moteur"); if (m == Moteur.APPAREIL || m == Moteur.GOOGLE) verifierLangue(m, depuis) else ouvrirSession(depuis)
    }
    private fun utiliser(m: Moteur) { moteur = m; echecs = 0; depuisMoteur = SystemClock.elapsedRealtime(); paroleMoteur = voix?.parole ?: 0.0; entenduMoteur = false }

    fun arreter(prevenir: Boolean = true) {
        apprend = false; val etait = actif; actif = false; main.removeCallbacksAndMessages(null)
        if (etait && texte.isNotBlank()) publier(texte, true, null)
        fermerSession(); fermerMicro()
        if (etait && prevenir) etat("arrete")
    }

    fun oublier() { voix?.oublier(); dernieres.clear(); retenir.clear() }

    /* ---------- voix enregistrées ---------- */
    private var profils = listOf<Profil>(); private val retenir = java.util.concurrent.CopyOnWriteArraySet<Int>()
    var apprend = false; private set
    fun profils(l: List<Profil>) { profils = l; voix?.enregistrees(l) }
    fun detacher(v: Int) { voix?.detacher(v) }
    fun retenir(v: Int) { retenir += v; surVoix() }
    private fun surVoix() { for (v in retenir) voix?.empreinteDe(v)?.let { retenir -= v; envoyerEmpreinte(v, it, 1.0) } }
    private fun envoyerEmpreinte(v: Int, e: FloatArray, net: Double) = dire(JSONObject().put("type", "empreinte").put("v", v).put("e", JSONArray(entiers(e).toList())).put("net", net))
    /** Écoute une personne parler seule une quinzaine de secondes. Le son n'est pas gardé. */
    fun apprendre() {
        arreter(false); pause = false; apprend = true; note("enregistrement d'une voix")
        if (!ouvrirMicro()) { apprend = false; dire(JSONObject().put("type", "apprendErreur").put("m", "Le micro est déjà utilisé par une autre appli.")) }
    }
    fun finApprendre() { if (apprend) { apprend = false; if (!actif) fermerMicro() } }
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
            var tour = 0; muet = false
            while (micro === r) {
                val b = ShortArray(800); val n = r.read(b, 0, b.size); if (n <= 0) { if (micro !== r) break; Thread.sleep(20); continue }
                if (n > 0 && ++tour % 10 == 0) { val z = runCatching { r.activeRecordingConfiguration?.isClientSilenced }.getOrNull() == true; if (z != muet) { muet = z; note(if (z) "micro de l'appli coupé par un autre service" else "micro de l'appli rétabli"); main.post { if (actif) etat("couleurs") } } }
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
                if (apprend) {
                    val v = Voix { t, a, n -> e.calculer(t, a, n) }; val r = ArrayList<FloatArray>(); v.collecte = r; val t = Trames(); var dit = 0
                    while (suivi == moi && apprend) {
                        val x = fileVoix.poll(500, java.util.concurrent.TimeUnit.MILLISECONDS) ?: continue; if (x.isEmpty()) continue
                        t.ajouter(x, x.size); while (r.size < 30 && v.avancer(t)); if (r.size != dit) { dit = r.size; dire(JSONObject().put("type", "apprend").put("p", dit / 30.0)) }
                        if (r.size >= 30) { val (m, net) = resumer(r); main.post { if (apprend) { finApprendre(); note("voix enregistrée, netteté %.2f".format(java.util.Locale.ROOT, net)); envoyerEmpreinte(-1, m, net) } }; break }
                    }
                    return@thread
                }
                val anciennes = voix; val v = Voix { t, a, n -> e.calculer(t, a, n) }; anciennes?.let { v.reprendre(it) }
                v.connue = { k, p -> note(if (p == null) "voix ${k + 1} : reconnaissance retirée" else "voix ${k + 1} reconnue"); dire(JSONObject().put("type", "connue").put("v", k).put("p", p ?: JSONObject.NULL)) }; v.enregistrees(profils)
                val t = Trames(); decalage = depart / 16000.0; voix = v
                while (suivi == moi && micro != null) {
                    val x = fileVoix.poll(500, java.util.concurrent.TimeUnit.MILLISECONDS) ?: continue; if (x.isEmpty()) continue
                    t.ajouter(x, x.size); if (fileVoix.size > 200) continue // en retard : on rattrape sans tout classer
                    var bouge = false; while (v.avancer(t)) bouge = true
                    if (bouge) { if (retenir.isNotEmpty()) surVoix(); main.post(::revoir) }
                }
            } catch (e: Throwable) { note("couleurs impossibles (${e.javaClass.simpleName})"); main.post { if (apprend) { finApprendre(); dire(JSONObject().put("type", "apprendErreur").put("m", "Ce téléphone n’arrive pas à analyser les voix.")) } else etat("sansvoix") } }
        }
    }
    @Volatile private var decalage = 0.0

    /* ---------- moteur vocal ---------- */
    private fun intention(simple: Boolean = false) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM); putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR")
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true); putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
        if (simple) return@apply // certains services refusent les options récentes
        putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
        putExtra(RecognizerIntent.EXTRA_MASK_OFFENSIVE_WORDS, false)
        if (lexique.isNotEmpty()) putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(lexique))
        if (Build.VERSION.SDK_INT >= 34) putExtra(RecognizerIntent.EXTRA_REQUEST_WORD_TIMING, true)
    }

    private fun verifierLangue(m: Moteur, depuis: Long) {
        val r = creer(m); var repondu = false; var garde = false
        fun suite(ok: Boolean, pourquoi: String) { if (repondu) return; repondu = true; note("$m français : $pourquoi"); if (!garde) r.destroy(); if (!actif || moteur != m) return; if (ok) ouvrirSession(depuis) else moteurSuivant(depuis) }
        main.postDelayed({ suite(true, "pas de réponse, on essaie") }, 3000)
        try {
            r.checkRecognitionSupport(intention(true), ctx.mainExecutor, object : RecognitionSupportCallback {
                override fun onSupportResult(s: RecognitionSupport) {
                    if (repondu) return; fun a(l: List<String>) = l.any { it.startsWith("fr", true) }
                    if (a(s.installedOnDeviceLanguages)) return suite(true, "installé")
                    if (a(s.supportedOnDeviceLanguages) || a(s.pendingOnDeviceLanguages)) { garde = telecharger(r, m); return suite(false, "à télécharger") }
                    if (a(s.onlineLanguages)) return suite(true, "en ligne")
                    suite(false, "non proposé (${s.supportedOnDeviceLanguages.size} langues)")
                }
                override fun onError(e: Int) = suite(true, "vérification impossible ($e), on essaie")
            })
        } catch (e: Exception) { suite(true, "vérification refusée (${e.javaClass.simpleName}), on essaie") }
    }

    /** Le service doit rester ouvert pendant le téléchargement, sinon Android l'abandonne. */
    private var enRoute: SpeechRecognizer? = null
    private fun telecharger(r: SpeechRecognizer, m: Moteur): Boolean {
        if (enRoute != null) return false
        enRoute = r; etat("telecharge"); fun fin() { if (enRoute === r) enRoute = null; r.destroy() }
        try {
            if (Build.VERSION.SDK_INT < 34) { r.triggerModelDownload(intention(true)); Handler(Looper.getMainLooper()).postDelayed(::fin, 120000) }
            else r.triggerModelDownload(intention(true), ctx.mainExecutor, object : ModelDownloadListener {
                private var dernier = -1
                override fun onProgress(p: Int) { if (p / 10 != dernier) { dernier = p / 10; note("téléchargement $p %"); dire(JSONObject().put("type", "etat").put("e", "progres").put("p", p)) } }
                override fun onScheduled() { note("téléchargement programmé par Android"); etat("programme"); fin() }
                override fun onError(e: Int) { note("téléchargement refusé ($e)"); etat("echec"); fin() }
                override fun onSuccess() { note("français téléchargé"); fin(); etat("telechargefini"); if (actif && (voulu == Moteur.APPAREIL || voulu == Moteur.GOOGLE)) demarrer(voulu) }
            })
        } catch (e: Exception) { note("téléchargement impossible (${e.javaClass.simpleName})"); etat("echec"); enRoute = null; return false }
        return true
    }

    private fun ouvrirSession(depuis: Long) {
        if (!actif || pause && moteur == Moteur.MICRO) return
        fermerSession(); val s: Session; val simple = echecs >= 2; val i = intention(simple); if (echecs > 0) note("$moteur nouvel essai" + if (simple) " sans options" else "")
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
        val r = creer(moteur)
        s.rec = r; val o = Oreille(s); oreille = o; r.setRecognitionListener(o); try { r.startListening(i) } catch (e: Exception) { note("démarrage refusé (${e.javaClass.simpleName})"); main.postDelayed({ if (session === s) suivante(s, true) }, 500) }
    }

    private fun fermerSession() { val s = session ?: return; session = null; s.close = true; s.file.offer(ShortArray(0)); s.rec?.let { runCatching { it.cancel() }; runCatching { it.destroy() } }; runCatching { s.lecture?.close() } }

    /** Enchaîne sur une nouvelle session, sans trou. */
    private fun suivante(s: Session, echec: Boolean, silence: Boolean = false) {
        if (session !== s || !actif) return
        if (texte.isNotBlank()) { publier(texte, true, null); apresFinal = total }
        val court = SystemClock.elapsedRealtime() - s.ne < 1500; echecs = if (echec && !s.entendu && (court || !entenduMoteur && !silence)) echecs + 1 else if (silence) echecs else 0
        if (echecs >= 4) return moteurSuivant(maxOf(apresFinal, total - 16000 * 8))
        val d = maxOf(apresFinal, total - 16000 * 8); fermerSession(); main.postDelayed({ ouvrirSession(d) }, if (echecs == 0) 30L else 250L * echecs)
    }

    /** Si on entend parler mais que rien n'est transcrit, ce moteur ignore notre son : on passe au suivant. */
    private fun surveiller() {
        if (!actif) return; main.postDelayed(::surveiller, 1000)
        val v = voix ?: return; if (session == null || entenduMoteur || v.parole - paroleMoteur < 7 || SystemClock.elapsedRealtime() - depuisMoteur < 12000) return
        if (moteur != Moteur.MICRO) { note("$moteur : rien d'écrit après 7 s de parole"); moteurSuivant(total - 16000 * 8) }
        else if (micro != null) { note("MICRO : rien d'écrit, on lui laisse le micro seul"); fermerMicro(); utiliser(Moteur.MICRO); etat("couleurs"); ouvrirSession(total) }
    }
    private fun fermerMicro() { val m = micro; micro = null; m?.let { runCatching { it.stop() }; it.release() }; fileVoix.offer(ShortArray(0)) }
    private fun entendu(s: Session) { s.entendu = true; if (!entenduMoteur) { entenduMoteur = true; note("$moteur écrit"); etat("ecrit") } }

    private inner class Oreille(val s: Session) : RecognitionListener {
        private fun ok() = session === s && actif
        private fun premier(b: Bundle?): String { // certains moteurs répètent tout le début de la session
            val t = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().trim()
            return if (s.acquis.length > 12 && t.startsWith(s.acquis, true)) t.substring(s.acquis.length).trim() else t
        }
        override fun onPartialResults(b: Bundle?) { if (!ok()) return; val t = (premier(b) + " " + b?.getStringArrayList("android.speech.extra.UNSTABLE_TEXT")?.firstOrNull().orEmpty()).trim(); if (t.isEmpty()) return; entendu(s); texte = t; publier(t, false, null) }
        override fun onSegmentResults(b: Bundle) { if (!ok()) return; val t = premier(b).ifEmpty { texte }; if (t.isNotEmpty()) { entendu(s); publier(t, true, b); s.acquis = (s.acquis + " " + t).trim() }; apresFinal = total }
        override fun onResults(b: Bundle?) { if (!ok()) return; val t = premier(b).ifEmpty { texte }; if (t.isNotEmpty()) { entendu(s); publier(t, true, b); apresFinal = total }; suivante(s, false) }
        override fun onEndOfSegmentedSession() { if (ok()) suivante(s, false) }
        override fun onError(e: Int) {
            if (!ok()) return; note("$moteur erreur $e")
            when (e) {
                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE, SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> { val m = moteur; if (e == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE && m != Moteur.MICRO && enRoute == null) { val r = creer(m); if (!telecharger(r, m)) r.destroy() }; moteurSuivant(maxOf(apresFinal, total - 16000 * 8)) }
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> { etat("reseau"); suivante(s, true) }
                else -> suivante(s, true, e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || e == SpeechRecognizer.ERROR_NO_MATCH)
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

    private fun attribuer(m: List<Mot>): List<Int?> { val v = voix ?: return m.map { null }; if (micro == null || muet) return m.map { null }; val d = decalage; return v.attribuer(m.map { Mot(it.m, it.t - d, it.f - d) }) }
    private fun envoyer(i: Int, m: List<Mot>, v: List<Int?>, fini: Boolean) { val a = JSONArray(); m.forEachIndexed { k, x -> a.put(JSONArray().put(x.m).put(v[k] ?: JSONObject.NULL).put(x.t).put(x.f)) }; dire(JSONObject().put("type", "phrase").put("id", i).put("mots", a).put("fini", fini)) }
    private fun revoir() { // une voix reconnue après coup recolore les phrases récentes
        if (!actif) return; if (texte.isNotBlank() && enCours.isNotEmpty()) envoyer(id, enCours, attribuer(enCours), false)
        for (p in dernieres) { val v = attribuer(p.mots); if (v.toString() != p.cle) { p.cle = v.toString(); envoyer(p.id, p.mots, v, true) } }
    }
    private fun etat(e: String) = dire(JSONObject().put("type", "etat").put("e", e).put("moteur", moteur.name).put("couleurs", micro != null && !muet))
    private fun erreur(m: String) = dire(JSONObject().put("type", "erreur").put("m", m))
}
