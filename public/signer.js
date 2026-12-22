/* Onglet « Signer » : se filmer, donner la traduction, puis faire reconnaître le signe. Tout reste sur l'appareil. */
const MP = window.ADM_MP || 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const MODELES = window.ADM_MODELES || {
  main: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  corps: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'
};
const N = 24, MAX_EX = 15, BUT = 5;

/* ---------- interface ---------- */
document.head.append(Object.assign(document.createElement('style'), {textContent: `
nav{grid-template-columns:repeat(4,1fr)}
#modes{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;background:#D5DDEF;border-radius:16px;margin-bottom:14px}
#modes button{border-radius:12px;font-weight:700;min-height:48px}
#modes button[aria-pressed=true]{background:var(--blanc);color:var(--bleu)}
#cadre{position:relative;background:var(--nuit);border-radius:20px;overflow:hidden;aspect-ratio:4/3;max-height:50vh}
#cadre video{position:absolute;inset:0;width:100%;height:100%;max-height:none;margin:0;border-radius:0;object-fit:contain;background:none}
#cadre canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
#cadre .miroir{transform:scaleX(-1)}
#s-etat{position:absolute;left:0;right:0;bottom:0;padding:10px 14px;background:rgba(8,14,34,.82);color:var(--blanc)!important;font-weight:700;text-align:center}
#cadre.filme{outline:5px solid var(--rouge)}
#s-ouvrir{position:absolute;inset:0;margin:auto;width:auto;max-width:80%;height:58px}
#s-tourner{position:absolute;top:8px;right:8px;width:48px;height:48px;border-radius:50%;background:rgba(8,14,34,.7);color:var(--blanc);display:grid;place-items:center}
#t-choix{margin-top:12px}
#t-direct{min-height:92px;margin-top:12px;padding:12px 16px;border-radius:18px;background:var(--nuit);font-size:30px;font-weight:700;line-height:1.35;color:var(--jaune)}
#t-direct button{color:inherit;font-weight:inherit;padding:0;margin-right:.35em;text-align:left}
#t-direct .doute{text-decoration:underline dotted 3px;text-underline-offset:.18em}
#t-direct .piste{color:#A9B7DE}
#t-direct .vide{font-size:18px;font-weight:400;color:#DCE4FA}
#t-auto{display:flex;align-items:center;gap:12px;margin-top:12px;min-height:44px;font-weight:700}
#t-auto input{width:26px;height:26px;accent-color:var(--bleu);flex:none}
.choix{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.choix .puce{font-weight:700;min-height:50px;font-size:19px}
#v-signer .btn:disabled{background:#D5DDEF;color:var(--doux);cursor:default}
#s-points{display:flex;gap:8px;margin-top:10px}
#s-points i{flex:1;height:10px;border-radius:5px;background:#CBD5EA}
#s-points i.ok{background:var(--bleu)}
#s-apercu video,#a-modele video{max-height:30vh}
#a-modele:not(:empty){margin-top:14px}
`}));

const vue = document.createElement('section');
vue.className = 'vue page'; vue.id = 'v-signer'; vue.hidden = true;
vue.innerHTML = `
  <div id="modes" role="group" aria-label="Mode"><button id="m-traduire" aria-pressed="true">Traduire</button><button id="m-apprendre" aria-pressed="false">Apprendre un signe</button></div>
  <div id="cadre"><video id="s-video" class="miroir" playsinline muted></video><canvas id="s-trace" class="miroir"></canvas>
    <button id="s-tourner" aria-label="Changer de caméra" hidden><svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 0 1 14-3l2 2M20 4v4h-4M20 15a8 8 0 0 1-14 3l-2-2M4 20v-4h4"/></svg></button>
    <button class="btn" id="s-ouvrir">Ouvrir la caméra</button><p id="s-etat" role="status" hidden></p></div>

  <div id="p-traduire">
    <div id="t-direct" aria-live="polite"></div>
    <div id="t-choix" hidden><b id="t-question"></b><div class="choix" id="t-puces"></div></div>
    <div class="duo"><button class="btn clair" id="t-effacer">Effacer</button><button class="btn" id="t-dire">Dire</button></div>
    <label id="t-auto"><input type="checkbox" id="t-seul">Dire la phrase toute seule quand je baisse les mains</label>
  </div>

  <div id="p-apprendre" hidden>
    <div id="a-modele"></div>
    <p style="margin-top:12px">Posez le téléphone, épaules et mains visibles. Levez les mains, faites le signe, puis baissez-les. Recommencez ${BUT} fois.</p>
    <div id="s-points">${'<i></i>'.repeat(BUT)}</div>
    <p class="petit" id="a-compte" role="status"></p>
    <div id="s-apercu"></div>
    <button class="btn clair" id="a-retirer" hidden>Retirer le dernier essai</button>
    <label class="champ" for="a-mot">Que veut dire ce signe ?</label>
    <input id="a-mot" class="saisie" autocomplete="off" autocapitalize="off" maxlength="60" placeholder="Exemple : merci" list="a-dico"><datalist id="a-dico"></datalist>
    <button class="btn" id="a-garder" disabled>Enregistrer ce signe</button>
    <p class="petit">Les vidéos restent sur cet appareil, sauf si vous les partagez.</p>
  </div>

  <h2>Signes appris</h2>
  <p id="l-vide">Aucun signe pour l’instant.</p>
  <ul class="liste" id="l-signes" hidden></ul>
  <div class="duo"><button class="btn clair" id="l-partager">Partager</button><button class="btn clair" id="l-importer">Importer</button></div>
  <input type="file" id="l-fichier" hidden>
  <p class="petit" id="l-info" role="status">Partagez vos signes pour les utiliser sur un autre téléphone.</p>`;
