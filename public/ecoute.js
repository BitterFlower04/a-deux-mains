import {interruptions} from './coupures.js?v=1';
/* Écoute continue sur l'appareil : un seul micro, sans coupure, une couleur par voix. */
const ORT = window.ADM_ORT || 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/', CACHE = 'adm-modeles-1';
const COULEURS = ['#FFDD3C', '#7CE3FF', '#8DF0A6', '#FFB0D8', '#FFB077', '#CBB8FF'];
document.head.append(Object.assign(el('style'), {textContent: `
#fil .loc{color:var(--c)}
#fil .qui{display:flex;align-items:center;min-height:44px;margin-bottom:4px;padding:0;font-size:17px;font-weight:700;color:var(--c);line-height:1.2}
#fil .qui i{font-style:normal;margin-left:10px;padding:6px 12px;border:1.5px solid var(--c);border-radius:16px;font-size:15px}
#fil .qui::before{content:"";display:inline-block;width:12px;height:12px;border-radius:50%;background:var(--c);margin-right:8px}
#fil .coupe{color:var(--c);font:inherit;font-size:.7em;font-weight:700;line-height:1.3;min-height:32px;min-width:44px;padding:2px 10px;border:1.5px solid var(--c);border-radius:16px;text-align:left;vertical-align:middle;opacity:.85}
#fil .suite{margin-top:-.25em}
#progres{height:8px;border-radius:4px;background:#CBD5EA;margin-top:10px;overflow:hidden}#progres i{display:block;height:100%;width:0;background:var(--bleu)}
.regle,#q-g{display:flex;gap:12px;align-items:flex-start;margin:16px 0}#q-g[hidden]{display:none}.regle input,#q-g input{width:24px;height:24px;flex:none;margin:0}.regle small,#q-g small{display:block;font-size:15px;color:var(--doux);margin-top:2px}
.voix-r{display:flex;justify-content:space-between;align-items:center;min-height:52px;border-bottom:1px solid var(--trait);font-weight:700}.voix-r span{overflow-wrap:anywhere}.voix-r button{min-height:44px;padding:0 4px;color:var(--rouge);font-weight:600}#voix-a{margin-top:14px}
#a-p{height:8px;border-radius:4px;background:#CBD5EA;margin-top:14px;overflow:hidden}#a-p i{display:block;height:100%;width:0;background:var(--bleu);transition:width .3s}#a-l{margin:16px 0 0;font-size:21px;line-height:1.45}#a-f .btn{margin-top:16px}
nav button.direct{position:relative}nav button.direct::after{content:"";position:absolute;top:8px;left:calc(50% + 12px);width:10px;height:10px;border-radius:50%;background:var(--rouge)}
#offre{margin:0 16px 12px;padding:14px;background:var(--blanc);border-radius:16px}#offre .btn{min-height:50px}
`}));
const natif = window.Natif;
let w = null, etape = 'absent', ctx = null, flux = null, noeud = null, actif = false, suspendu = false, noms = {}, meme = {}, blocs = new Map(), attente = null, essai = 0;
let perso = {}, auto = {}, garder = {}, apprend = false, finAttendue = null; // noms donnés à la main, voix reconnues, voix à retenir

const enCache = async () => { try { const c = await caches.open(CACHE); return !!(await c.match(new URL('modeles/voix.onnx', location.href).href)); } catch { return false; } };
function preparer() {
  if (w) return attente; etape = 'charge';
  return attente = new Promise((ok, ko) => {
    w = new Worker('ecouteur.js?v=9', {type: 'module'});
    w.onerror = e => { echec(e.message); ko(e); };
    w.onmessage = ({data: d}) => {
      if (d.type === 'progres') { const i = $('#progres i'); if (i) i.style.width = Math.round(d.p * 100) + '%'; $('#offre-t').textContent = `Téléchargement : ${Math.round(d.p * 100)} %`; }
      else if (d.type === 'prepare') $('#offre-t').textContent = 'Préparation…';
      else if (d.type === 'pret') { etape = 'pret'; envoyerProfils(); envoyerMots(); $('#offre').hidden = true; ok(); }
      else if (d.type === 'phrase') phrase(d);
      else if (d.type === 'fini') { moisson(); finAttendue?.(); }
      else if (surVoix(d)) {}
      else if (d.type === 'lent') { if (d.grave) { arreter(); etape = 'non'; alerte('Cet appareil est trop lent pour l’écoute continue. Appuyez sur Écouter : l’écoute simple prend le relais.'); } else alerte('Appareil un peu lent : les couleurs par voix sont coupées pour garder le texte à l’heure.'); }
      else if (d.type === 'erreur') { echec(d.m); ko(new Error(d.m)); }
    };
    w.postMessage({type: 'charger', ort: ORT});
  });
}
function echec(m) { console.warn('écoute continue :', m); w?.terminate(); w = null; const a = actif; if (a) arreter(); etape = 'non'; $('#offre').hidden = true; alerte('L’écoute continue n’a pas pu démarrer sur cet appareil. Appuyez sur Écouter : l’écoute simple prend le relais.'); }

