package fr.adeuxmains

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.View
import android.view.WindowManager
import android.webkit.*
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

private const val SITE = "https://appassets.androidplatform.net/site/index.html"

internal fun lireProfils(j: String): List<Profil> = runCatching { val a = JSONArray(j); List(a.length()) { i -> val o = a.getJSONObject(i); val es = o.getJSONArray("es"); Profil(o.getString("id"), List(es.length()) { k -> val e = es.getJSONArray(k); unite(FloatArray(e.length()) { e.getInt(it).toFloat() }) }) }.filter { it.es.isNotEmpty() } }.getOrDefault(emptyList())

class MainActivity : ComponentActivity() {
    internal lateinit var web: WebView
    internal lateinit var ecouteur: Ecouteur
    private var tts: TextToSpeech? = null; private var ttsPret = false
    private var apres: ((Boolean) -> Unit)? = null
    private var fichiers: ValueCallback<Array<Uri>>? = null
    private var relance: Ecouteur.Moteur? = null

    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> apres?.invoke(ok); apres = null }
    private val choix = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r -> fichiers?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data)); fichiers = null }

    private fun avec(p: String, f: (Boolean) -> Unit) { if (checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) f(true) else { apres = f; permission.launch(p) } }
    internal fun dire(o: JSONObject) = runOnUiThread { web.evaluateJavascript("window.natifMessage&&natifMessage($o)", null) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(etat: Bundle?) {
        super.onCreate(etat)
        ecouteur = Ecouteur(applicationContext, ::dire)
        val haut = View(this).apply { setBackgroundColor(Color.parseColor("#0F1B3D")) }; val bas = View(this).apply { setBackgroundColor(Color.WHITE) }
        web = WebView(this).apply { setBackgroundColor(Color.parseColor("#0F1B3D")) }
        val boite = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; addView(haut, -1, 0); addView(web, LinearLayout.LayoutParams(-1, 0, 1f)); addView(bas, -1, 0) }
        ViewCompat.setOnApplyWindowInsetsListener(boite) { _, i ->
            val b = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()); val c = i.getInsets(WindowInsetsCompat.Type.ime())
            haut.layoutParams = haut.layoutParams.apply { height = b.top }; bas.layoutParams = bas.layoutParams.apply { height = maxOf(b.bottom, c.bottom) }; boite.setPadding(b.left, 0, b.right, 0); WindowInsetsCompat.CONSUMED
        }
        setContentView(boite)

        val actifs = WebViewAssetLoader.Builder().addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        web.settings.apply { javaScriptEnabled = true; domStorageEnabled = true; mediaPlaybackRequiresUserGesture = false; allowFileAccess = false; allowContentAccess = false }
        web.addJavascriptInterface(Pont(), "Natif")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest) = actifs.shouldInterceptRequest(r.url)
            override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean { // les liens extérieurs s'ouvrent dans le navigateur
                if (r.url.host == "appassets.androidplatform.net") return false; runCatching { startActivity(Intent(Intent.ACTION_VIEW, r.url)) }; return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(q: PermissionRequest) { runOnUiThread { if (q.origin.host == "appassets.androidplatform.net" && PermissionRequest.RESOURCE_VIDEO_CAPTURE in q.resources) avec(Manifest.permission.CAMERA) { if (it) q.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else q.deny() } else q.deny() } }
            override fun onShowFileChooser(v: WebView, c: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean { fichiers?.onReceiveValue(null); fichiers = c; return try { choix.launch(p.createIntent()); true } catch (e: Exception) { fichiers = null; false } }
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) { override fun handleOnBackPressed() { web.evaluateJavascript("window.natifRetour?natifRetour():false") { if (it != "true") moveTaskToBack(true) } } })
        tts = TextToSpeech(this) { s -> if (s == TextToSpeech.SUCCESS) { tts?.language = Locale.FRANCE; ttsPret = true } }
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(u: String?) {}
            override fun onDone(u: String?) = fin(u); @Deprecated("") override fun onError(u: String?) = fin(u); override fun onStop(u: String?, i: Boolean) = fin(u)
            private fun fin(u: String?) { runOnUiThread { ecouteur.pause = false }; dire(JSONObject().put("type", "parole").put("id", u)) }
        })
        web.loadUrl(SITE)
    }

    /** Appelé par la page (qui est embarquée dans l'appli). */
    inner class Pont {
        @JavascriptInterface fun demarrer(moteur: String, mots: String) = runOnUiThread {
            avec(Manifest.permission.RECORD_AUDIO) { ok ->
                if (!ok) { dire(JSONObject().put("type", "erreur").put("m", "Le micro est bloqué. Autorisez-le dans Réglages, Applis, À deux mains.")); return@avec }
                lexique(mots); window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); ecouteur.demarrer(runCatching { Ecouteur.Moteur.valueOf(moteur) }.getOrDefault(Ecouteur.Moteur.APPAREIL))
            }
        }
        @JavascriptInterface fun arreter() = runOnUiThread { relance = null; window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); ecouteur.arreter() }
        @JavascriptInterface fun oublier() = runOnUiThread { ecouteur.oublier() }
        @JavascriptInterface fun lexique(mots: String) { val a = runCatching { JSONArray(mots) }.getOrNull() ?: return; val l = List(a.length()) { a.getString(it) }; runOnUiThread { ecouteur.lexique(l) } }
        @JavascriptInterface fun dire(t: String, id: String) = runOnUiThread { ecouteur.pause = true; if (!ttsPret || tts?.speak(t.take(3900), TextToSpeech.QUEUE_FLUSH, null, id) != TextToSpeech.SUCCESS) { ecouteur.pause = false; this@MainActivity.dire(JSONObject().put("type", "parole").put("id", id)) } }
        @JavascriptInterface fun profils(j: String) { val l = lireProfils(j); runOnUiThread { ecouteur.profils(l) } }
        @JavascriptInterface fun retenir(v: Int) = runOnUiThread { ecouteur.retenir(v) }
        @JavascriptInterface fun detacher(v: Int) = runOnUiThread { ecouteur.detacher(v) }
        @JavascriptInterface fun apprendre() = runOnUiThread {
            avec(Manifest.permission.RECORD_AUDIO) { ok -> if (ok) { window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); ecouteur.apprendre() } else dire(JSONObject().put("type", "apprendErreur").put("m", "Le micro est bloqué. Autorisez-le dans Réglages, Applis, À deux mains.")) }
        }
        @JavascriptInterface fun diagnostic(): String = ecouteur.diagnostic()
        @JavascriptInterface fun copier(t: String) = runOnUiThread { getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(android.content.ClipData.newPlainText("diagnostic", t)) }
        @JavascriptInterface fun taire() = runOnUiThread { tts?.stop(); ecouteur.pause = false }
        @JavascriptInterface fun partager(t: String) = runOnUiThread { startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, t), null)) }
        @JavascriptInterface fun partagerFichier(nom: String, t: String) {
            val f = File(cacheDir, "partage").apply { mkdirs() }.resolve(nom.replace(Regex("[^\\w.-]"), "_")); f.writeText(t); val u = FileProvider.getUriForFile(this@MainActivity, "fr.adeuxmains.fichiers", f)
            runOnUiThread { startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), null)) }
        }
    }

    override fun onStop() { super.onStop(); if (ecouteur.apprend) { ecouteur.finApprendre(); dire(JSONObject().put("type", "apprendErreur").put("m", "Enregistrement interrompu. Recommencez quand vous êtes prêt.")) }; if (ecouteur.actif) { relance = ecouteur.voulu; ecouteur.arreter(false) } }
    override fun onStart() { super.onStart(); relance?.let { relance = null; ecouteur.demarrer(it) } }
    override fun onDestroy() { ecouteur.fermer(); tts?.shutdown(); web.destroy(); super.onDestroy() }
}