document.querySelector('main').append(vue);

const onglet = document.createElement('button');
onglet.dataset.vue = 'signer';
onglet.innerHTML = '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="12" height="12" rx="2"/><path d="M15 10l6-3v10l-6-3"/></svg>Signer';
const navs = [...document.querySelectorAll('nav button')];
navs[0].after(onglet);
navs.forEach(b => b.addEventListener('click', () => { vue.hidden = true; fermer(); }));
onglet.onclick = () => {
  if (ecoute) arreter();
  navs.forEach(b => { b.removeAttribute('aria-current'); $('#v-' + b.dataset.vue).hidden = true; });
  onglet.setAttribute('aria-current', 'page'); vue.hidden = false;
};

/* ---------- stockage des exemples ---------- */
const base2 = new Promise((ok, ko) => { try {
  const r = indexedDB.open('a-deux-mains-exemples', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('signes');
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
} catch (e) { ko(e); } });
base2.catch(() => {});
async function ops(mode, f) {
  const b = await base2;
  return new Promise((ok, ko) => { const t = b.transaction('signes', mode), r = f(t.objectStore('signes')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => ko(t.error); });
}
const appris = new Map(); // mot -> [séquences]
async function charger() {
  try {
    const [k, v] = await Promise.all([ops('readonly', s => s.getAllKeys()), ops('readonly', s => s.getAll())]);
    k.forEach((m, i) => appris.set(m, v[i]));
  } catch {}
  lister();
}
const enregistrer = m => ops('readwrite', s => s.put(appris.get(m), m));

/* ---------- comparaison de gestes ---------- */
// image = [main du côté gauche, main du côté droit] ; main = null ou [poignet x, y, 20 points x, y]
function ecartMain(a, b) {
  if (!a && !b) return 0;
  if (!a || !b) return 1;
  let forme = 0;
  for (let i = 2; i < 42; i += 2) forme += Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1]);
  return Math.min(1.6, 1.5 * Math.hypot(a[0] - b[0], a[1] - b[1]) + .6 * forme / 20);
}
const ecartImage = (a, b) => ecartMain(a[0], b[0]) + ecartMain(a[1], b[1]);
function ecart(a, b) { // alignement temporel (DTW) : tolère un signe plus ou moins rapide
  const n = a.length, m = b.length, D = Array.from({length: n + 1}, () => new Float64Array(m + 1).fill(Infinity));
  D[0][0] = 0;
  for (let i = 1; i <= n; i++) for (let j = Math.max(1, i - 7); j <= Math.min(m, i + 7); j++)
    D[i][j] = ecartImage(a[i - 1], b[j - 1]) + Math.min(D[i - 1][j], D[i][j - 1], D[i - 1][j - 1]);
  return D[n][m] / Math.max(n, m);
}
const images = e => e.i || e, duree = e => e.ms || 1300;
const moy = t => t.reduce((x, y) => x + y, 0) / t.length;
function classer(seq) {
  return [...appris].filter(([, ex]) => ex.length).map(([m, ex]) => {
    const d = ex.map(e => ecart(images(seq), images(e))).sort((x, y) => x - y);
    return {m, d: moy(d.slice(0, 2)), seuil: seuil(m)};
  }).sort((x, y) => x.d - y.d);
}
const seuils = new Map();
function seuil(m) { // chaque signe a sa tolérance, tirée de l'écart entre ses propres exemples
  if (!seuils.has(m)) {
    const ex = appris.get(m);
    const d = ex.length < 3 ? [.28] : ex.map((a, i) => Math.min(...ex.filter((_, j) => j !== i).map(b => ecart(images(a), images(b)))));
    seuils.set(m, Math.min(.5, Math.max(.32, moy(d) * 2)));
  }
  return seuils.get(m);
}
function decider(seq) {
  const c = classer(seq);
  if (!c.length || c[0].d > c[0].seuil * 1.8) return {type: 'inconnu', c: c.slice(0, 3)};
  const net = !c[1] || c[1].d > c[0].d * 1.3;
  return {type: c[0].d <= c[0].seuil && net ? 'sur' : 'doute', c: c.slice(0, 3)};
}