/* ---------- micro ---------- */
const MODULE = `registerProcessor('prise', class extends AudioWorkletProcessor {
  constructor() { super(); this.r = sampleRate / 16000; this.p = 0; this.d = 0; this.o = new Float32Array(1600); this.n = 0; }
  process([e]) { const x = e[0]; if (!x) return true;
    if (this.r === 1) for (let i = 0; i < x.length; i++) this.sortir(x[i]);
    else { while (this.p < x.length) { const i = Math.floor(this.p), a = i ? x[i - 1] : this.d; this.sortir(a + (x[i] - a) * (this.p - i)); this.p += this.r; } this.p -= x.length; this.d = x[x.length - 1]; }
    return true; }
  sortir(v) { this.o[this.n++] = v; if (this.n === 1600) { this.port.postMessage(this.o, [this.o.buffer]); this.o = new Float32Array(1600); this.n = 0; } }
});`;
async function brancher() {
  const n = ++essai;
  const f = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true}});
  if (n !== essai || !actif && !apprend) return f.getTracks().forEach(t => t.stop());
  flux?.getTracks().forEach(t => t.stop()); flux = f; noeud?.disconnect();
  const p = f.getAudioTracks()[0]; p.onended = () => { if (actif) reprendre(); else if (apprend) arretApprendre('Le micro a été coupé. Recommencez.'); };
  let s; try { s = ctx.createMediaStreamSource(f); } catch { await ctx.close(); ctx = new AudioContext(); await module(); s = ctx.createMediaStreamSource(f); }
  noeud = new AudioWorkletNode(ctx, 'prise', {numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit'});
  if (ctx.sampleRate !== 16000) { const b = ctx.createBiquadFilter(); b.type = 'lowpass'; b.frequency.value = 7000; s.connect(b); b.connect(noeud); } else s.connect(noeud);
  noeud.port.onmessage = ({data}) => { if ((actif || apprend) && !parle) w?.postMessage({type: 'son', x: data}, [data.buffer]); };
  await ctx.resume();
}
const module = () => { const u = URL.createObjectURL(new Blob([MODULE], {type: 'text/javascript'})); return ctx.audioWorklet.addModule(u).finally(() => URL.revokeObjectURL(u)); };
let retour = 0;
async function reprendre() { if (window.Natif) return; // appel, veille, autre appli : le micro repart tout seul
  if (!actif || suspendu) return; suspendu = true;
  try { await ctx.resume().catch(() => {}); if (flux?.getAudioTracks()[0]?.readyState !== 'live') await brancher(); retour = 0; garderAllume(); alerte(''); }
  catch { if (++retour < 5) setTimeout(reprendre, 1500); else { arreter(); alerte('Le micro a été coupé par le téléphone. Appuyez sur Écouter pour reprendre.'); } }
  suspendu = false;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) reprendre(); });
setInterval(() => { if (actif && !window.Natif && !document.hidden && (ctx?.state !== 'running' || flux?.getAudioTracks()[0]?.readyState === 'ended')) reprendre(); }, 2000);

