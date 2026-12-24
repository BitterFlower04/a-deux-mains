/* Travailleur d'écoute : reçoit le son, renvoie les phrases avec la voix de chaque mot. */
import {Trames, Transcripteur, Voix, attribuer, empreinte, resumer} from './moteur.js?v=9';
const CACHE = 'adm-modeles-1', F = {enc: ['modeles/fr-encoder.onnx', 70092599], dec: ['modeles/fr-decoder.onnx', 617488], joi: ['modeles/fr-joiner.onnx', 336817], tok: ['modeles/fr-tokens.txt', 5415], voix: ['modeles/voix.onnx', 29281675]};
let ort, M = null, tr, tx, vx, file = [], occupe = false, recu = 0, id = 0, avant = [], decal = 0, voixActive = true, finir = null, envoi = '', lexique = [], vus = [], prochain = 0, coutBloc = 0, coutVu = 0, profils = [], retenir = new Set(), apprend = false, vieux = null;
const total = Object.values(F).reduce((a, f) => a + f[1], 0);
async function charger(ORT) {
  const cache = await caches.open(CACHE).catch(() => null), B = {}; let fait = 0;
  for (const k in F) {
    const u = new URL(F[k][0], location.href).href; let r = await cache?.match(u);
    if (!r) {
      const n = await fetch(u); if (!n.ok) throw new Error('modele ' + n.status);
      const l = n.body.getReader(), b = []; let q = 0; for (;;) { const {done, value} = await l.read(); if (done) break; b.push(value); q += value.length; postMessage({type: 'progres', p: (fait + q) / total}); }
      r = new Response(new Blob(b)); await cache?.put(u, r.clone()).catch(() => {});
    }
    B[k] = await r.arrayBuffer(); fait += F[k][1]; postMessage({type: 'progres', p: fait / total});
  }
  postMessage({type: 'prepare'});
  ort = await import(ORT + 'ort.wasm.bundle.min.mjs'); ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = ORT;
  const s = x => ort.InferenceSession.create(x, {executionProviders: ['wasm']});
  M = {enc: await s(B.enc), dec: await s(B.dec), joi: await s(B.joi), voix: await s(B.voix)};
  M.tok = Object.fromEntries(new TextDecoder().decode(B.tok).trim().split('\n').map(l => { const i = l.lastIndexOf(' '); return [l.slice(i + 1), l.slice(0, i)]; }));
  neuf(true); postMessage({type: 'pret'});
}
function neuf(oubli) { tr = new Trames(); tx = new Transcripteur(ort, M.enc, M.dec, M.joi, M.tok, lexique); vus = []; prochain = 0; const l = vx?.locs; vx = new Voix((t, a, n) => empreinte(ort, M.voix, t, a, n)); if (!oubli && l) vx.locs = l; else retenir.clear(); vx.connue = (v, p) => postMessage({type: 'connue', v, p}); vx.enregistrees(profils); file = []; recu = 0; avant = []; envoi = ''; }
function apprentissage() {
  if (!vx?.collecte) vieux = vx;
  tr = new Trames(); vx = new Voix((t, a, n) => empreinte(ort, M.voix, t, a, n), {pas: 40}); file = []; vx.collecte = []; apprend = true;
  vx.recolte = n => { postMessage({type: 'apprend', p: Math.min(1, n / 30)}); if (n >= 30 && apprend) { apprend = false; postMessage({type: 'empreinte', v: -1, ...resumer(vx.collecte)}); } };
}
const surVoix = () => { for (const v of retenir) { const l = vx?.locs[v]; if (l?.n >= 20) { retenir.delete(v); postMessage({type: 'empreinte', v, e: Array.from(l.c, x => Math.round(x * 1e4)), net: 1}); } } };
function publier(fini) {
  const w = fini ? tx.mots : vus, v = attribuer(w, vx), l = w.map((m, i) => [m.m, v[i], +m.t.toFixed(2), +m.f.toFixed(2)]), cle = id + JSON.stringify(l) + fini;
  if (l.length && cle !== envoi) { envoi = cle; postMessage({type: 'phrase', id, mots: l, fini}); }
  if (fini && l.length) { avant.push({id, mots: tx.mots, cle: JSON.stringify(v)}); if (avant.length > 3) avant.shift(); id++; tx.phrase(); }
  if (fini) vus = [];
}
function revoir() { for (const p of avant) { const v = attribuer(p.mots, vx), c = JSON.stringify(v); if (c !== p.cle) { p.cle = c; postMessage({type: 'phrase', id: p.id, mots: p.mots.map((m, i) => [m.m, v[i], +m.t.toFixed(2), +m.f.toFixed(2)]), fini: true}); } } }
async function tourner() {
  if (occupe || !M) return; occupe = true;
  try {
    while (file.length || finir) {
      if (file.length) { const lot = file; file = []; for (const x of lot) tr.ajouter(x); if (vx.collecte) { while (apprend && await vx.avancer(tr)); continue; } } else if (finir) { tr.ajouter(new Float32Array(16000 * 2.6)); }
      const retard = (recu - tx.pos * 160) / 16000; if (retard > 6 && voixActive) { voixActive = false; postMessage({type: 'lent', grave: false}); } if (retard > 20) { postMessage({type: 'lent', grave: true}); file = []; break; }
      let bouge = false; if (voixActive) while (await vx.avancer(tr)) bouge = true;
      for (;;) { const t0 = performance.now(); if (!await tx.avancer(tr)) break; coutBloc = coutBloc ? coutBloc * .7 + (performance.now() - t0) * .3 : performance.now() - t0; vus = tx.mots; prochain = 0; const n = tx.mots.length; publier(n && (tx.silence > 1.1 || (n > 28 && /[.!?…]$/.test(tx.mots.at(-1).m)) || n > 60)); }
      const dispo = tr.fin - tx.pos, part = Math.min(.45, .8 - coutBloc / 1280 - (voixActive ? .22 : 0)); // temps de calcul encore libre
      if (!finir && !file.length && part > .06 && dispo >= Math.max(34, prochain)) {
        const t0 = performance.now(), m = await tx.apercu(tr), c = performance.now() - t0; coutVu = coutVu ? coutVu * .7 + c * .3 : c; prochain = dispo + Math.max(24, coutVu / 10 / part);
        if (m?.length) { vus = m; publier(false); }
      }
      if (bouge) { if (retenir.size) surVoix(); if (vus.length) publier(false); revoir(); }
      if (finir && !file.length) { publier(true); finir(); finir = null; }
    }
  } catch (e) { postMessage({type: 'erreur', m: String(e)}); }
  occupe = false;
}
onmessage = async ({data: d}) => {
  if (d.type === 'charger') { try { await charger(d.ort); } catch (e) { postMessage({type: 'erreur', m: String(e)}); } }
  else if (d.type === 'son') { recu += d.x.length; file.push(d.x); tourner(); }
  else if (d.type === 'lexique') { lexique = d.l; tx?.lexique(d.l); }
  else if (d.type === 'profils') { profils = d.l; if (vx && !vx.collecte) vx.enregistrees(profils); }
  else if (d.type === 'retenir') { retenir.add(d.v); if (vx) surVoix(); }
  else if (d.type === 'detacher') { const l = vx?.locs[d.v]; if (l) l.profil = '!'; }
  else if (d.type === 'apprendre') apprentissage();
  else if (d.type === 'annuler') { apprend = false; file = []; }
  else if (d.type === 'debut') { apprend = false; if (vx?.collecte) vx = vieux; neuf(d.oubli); voixActive = true; }
  else if (d.type === 'fin') { finir = () => postMessage({type: 'fini'}); tourner(); }
};