/* ---------- reconnaissance en continu ---------- */
// Chaque exemple est réduit à son cœur (sans la montée ni la descente des mains), puis cherché
// dans le flux d'images à mesure qu'il arrive : DTW de sous-séquence, une colonne par image.
const PAS = 70; // au plus une image toutes les 70 ms
let fiches = null, tolerance = new Map();
function coeur(e) {
  const q = images(e), dt = duree(e) / (N - 1), haut = q.map(im => Math.min(...im.filter(Boolean).map(h => h[1])));
  const bord = v => { // fin de la montée, cherchée dans le premier tiers
    const k = Math.floor(N / 3), dv = Array.from({length: k}, (_, i) => v[i] - v[i + 1]), max = Math.max(...dv);
    if (v[0] - Math.min(...v.slice(0, k + 1)) < .25) return 0;
    let i = dv.indexOf(max); while (i < k && dv[i] > max * .35) i++; return i;
  };
  const a = bord(haut), b = N - 1 - bord([...haut].reverse()), ms = (b - a) * dt;
  const n = Math.min(26, Math.max(5, Math.round(ms / 85)));
  return {ms, c: Array.from({length: n}, (_, i) => q[Math.round(a + (b - a) * i / (n - 1))])};
}
// une main en trop (restée levée après le signe d'avant) compte peu, une main manquante compte beaucoup
const ecartDirect = (vu, su) => [0, 1].reduce((x, k) => x + (vu[k] && !su[k] ? .1 : ecartMain(vu[k], su[k])), 0);
function vierge(f) { f.D = new Float64Array(f.c.length).fill(Infinity); f.S = new Float64Array(f.c.length); f.L = new Float64Array(f.c.length); }
function avancer(f, im, t) {
  const {D, S, L, c} = f; let dD = 0, dS = t, dL = 0; // diagonale : un signe peut commencer à tout instant
  for (let i = 0; i < c.length; i++) {
    const oD = D[i], oS = S[i], oL = L[i], x = ecartDirect(im, c[i]);
    let bD = dD, bS = dS, bL = dL;
    if (oD < bD) { bD = oD; bS = oS; bL = oL; }
    if (i && D[i - 1] < bD) { bD = D[i - 1]; bS = S[i - 1]; bL = L[i - 1]; }
    D[i] = bD + x; S[i] = bS; L[i] = bL + 1; dD = oD; dS = oS; dL = oL;
  }
  const n = c.length - 1, ms = t - S[n];
  return ms >= Math.max(180, f.ms * .6) && ms <= f.ms * 2.4 + 400 ? D[n] / L[n] : Infinity;
}
function comparer(a, f) { const g = {...f}; vierge(g); g.ms = 0; let m = Infinity; a.c.forEach((im, i) => { m = Math.min(m, avancer(g, im, 1000 + i * 85)); }); return m; }
function preparer() {
  fiches = [...appris].flatMap(([m, ex]) => ex.map(e => ({m, ...coeur(e)})));
  tolerance = new Map();
  for (const m of appris.keys()) {
    const a = fiches.filter(f => f.m === m), b = fiches.filter(f => f.m !== m);
    const dedans = a.length < 2 ? .16 : moy(a.map(x => Math.min(...a.filter(y => y !== x).map(y => comparer(x, y)))));
    const dehors = Math.min(...a.flatMap(x => b.map(y => comparer(y, x)).concat(Infinity)));
    tolerance.set(m, Math.max(.12, Math.min(.5, Math.max(.24, dedans * 2), dehors * 1.8)));
  }
  fiches.forEach(vierge);
}
let candidat = null, recentes = [], dernierMot = null;
function noter(im, t) { // note de chaque mot : 1 = à la limite de sa tolérance, plus bas = mieux
  const par = new Map();
  for (const f of fiches) { const d = avancer(f, im, t); if (d < Infinity) (par.get(f.m) || par.set(f.m, []).get(f.m)).push({d, s: f.S[f.c.length - 1]}); }
  return [...par].map(([m, l]) => { l.sort((x, y) => x.d - y.d); return {m, s: l[0].s, t, r: (l[1] ? (l[0].d * 2 + l[1].d) / 3 : l[0].d) / tolerance.get(m)}; }).sort((x, y) => x.r - y.r);
}
function pousser(im, t, emettre) {
  if (!fiches) preparer();
  recentes.push({im, t}); while (t - recentes[0].t > 4000) recentes.shift();
  if (dernierMot && ecartDirect(im, dernierMot.im) > .3) dernierMot.bouge = true;
  const l = noter(im, t).filter(x => !(dernierMot && !dernierMot.bouge && x.m === dernierMot.m));
  if (l[0] && l[0].r < 1 && (!candidat || l[0].r < candidat.r)) candidat = {...l[0], im, autres: l.slice(1, 3)};
  if (candidat && t - candidat.t > 280) conclure(emettre);
  return l[0] && l[0].r < 1.2 ? l[0].m : null;
}
function conclure(emettre) {
  const c = candidat; if (!c) return; candidat = null;
  dernierMot = {m: c.m, im: c.im, bouge: false};
  const seg = recentes.filter(x => x.t >= c.s && x.t <= c.t), suite = recentes.filter(x => x.t > c.t);
  emettre({m: c.m, doute: !!c.autres[0] && c.autres[0].r < c.r * 1.15 && c.autres[0].r < 1, autres: c.autres.map(x => x.m), seg});
  fiches.forEach(vierge); recentes = []; // le signe suivant a pu commencer pendant l'attente : on le rejoue
  for (const x of suite) pousser(x.im, x.t, emettre);
}
function oublierFlux() { candidat = null; recentes = []; dernierMot = null; fiches?.forEach(vierge); }