/* ---------- affichage par voix ---------- */
const voixDe = v => { let n = 0; while (v !== null && meme[v] !== undefined && n++ < 9) v = meme[v]; return v; };
const nomDe = v => noms[v] || `Voix ${v + 1}`;
function phrase(d) {
  let b = blocs.get(d.id); if (!b) { b = {z: el('div')}; blocs.set(d.id, b); fil.querySelector('.vide')?.remove(); fil.append(b.z); if (blocs.size > 400) blocs.delete(blocs.keys().next().value); }
  const bas = fil.scrollHeight - fil.scrollTop - fil.clientHeight < 90;
  b.mots = d.mots; b.fini = d.fini; coupures(b); peindre(b); for (let s = b.z.nextElementSibling; s; s = s.nextElementSibling) { const o = [...blocs.values()].find(x => x.z === s); if (o) { peindre(o); break; } }
  if (d.fini && !b.vu) { b.vu = true; for (const [m] of d.mots) { const n = nettoyer(m.replace(/[^\p{L}'’-]/gu, '')); if (n && utile(n)) recents.push(base(n)); } if (recents.length > 300) recents.splice(0, 150); }
  if (bas) enBas();
}
/* Interruptions : cachées derrière un petit repère, dans la phrase de la personne interrompue. On touche le repère pour les lire. */
let ignorer = lire('coupures', true); const ouvertes = new Set();
function coupures(sauf) {
  const l = [...blocs.values()].filter(b => b.z.isConnected).slice(-8), r = ignorer ? interruptions(l, voixDe) : l.map(() => null);
  l.forEach((b, i) => { const c = r[i]?.some(x => x !== null) ? r[i] : null, s = JSON.stringify(c); if (s !== (b.sc || 'null')) { b.cache = c; b.sc = s; if (b !== sauf) peindre(b); } });
}
function repere(b, k, v, t) {
  const cle = [...blocs].find(x => x[1] === b)?.[0] + ':' + k, q = el('button', 'coupe'); q.style.setProperty('--c', COULEURS[v % COULEURS.length]);
  const voir = () => { const o = ouvertes.has(cle); q.textContent = o ? `${nomDe(v)} : ${t}` : '···'; q.setAttribute('aria-expanded', o); q.setAttribute('aria-label', o ? `Interruption de ${nomDe(v)} : ${t}. Cacher` : `${nomDe(v)} a interrompu. Afficher`); };
  q.onclick = () => { ouvertes.has(cle) ? ouvertes.delete(cle) : ouvertes.add(cle); voir(); }; voir(); return q;
}
function peindre(b) {
  const g = []; b.mots.forEach(([m, v0], k) => { const h = b.cache?.[k] ?? null, w = voixDe(v0), v = h ?? w; if (!g.length || g.at(-1).v !== v) g.push({v, l: []}); const l = g.at(-1).l, d = l.at(-1); if (d && d.h === (h !== null) && (h === null || d.v === w)) d.t += ' ' + m; else l.push({h: h !== null, v: w, t: m, k}); });
  const p0 = b.z.previousElementSibling, prec = p0?.lastElementChild?.dataset?.v;
  b.z.replaceChildren(...g.flatMap((x, i) => {
    const p = el('p', 'loc' + (b.fini ? '' : ' cours')); p.dataset.v = x.v ?? ''; p.style.setProperty('--c', x.v === null ? COULEURS[0] : COULEURS[x.v % COULEURS.length]);
    for (const d of x.l) { if (d.h) p.append(repere(b, d.k, d.v, d.t), ' '); else { const s = el('span'); remplir(s, d.t); p.append(s, ' '); } }
    if (x.v !== null && (i || prec !== String(x.v))) { const q = el('button', 'qui', nomDe(x.v)); q.setAttribute('aria-label', nomDe(x.v) + ', donner un nom'); if (!noms[x.v]) q.append(el('i', '', 'Nommer')); q.onclick = () => nommer(x.v); p.prepend(q); } else p.classList.add('suite');
    return [p];
  }));
}
const repeindre = () => { coupures(); blocs.forEach(b => b.z.isConnected && peindre(b)); };

const boite = el('dialog'); boite.id = 'qui'; boite.setAttribute('aria-labelledby', 'q-t');
boite.innerHTML = `<div class="tete"><h2 id="q-t">Qui parle ?</h2><button id="q-x" aria-label="Fermer"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><form id="q-f"><label class="champ" for="q-n">Prénom</label><input id="q-n" class="saisie" maxlength="24" autocomplete="off"><label id="q-g"><input type="checkbox" id="q-r"><span>Reconnaître cette voix les prochaines fois<small>Demandez-lui son accord. L’empreinte de sa voix reste sur cet appareil.</small></span></label><button class="btn">Enregistrer</button></form><button class="btn clair" id="q-s" hidden></button><div id="q-m"><p class="champ" style="font-weight:700;margin-top:18px">C’est la même personne que</p><div class="choix"></div></div>`;
document.body.append(boite); let cible = 0;
function nommer(v) {
  cible = v; $('#q-n').value = noms[v] || ''; $('#q-r').checked = false; ($('#q-n').oninput = () => { $('#q-g').hidden = !!auto[v] && !perso[v] && $('#q-n').value.trim() === noms[v]; })(); const autres = [...new Set([...blocs.values()].flatMap(b => b.mots.map(m => voixDe(m[1]))))].filter(x => x !== null && x !== v);
  const p = profils.find(x => x.id === auto[v] || x.nom === noms[v]), s = $('#q-s'); s.hidden = !p; s.textContent = p ? `Supprimer la voix enregistrée de ${p.nom}` : '';
  s.onclick = () => { if (s.dataset.sur) { delete s.dataset.sur; supprimerVoix(p); delete noms[v]; delete perso[v]; boite.close(); repeindre(); alerte(`La voix de ${p.nom} est supprimée.`); setTimeout(() => { if ($('#alerte').textContent.startsWith('La voix de')) alerte(''); }, 4000); } else { s.dataset.sur = 1; s.textContent = 'Confirmer la suppression'; } }; delete s.dataset.sur;
  $('#q-m').hidden = !autres.length; $('#q-m .choix').replaceChildren(...autres.map(x => { const b = el('button', 'puce', nomDe(x)); b.onclick = () => { meme[v] = x; boite.close(); repeindre(); }; return b; })); boite.showModal();
}
$('#q-x').onclick = () => boite.close(); boite.onclick = e => { if (e.target === boite) boite.close(); };
$('#q-f').onsubmit = e => { e.preventDefault(); const n = $('#q-n').value.trim(), v = cible;
  if (n !== noms[v]) { if (auto[v]) { delete auto[v]; moteurVoix('detacher', v); } if (n) { noms[v] = n; perso[v] = true; } else { delete noms[v]; delete perso[v]; } }
  if (n && $('#q-r').checked) { garder[v] = n; alerte(`La voix de ${n} sera retenue dès qu’elle aura parlé une dizaine de secondes.`); moteurVoix('retenir', v); }
  boite.close(); repeindre(); envoyerMots(); };

/* ---------- voix enregistrées : une empreinte par personne, gardée sur l'appareil, jamais le son ---------- */
let profils = lire('voix', []);
const moteurVoix = (type, v) => natif ? natif[type](v) : w?.postMessage({type, v});
function envoyerProfils() { const l = profils.map(p => ({id: p.id, es: p.es})); if (natif) natif.profils(JSON.stringify(l)); else if (w && etape === 'pret') w.postMessage({type: 'profils', l}); }
function sauver(nom, e) { // un même prénom peut avoir trois empreintes : la voix change d'un lieu à l'autre
  const p = profils.find(x => x.nom.toLowerCase() === nom.toLowerCase()); if (p) { p.es.push(e); if (p.es.length > 3) p.es.splice(1, 1); } else profils.push({id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), nom, es: [e]});
  ecrire('voix', profils); envoyerProfils(); envoyerMots(); listeVoix();
}
function surVoix(d) {
  if (d.type === 'connue') {
    const p = profils.find(x => x.id === d.p);
    if (p && !perso[d.v]) { auto[d.v] = p.id; noms[d.v] = p.nom; const o = Object.keys(auto).find(k => +k !== d.v && auto[k] === p.id && voixDe(+k) !== d.v); if (o !== undefined) meme[d.v] = voixDe(+o); }
    else if (!p && auto[d.v]) { delete auto[d.v]; delete meme[d.v]; if (!perso[d.v]) delete noms[d.v]; }
    repeindre();
  } else if (d.type === 'empreinte') {
    if (d.v >= 0) { const n = garder[d.v]; if (n) { delete garder[d.v]; sauver(n, d.e); alerte(`La voix de ${n} est enregistrée.`); setTimeout(() => { if ($('#alerte').textContent.startsWith('La voix de')) alerte(''); }, 4000); } }
    else if (apprend) { const n = $('#a-n').value.trim(); arretApprendre(); if (d.net < .7) etatA('J’ai entendu plusieurs voix ou trop de bruit. Recommencez dans un endroit calme.'); else { sauver(n, d.e); ajout.close(); } }
  } else if (d.type === 'apprend') { $('#a-p i').style.width = Math.round(d.p * 100) + '%'; }
  else if (d.type === 'apprendErreur') arretApprendre(d.m);
  else return false; return true;
}
const blocVoix = el('div'); blocVoix.innerHTML = `<h1>Voix enregistrées</h1><p>L’appli les reconnaît et met leur prénom toute seule.</p><div id="voix-l"></div><button class="btn clair" id="voix-a">Ajouter une voix</button>`;
$('#v-avis').prepend(blocVoix); blocVoix.nextElementSibling.style.marginTop = '36px';
function supprimerVoix(p) { profils = profils.filter(x => x !== p); ecrire('voix', profils); for (const k in auto) if (auto[k] === p.id) delete auto[k]; for (const k in garder) if (garder[k] === p.nom) delete garder[k]; envoyerProfils(); listeVoix(); }
function listeVoix() {
  $('#voix-l').replaceChildren(...profils.map(p => { const l = el('div', 'voix-r'), b = el('button', '', 'Supprimer'); l.append(el('span', '', p.nom), b); b.setAttribute('aria-label', 'Supprimer la voix de ' + p.nom);
    b.onclick = () => { if (b.dataset.sur) supprimerVoix(p); else { b.dataset.sur = 1; b.textContent = 'Confirmer'; setTimeout(() => { delete b.dataset.sur; b.textContent = 'Supprimer'; }, 3000); } }; return l; }));
}
const ajout = el('dialog'); ajout.setAttribute('aria-labelledby', 'a-t');
ajout.innerHTML = `<div class="tete"><h2 id="a-t">Ajouter une voix</h2><button id="a-x" aria-label="Fermer"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><form id="a-f"><label class="champ" for="a-n">Prénom</label><input id="a-n" class="saisie" maxlength="24" autocomplete="off" required><p id="a-c">La personne parle seule, à sa distance habituelle du téléphone, pendant une vingtaine de secondes. Demandez-lui son accord avant.</p><blockquote id="a-l" hidden>« Ce matin, je suis passé au marché acheter du pain et des fruits. Il faisait frais, mais le soleil est vite revenu. Au retour, j’ai croisé un voisin qui promenait son chien, et on a parlé un bon moment de la fête du village. Il viendra sûrement avec toute sa famille. »</blockquote><div id="a-p" hidden><i></i></div><p class="petit" id="a-e" role="status"></p><button class="btn" id="a-b">Commencer</button></form><p class="petit">Le son n’est pas gardé, seulement une empreinte de la voix, sur cet appareil.</p>`;
document.body.append(ajout);
const etatA = t => { $('#a-e').textContent = t || ''; };
$('#voix-a').onclick = () => { $('#a-n').value = ''; etatA(''); ajout.showModal(); };
$('#a-x').onclick = () => ajout.close(); ajout.onclose = () => { if (apprend) arretApprendre(); };
function arretApprendre(m) {
  if (apprend) { apprend = false; if (natif) natif.arreter(); else { essai++; w?.postMessage({type: 'annuler'}); flux?.getTracks().forEach(t => t.stop()); flux = null; noeud?.disconnect(); noeud = null; ctx?.close().catch(() => {}); ctx = null; } }
  $('#a-c').hidden = false; $('#a-l').hidden = $('#a-p').hidden = true; $('#a-b').hidden = false; $('#a-n').readOnly = false; if (m) etatA(m);
}
$('#a-f').onsubmit = async e => {
  e.preventDefault(); if (apprend) return; if (!$('#a-n').value.trim()) return etatA('Écrivez d’abord le prénom.');
  if (!natif && etape !== 'pret' && !connu) return etatA('Lancez d’abord l’écoute continue une fois, avec le bouton Écouter.');
  const attendre = actif && !natif ? new Promise(ok => { finAttendue = ok; setTimeout(ok, 3000); }) : null; if (actif) arreter(); if (!natif) ctx = creer();
  apprend = true; $('#a-n').readOnly = true; $('#a-n').blur(); $('#a-c').hidden = $('#a-b').hidden = true; $('#a-l').hidden = $('#a-p').hidden = false; $('#a-p i').style.width = '0'; etatA('Lisez ce texte à voix haute, ou parlez normalement.');
  if (natif) return natif.apprendre();
  try { await attendre; finAttendue = null; await Promise.all([preparer(), module()]); if (!apprend) return; w.postMessage({type: 'apprendre'}); await brancher(); } catch (x) { arretApprendre(x.name === 'NotAllowedError' ? 'Le micro est bloqué. Autorisez-le dans les réglages du navigateur.' : 'Le micro n’a pas pu démarrer.'); }
};

/* ---------- proposition de téléchargement ---------- */
const offre = el('div'); offre.id = 'offre'; offre.hidden = true;
offre.innerHTML = `<b id="offre-t">Écoute sans coupure, une couleur par voix</b><p class="petit" id="offre-p">À télécharger une seule fois : 100 Mo, de préférence en Wi-Fi. Ensuite, le son reste sur cet appareil.</p><div id="progres" hidden><i></i></div><div class="duo" id="offre-b"><button class="btn clair" id="offre-non">Écoute simple</button><button class="btn" id="offre-oui">Télécharger</button></div>`;
$('#phrases').before(offre);

/* ---------- appli Android : le moteur vocal du téléphone remplace le nôtre ---------- */
const apple = !!window.NatifApple, MOTEURS = apple ? {APPAREIL: 'Apple, nouveau moteur', ANCIEN: 'Apple, dictée'} : {APPAREIL: 'Google, sur l’appareil', LIGNE: 'Google, en ligne', MICRO: 'Google, micro direct'};
if (natif) {
  let moteur = lire('moteur', 'APPAREIL');
  const bloc = el('div'); bloc.innerHTML = '<h1 style="margin-top:36px">Moteur d’écoute</h1><p>Essayez-les et gardez le plus juste. Si celui que vous choisissez ne marche pas, l’appli passe seule au suivant.</p><div class="choix" id="moteurs"></div><p class="petit" id="moteur-e" role="status"></p><button class="btn clair" id="diag">Copier le diagnostic</button><p class="petit" id="diag-t" style="white-space:pre-wrap;overflow-wrap:anywhere;user-select:text"></p>';
  $('#lexique').after(bloc);
  const choix = () => $('#moteurs').replaceChildren(...Object.entries(MOTEURS).map(([k, t]) => { const b = el('button', 'puce', t); b.setAttribute('aria-pressed', k === moteur); if (k === moteur) b.style.cssText = 'background:var(--encre);color:#fff;font-weight:700'; b.onclick = () => { moteur = k; ecrire('moteur', k); choix(); if (actif) natif.demarrer(moteur, JSON.stringify(listeMots())); }; return b; }));
  choix();
  $('#diag').onclick = async () => { const t = await natif.diagnostic(); natif.copier(t); $('#diag-t').textContent = 'Copié. Aucune parole n’y figure.\n\n' + t; };
  const MSG = {telecharge: 'Le téléphone télécharge le français de Google. Une fois prêt, l’appli s’en servira toute seule.', programme: 'Android téléchargera le français plus tard. Laissez le téléphone en Wi-Fi et en charge.', echec: 'Le téléchargement du français a échoué. L’écoute continue avec un autre moteur.', telechargefini: 'Français installé.', relais: 'L’iPhone prépare encore le français. En attendant, la dictée classique prend le relais.', reseau: 'Pas de connexion internet.', sansvoix: 'Les couleurs par voix ne sont pas disponibles.'};
  const NOMS = {...MOTEURS, GOOGLE: MOTEURS.APPAREIL};
  if (!MOTEURS[moteur]) moteur = 'APPAREIL';
  window.natifMessage = d => {
    if (d.type === 'phrase') phrase(d);
    else if (surVoix(d)) {}
    else if (d.type === 'etat') { if (d.e === 'progres') alerte(`Téléchargement du français : ${d.p} %`); else if (MSG[d.e]) alerte(MSG[d.e]);
      if (d.moteur && d.e !== 'arrete') $('#moteur-e').textContent = (d.e === 'moteur' || d.e === 'demarre' ? 'Essai en cours : ' : 'Utilisé en ce moment : ') + NOMS[d.moteur] + (d.couleurs ? '.' : ', sans couleurs par voix.');
    }
    else if (d.type === 'erreur') { actif = false; arreter(); $('nav [data-vue=parler]').classList.remove('direct'); alerte(d.m); }
    else if (d.type === 'parole') window.speechSynthesis.fini?.(d.id);
  };
  if (apple) $('nav').addEventListener('click', () => setTimeout(() => natif.barre(!$('#v-parler').hidden)));
  window.natifRetour = () => { const d = document.querySelector('dialog[open]'); if (d) { d.close(); return true; } if ($('#v-parler').hidden) { $('nav [data-vue=parler]').click(); return true; } return false; };
  window.demarrerNatif = () => { actif = ecoute = true; alerte(''); $('#moisson').hidden = true; etat(); $('nav [data-vue=parler]').classList.add('direct'); envoyerProfils(); natif.demarrer(moteur, JSON.stringify(listeMots())); };
}

window.ecouteLocale = {
  get actif() { return actif; },
  /** Vrai si l'écoute continue prend la main sur ce clic. */
  clic(simple) {
    if (natif) { demarrerNatif(); return true; }
    if (etape === 'non' || !window.Worker || !window.AudioWorkletNode || !navigator.mediaDevices?.getUserMedia) return false;
    if (etape === 'charge') return true;
    const partir = () => { ctx = creer(); demarrer(); };
    if (etape === 'pret' || connu) { partir(); return true; }
    offre.hidden = false; $('#offre-oui').onclick = () => { $('#offre-b').hidden = true; $('#progres').hidden = false; ctx = creer(); connu = true; demarrer(); };
    $('#offre-non').onclick = () => { offre.hidden = true; simple(); };
    return true;
  },
  arreter() { if (!actif) return; actif = false; if (natif) { natif.arreter(); $('nav [data-vue=parler]').classList.remove('direct'); setTimeout(moisson, 300); return; } essai++; flux?.getTracks().forEach(t => t.stop()); flux = null; noeud?.disconnect(); noeud = null; ctx?.close().catch(() => {}); ctx = null; w?.postMessage({type: 'fin'}); $('nav [data-vue=parler]').classList.remove('direct'); },
  effacer() { blocs.clear(); ouvertes.clear(); noms = {}; meme = {}; perso = {}; auto = {}; garder = {}; envoyerMots(); natif?.oublier(); w && etape === 'pret' && w.postMessage({type: 'debut', oubli: true}); }
};
function creer() { try { return new AudioContext({sampleRate: 16000}); } catch { return new AudioContext(); } } // créé pendant le toucher, exigé par l'iPhone
async function demarrer() {
  if (etape !== 'pret') { offre.hidden = false; $('#offre-b').hidden = true; $('#progres').hidden = false; $('#offre-t').textContent = 'Préparation…'; }
  const c = ctx; try { await Promise.all([preparer(), module()]); } catch { return; }
  if (c !== ctx) return;
  actif = ecoute = true; alerte(''); $('#moisson').hidden = true; w.postMessage({type: 'debut', oubli: false}); etat(); garderAllume(); $('nav [data-vue=parler]').classList.add('direct');
  try { await brancher(); } catch (e) { arreter(); alerte(e.name === 'NotAllowedError' ? 'Le micro est bloqué. Autorisez-le dans les réglages du navigateur.' : 'Aucun micro disponible.'); }
}
/* ---------- mots à mieux reconnaître : la liste de l'utilisateur et les prénoms des voix ---------- */
function listeMots() { return [...new Set([...$('#lexique').value.split(/[,;\n]+/), ...Object.values(noms), ...profils.map(p => p.nom)].map(x => x.trim()).filter(x => x.length > 2))].slice(0, 150); }
function envoyerMots() { const l = listeMots(); natif?.lexique(JSON.stringify(l)); if (w && etape === 'pret') w.postMessage({type: 'lexique', l}); }
$('#lexique').value = lire('lexique', '');
$('#lexique').oninput = () => { ecrire('lexique', $('#lexique').value); envoyerMots(); };

let connu = false; enCache().then(c => { connu = c; });

listeVoix();
const blocCoupe = el('div'); blocCoupe.style.marginTop = '36px'; blocCoupe.innerHTML = `<h1>Interruptions</h1><label class="regle"><input type="checkbox" id="coupe-o"><span>Ignorer les interruptions courtes<small>Quand quelqu’un coupe la parole pour quelques mots, la phrase continue sans lui. Touchez ··· pour lire ce qu’il a dit. Les alertes comme « attention » restent toujours affichées.</small></span></label>`;
blocVoix.after(blocCoupe); $('#coupe-o').checked = ignorer; $('#coupe-o').onchange = e => { ignorer = e.target.checked; ecrire('coupures', ignorer); repeindre(); };