/* ---------- des points du corps à une image de geste ---------- */
let repere = null;
function decrire(mains, corps, ratio) {
  if (corps && corps[11].visibility > .5 && corps[12].visibility > .5) {
    const P = i => [corps[i].x * ratio, corps[i].y], g = P(11), d = P(12), l = Math.hypot(g[0] - d[0], g[1] - d[1]);
    if (l > .05) repere = {x: (g[0] + d[0]) / 2, y: (g[1] + d[1]) / 2, l, p: [P(15), P(16)]};
  } else repere = null;
  if (!repere) return null;
  const v = mains.slice(0, 2).map(h => {
    const q = h.map(p => [p.x * ratio, p.y]), w = q[0], t = Math.hypot(q[9][0] - w[0], q[9][1] - w[1]) || 1e-3;
    const o = [(w[0] - repere.x) / repere.l, (w[1] - repere.y) / repere.l];
    for (let i = 1; i < 21; i++) o.push((q[i][0] - w[0]) / t, (q[i][1] - w[1]) / t);
    return {o: o.map(x => Math.round(x * 1000) / 1000), e: repere.p.map(p => Math.hypot(p[0] - w[0], p[1] - w[1]))};
  }).filter(x => x.o[1] < 1.45); // main sous la taille = au repos
  const im = [null, null];
  if (v.length === 1) im[v[0].e[0] <= v[0].e[1] ? 0 : 1] = v[0].o;
  if (v.length === 2) { const s = v[0].e[0] + v[1].e[1] <= v[0].e[1] + v[1].e[0]; im[0] = v[s ? 0 : 1].o; im[1] = v[s ? 1 : 0].o; }
  return im;
}
const actif = im => im && (im[0] || im[1]);
const reduire = s => { // toujours N images, réparties dans le temps
  const a = s[0].t, d = s[s.length - 1].t - a; let j = 0;
  const i = Array.from({length: N}, (_, i) => { const t = a + d * i / (N - 1); while (j < s.length - 1 && Math.abs(s[j + 1].t - t) <= Math.abs(s[j].t - t)) j++; return s[j].im; });
  return {i, ms: Math.round(d)};
};

/* ---------- caméra ---------- */
const video = $('#s-video'), toile = $('#s-trace'), cadre = $('#cadre');
let flux = null, detect = null, face = 'user', tour = 0, mode = 'traduire', geste = null, attendre = false, pause = 0, rec = null, dernierGeste = null;
const dit = t => { const e = $('#s-etat'); if (e.textContent !== t) e.textContent = t; e.hidden = !t; };
async function modeles() {
  const {FilesetResolver, HandLandmarker, PoseLandmarker} = await import(MP + '/vision_bundle.mjs');
  const f = await FilesetResolver.forVisionTasks(MP + '/wasm');
  const ios = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const creer = async g => {
    const o = u => ({baseOptions: {modelAssetPath: u, delegate: g}, runningMode: 'VIDEO'});
    return {main: await HandLandmarker.createFromOptions(f, {...o(MODELES.main), numHands: 2}), corps: await PoseLandmarker.createFromOptions(f, {...o(MODELES.corps), numPoses: 1})};
  };
  if (ios || window.ADM_CPU) return creer('CPU');
  try { return await creer('GPU'); } catch { return creer('CPU'); }
}
async function ouvrirCamera() {
  const n = ++tour;
  if (!navigator.mediaDevices?.getUserMedia) return dit('Ce navigateur ne donne pas accès à la caméra. Ouvrez la page dans Safari ou Chrome.');
  $('#s-ouvrir').hidden = true; dit('Ouverture de la caméra…');
  let f;
  try { f = await navigator.mediaDevices.getUserMedia({audio: false, video: {facingMode: face, width: {ideal: 640}, height: {ideal: 480}}}); }
  catch (e) { if (n === tour) { $('#s-ouvrir').hidden = false; dit(e.name === 'NotAllowedError' ? 'La caméra est bloquée. Autorisez-la dans les réglages du navigateur.' : 'Aucune caméra disponible.'); } return; }
  if (n !== tour) return f.getTracks().forEach(t => t.stop());
  flux = f; video.srcObject = f; await video.play().catch(() => {});
  $('#s-tourner').hidden = false;
  const m = face === 'user'; video.classList.toggle('miroir', m); toile.classList.toggle('miroir', m);
  dit('Préparation… La première fois, cela peut prendre une minute.');
  try { detect = detect || modeles(); const d = await detect; if (n === tour) boucle(d, n); }
  catch { detect = null; if (n === tour) { fermer(); dit('Le suivi des mains n’a pas pu se charger. Vérifiez la connexion, puis réessayez.'); } }
}
function fermer() {
  tour++; annulerGeste(); flux?.getTracks().forEach(t => t.stop()); flux = null; video.srcObject = null; repere = null; attendre = false;
  toile.getContext('2d').clearRect(0, 0, toile.width, toile.height);
  $('#s-ouvrir').hidden = false; $('#s-tourner').hidden = true; dit('');
}
document.addEventListener('visibilitychange', () => { if (document.hidden && flux) fermer(); });
$('#s-ouvrir').onclick = () => { amorcer(); ouvrirCamera(); };
$('#s-tourner').onclick = () => { face = face === 'user' ? 'environment' : 'user'; fermer(); ouvrirCamera(); };

let vues = 0, tPrec = 0, avant = null, mots = [], piste = null, repos = 0;
function boucle(d, n) {
  let vu = -1;
  const pas = () => {
    if (n !== tour) return;
    if (video.readyState >= 2 && video.currentTime !== vu) {
      vu = video.currentTime; const t = tPrec = Math.max(performance.now(), tPrec + 1);
      try {
        const mains = d.main.detectForVideo(video, t).landmarks, corps = d.corps.detectForVideo(video, t).landmarks[0];
        const im = decrire(mains, corps, video.videoWidth / video.videoHeight);
        tracer(mains, corps); suivre(im, t); window.ADM_N = (window.ADM_N || 0) + 1;
      } catch (e) { console.error(e); }
    }
    requestAnimationFrame(pas);
  };
  pas();
}
function tracer(mains, corps) {
  const c = toile.getContext('2d'), w = toile.width = video.videoWidth, h = toile.height = video.videoHeight;
  c.fillStyle = '#FFDD3C';
  for (const m of mains) for (const p of m) { c.beginPath(); c.arc(p.x * w, p.y * h, w / 130, 0, 7); c.fill(); }
  if (corps) { c.strokeStyle = 'rgba(255,255,255,.7)'; c.lineWidth = w / 200; c.beginPath(); c.moveTo(corps[11].x * w, corps[11].y * h); c.lineTo(corps[12].x * w, corps[12].y * h); c.stroke(); }
}
// un signe commence quand les mains se lèvent et finit quand elles redescendent
let passe = null, tDirect = 0, tenues = [null, null];
const ajouterMot = x => { mots.push(x); if (passe) passe.n++; afficherMots(); };
function direct(im, t) {
  if (!appris.size) return dit('Apprenez d’abord un signe.');
  if (t - tDirect < PAS) return; tDirect = t;
  if (im) im = im.map((h, k) => { if (h) { tenues[k] = {h, t}; return h; } return tenues[k] && t - tenues[k].t < 220 ? tenues[k].h : null; }); // main perdue un instant
  window.ADM_LOG?.push({im, t});
  if (actif(im)) {
    if (!passe) { passe = {s: [], n: 0}; cadre.classList.add('filme'); $('#t-choix').hidden = true; }
    passe.fin = t; passe.s.push({im, t}); if (passe.s.length > 90) passe.s.shift();
    const p = pousser(im, t, ajouterMot); if (p !== piste) { piste = p; afficherMots(); }
    return dit('Je traduis…');
  }
  dit(im ? 'Prêt. Signez.' : 'Reculez un peu : je dois voir vos épaules.');
  if (passe && t - passe.fin > 250) {
    const x = passe; conclure(ajouterMot); passe = null; piste = null; oublierFlux(); cadre.classList.remove('filme'); afficherMots(); repos = t;
    const ms = x.s.length ? x.s[x.s.length - 1].t - x.s[0].t : 0;
    if (!x.n && x.s.length > 3 && ms > 300 && ms < 4000) proposer(reduire(x.s));
  }
  if (!passe && mots.length && $('#t-seul').checked && $('#t-choix').hidden && t - repos > 1200) direPhrase();
}
function suivre(im, t) {
  if (mode === 'traduire') return direct(im, t);
  if (!im && !geste) { vues = 0; return dit('Reculez un peu : je dois voir vos épaules.'); }
  const a = actif(im);
  if (attendre) { if (a) { pause = t; return dit('Baissez les mains.'); } if (t - pause < 300) return; attendre = false; }
  if (!geste) {
    dit('Prêt. Faites le signe.');
    vues = a ? vues + 1 : 0; if (vues === 1) avant = {im, t};
    if (vues >= 2) { geste = {s: [avant, {im, t}], fin: t}; cadre.classList.add('filme'); dit('Je regarde…'); filmer(); }
    return;
  }
  if (a) { geste.s.push({im, t}); geste.fin = t; }
  const long = t - geste.s[0].t > 5000;
  if (t - geste.fin > 380 || long) {
    const s = geste.s; geste = null; vues = 0; cadre.classList.remove('filme'); if (long) { attendre = true; pause = t; }
    if (s.length < 3 || s[s.length - 1].t - s[0].t < 250) { rec?.jeter(); rec = null; return; }
    fini(reduire(s));
  }
}
function annulerGeste() { geste = null; vues = 0; cadre.classList.remove('filme'); rec?.jeter(); rec = null; passe = null; piste = null; tenues = [null, null]; oublierFlux(); afficherMots(); }
function filmer() {
  if (!window.MediaRecorder) return;
  try {
    const type = ['video/mp4', 'video/webm'].find(x => MediaRecorder.isTypeSupported(x));
    const r = new MediaRecorder(flux, {mimeType: type, videoBitsPerSecond: 1.2e6}), bouts = [];
    let garde = true;
    r.ondataavailable = e => e.data.size && bouts.push(e.data);
    const p = new Promise(ok => r.onstop = () => ok(garde && bouts.length ? new Blob(bouts, {type}) : null));
    r.start();
    rec = {finir: () => { if (r.state !== 'inactive') r.stop(); return p; }, jeter: () => { garde = false; if (r.state !== 'inactive') r.stop(); }};
  } catch { rec = null; }
}
async function fini(seq) {
  const essai = {seq, film: null}, r = rec; rec = null; lot.push(essai); majLot();
  essai.film = r ? await r.finir() : null; if (lot.includes(essai)) majLot();
}

/* ---------- apprendre ---------- */
let lot = [], lienApercu = null;
function majLot() {
  const n = lot.length;
  [...$('#s-points').children].forEach((x, i) => x.classList.toggle('ok', i < n));
  $('#a-compte').textContent = n === 0 ? '' : n < BUT ? `${n} essai${n > 1 ? 's' : ''}. Encore ${BUT - n} pour bien le reconnaître.` : `${n} essais. Vous pouvez enregistrer.`;
  $('#a-retirer').hidden = !n;
  $('#a-garder').disabled = !(n && $('#a-mot').value.trim());
  const film = lot[n - 1]?.film, z = $('#s-apercu');
  if (z.film === film) return; z.film = film;
  if (lienApercu) URL.revokeObjectURL(lienApercu); lienApercu = null; z.replaceChildren();
  if (film) { const v = el('video'); v.src = lienApercu = URL.createObjectURL(film); v.muted = v.loop = v.autoplay = v.controls = v.playsInline = true; z.append(v); }
}
const cle = t => t.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
function majModele() { // le dictionnaire montre le signe à imiter
  const m = cle($('#a-mot').value), z = $('#a-modele'); if (z.dataset.m === m) return;
  z.dataset.m = m; z.replaceChildren(); if (window.montrerModele?.(z, m)) z.prepend(el('b', '', `Modèle : ${m}`));
}
$('#a-mot').oninput = () => { majLot(); majModele(); };
import('./dico.js?v=3').then(d => d.pret.then(() => $('#a-dico').replaceChildren(...d.mots().map(m => Object.assign(el('option'), {value: m})))));
document.addEventListener('apprendre', e => { onglet.click(); changerMode('apprendre'); lot = []; $('#a-mot').value = e.detail; majLot(); majModele(); vue.scrollTop = 0; });
$('#a-retirer').onclick = () => { lot.pop(); majLot(); };
$('#a-garder').onclick = async () => {
  const m = cle($('#a-mot').value), l = lot; if (!m || !l.length) return;
  $('#a-garder').disabled = true;
  try {
    ajouterEx(m, l.map(x => x.seq)); await enregistrer(m);
    const film = l[Math.min(1, l.length - 1)].film || l.find(x => x.film)?.film;
    if (film && !(await videoDe(m))) { const d = await film.arrayBuffer(); await op('readwrite', s => s.put({d, t: film.type}, m)); }
    if (!dansCarnet(m)) { carnet.unshift({m, n: 0}); garder(); }
    navigator.storage?.persist?.().catch(() => {});
    lot = []; $('#a-mot').value = ''; majLot(); majModele(); lister();
    $('#a-compte').textContent = `« ${m} » est enregistré. Essayez-le dans Traduire.`;
  } catch { $('#a-compte').textContent = 'Le signe n’a pas pu être enregistré. L’appareil manque peut-être de place.'; $('#a-garder').disabled = false; }
};
function ajouterEx(m, seqs) { appris.set(m, [...(appris.get(m) || []), ...seqs].slice(-MAX_EX)); seuils.delete(m); fiches = null; }
function changerMode(m) {
  mode = m; annulerGeste();
  for (const x of ['traduire', 'apprendre']) { $('#m-' + x).setAttribute('aria-pressed', x === m); $('#p-' + x).hidden = x !== m; }
}
$('#m-traduire').onclick = () => changerMode('traduire');
$('#m-apprendre').onclick = () => changerMode('apprendre');

/* ---------- traduire ---------- */
function afficherMots() {
  const z = $('#t-direct');
  if (!mots.length && !piste) return z.replaceChildren(el('span', 'vide', appris.size ? 'Signez sans vous arrêter : les mots s’affichent ici au fur et à mesure.' : 'Pour commencer, touchez « Apprendre un signe » et enregistrez-en deux ou trois.'));
  z.replaceChildren(...mots.map(x => { const b = el('button', x.doute ? 'doute' : '', x.m); b.setAttribute('aria-label', `${x.m}, corriger`); b.onclick = () => corriger(x); return b; }));
  if (piste) z.append(el('span', 'piste', piste + '…'));
}
const puce = (t, f) => { const b = el('button', 'puce', t); b.onclick = f; $('#t-puces').append(b); };
const ouvrirChoix = q => { $('#t-question').textContent = q; $('#t-puces').replaceChildren(); $('#t-choix').hidden = false; };
const fermerChoix = () => { $('#t-choix').hidden = true; repos = performance.now(); };
function retenir(m, seq) { ajouterEx(m, [seq]); enregistrer(m).catch(() => {}); lister(); } // une correction devient un exemple
function corriger(x) {
  ouvrirChoix(`« ${x.m} » : ce n’est pas ça ?`);
  const autres = [...new Set([...x.autres, ...appris.keys()])].filter(m => m !== x.m).slice(0, 6);
  autres.forEach(m => puce(m, () => { if (x.seg?.length > 3) retenir(m, reduire(x.seg)); x.m = m; x.doute = false; afficherMots(); fermerChoix(); }));
  puce('Retirer', () => { mots = mots.filter(y => y !== x); afficherMots(); fermerChoix(); });
}
function proposer(seq) { // mains baissées sans aucun mot trouvé
  dernierGeste = seq; const r = decider(seq);
  if (r.type === 'sur') return ajouterMot({m: r.c[0].m, doute: true, autres: r.c.slice(1).map(x => x.m)});
  ouvrirChoix(r.type === 'doute' ? 'Quel signe était-ce ?' : 'Je ne connais pas ce signe. Était-ce l’un de ceux-ci ?');
  r.c.forEach(x => puce(x.m, () => { retenir(x.m, seq); ajouterMot({m: x.m, autres: []}); fermerChoix(); }));
  puce('Autre signe', () => { lot = [{seq, film: null}]; fermerChoix(); changerMode('apprendre'); majLot(); $('#a-mot').focus(); });
}
function direPhrase() { const t = mots.map(x => x.m).join(' '); mots = []; piste = null; $('#t-choix').hidden = true; afficherMots(); if (t) dire(t); }
$('#t-effacer').onclick = () => { mots = []; $('#t-choix').hidden = true; afficherMots(); };
$('#t-dire').onclick = direPhrase;
$('#t-seul').checked = lire('seul', false);
const amorcer = () => { try { if ($('#t-seul').checked) speechSynthesis.speak(new SpeechSynthesisUtterance(' ')); } catch {} }; // l'iPhone exige un premier toucher
$('#t-seul').onchange = e => { ecrire('seul', e.target.checked); amorcer(); };

/* ---------- liste, partage ---------- */
function lister() {
  const l = [...appris].sort((a, b) => a[0].localeCompare(b[0], 'fr'));
  $('#l-vide').hidden = !!l.length; $('#l-signes').hidden = !l.length; $('#l-partager').disabled = !l.length;
  afficherMots();
  $('#l-signes').replaceChildren(...l.map(([m, ex]) => {
    const li = el('li'), b = el('button'); b.append(el('b', '', m), el('span', '', `${ex.length} exemple${ex.length > 1 ? 's' : ''}. Oublier`));
    b.setAttribute('aria-label', `Oublier le signe ${m}`);
    b.onclick = async () => { if (!confirm(`Oublier le signe « ${m} » ? L’appli ne le reconnaîtra plus.`)) return; appris.delete(m); seuils.delete(m); fiches = null; await ops('readwrite', s => s.delete(m)).catch(() => {}); lister(); };
    li.append(b); return li;
  }));
}
const b64 = d => new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.readAsDataURL(new Blob([d])); });
$('#l-partager').onclick = async () => {
  if (!confirm('Le fichier contient les vidéos des personnes filmées. Sont-elles d’accord pour le partager ?')) return;
  const signes = [];
  for (const [m, ex] of appris) { const v = await videoDe(m); signes.push({m, ex, film: v ? {t: v.t, d: await b64(v.d)} : null}); }
  const f = new File([JSON.stringify({format: 'a-deux-mains-1', signes})], 'mes-signes.txt', {type: 'text/plain'});
  try { if (navigator.canShare?.({files: [f]})) { await navigator.share({files: [f]}); return; } } catch (e) { if (e.name === 'AbortError') return; }
  const a = el('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  $('#l-info').textContent = 'Fichier mes-signes.txt téléchargé. Envoyez-le, puis touchez Importer sur l’autre appareil.';
};
$('#l-importer').onclick = () => $('#l-fichier').click();
const mainOk = h => h === null || (Array.isArray(h) && h.length === 42 && h.every(Number.isFinite));
const seqOk = s => Array.isArray(s) && s.length === N && s.every(i => Array.isArray(i) && i.length === 2 && i.every(mainOk));
$('#l-fichier').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()); if (j.format !== 'a-deux-mains-1') throw 0;
    let n = 0;
    for (const s of j.signes) {
      const m = cle(String(s.m)).slice(0, 60), deja = new Set((appris.get(m) || []).map(x => JSON.stringify(x)));
      const ex = (s.ex || []).filter(x => x && seqOk(images(x)) && Number.isFinite(duree(x)) && !deja.has(JSON.stringify(x))); if (!m) continue;
      if (ex.length) { ajouterEx(m, ex); await enregistrer(m); n++; }
      if (s.film && /^video\//.test(s.film.t) && !(await videoDe(m))) { const d = Uint8Array.from(atob(s.film.d), c => c.charCodeAt(0)).buffer; await op('readwrite', x => x.put({d, t: s.film.t}, m)); }
      if (appris.has(m) && !dansCarnet(m)) { carnet.unshift({m, n: 0}); garder(); }
    }
    lister(); $('#l-info').textContent = n ? `${n} signe${n > 1 ? 's importés' : ' importé'}.` : 'Ces signes étaient déjà là.';
  } catch { $('#l-info').textContent = 'Ce fichier ne vient pas de l’appli, ou il est abîmé.'; }
};

charger(); majLot();
window.ADM_TEST = {appris, tolerance: () => tolerance, mots: () => mots.map(x => x.m + (x.doute ? '?' : ''))};
