/* Moteur d'écoute, entièrement sur l'appareil : transcription en continu (Kroko, zipformer) et empreinte de voix (CAM++). */
const SR = 16000, FEN = 400, PAS = 160, NFFT = 512, MEL = 80;

/* ---------- fbank façon Kaldi (povey, préaccentuation 0,97, 80 bandes, 20-7600 Hz) ---------- */
const fenetre = Float64Array.from({length: FEN}, (_, i) => Math.pow(.5 - .5 * Math.cos(2 * Math.PI * i / (FEN - 1)), .85));
const melde = f => 1127 * Math.log(1 + f / 700);
const bandes = (() => {
  const a = melde(20), d = (melde(SR / 2 - 400) - a) / (MEL + 1), b = [];
  for (let m = 0; m < MEL; m++) {
    const g = a + m * d, c = g + d, h = c + d; let deb = -1; const w = [];
    for (let k = 0; k < NFFT / 2; k++) { const x = melde(k * SR / NFFT); if (x > g && x < h) { if (deb < 0) deb = k; w.push(x <= c ? (x - g) / d : (h - x) / d); } }
    b.push([deb, Float64Array.from(w)]);
  }
  return b;
})();
const cosT = Float64Array.from({length: NFFT / 2}, (_, i) => Math.cos(2 * Math.PI * i / NFFT)), sinT = Float64Array.from({length: NFFT / 2}, (_, i) => Math.sin(2 * Math.PI * i / NFFT));
const inv = Uint16Array.from({length: NFFT}, (_, i) => { let r = 0; for (let b = 0; b < 9; b++) r |= (i >> b & 1) << (8 - b); return r; });
const re = new Float64Array(NFFT), im = new Float64Array(NFFT), tr = new Float64Array(FEN);
function trame(lire, out, o) {
  let m = 0; for (let i = 0; i < FEN; i++) m += tr[i] = lire(i); m /= FEN;
  for (let i = 0; i < FEN; i++) tr[i] -= m;
  for (let i = FEN - 1; i > 0; i--) tr[i] -= .97 * tr[i - 1]; tr[0] -= .97 * tr[0];
  re.fill(0); im.fill(0); for (let i = 0; i < FEN; i++) re[inv[i]] = tr[i] * fenetre[i];
  for (let s = 2; s <= NFFT; s <<= 1) { const h = s >> 1, q = NFFT / s; for (let i = 0; i < NFFT; i += s) for (let j = 0; j < h; j++) { const c = cosT[j * q], n = -sinT[j * q], a = i + j, b = a + h, x = re[b] * c - im[b] * n, y = re[b] * n + im[b] * c; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y; } }
  for (let b = 0; b < MEL; b++) { const [k, w] = bandes[b]; let e = 0; for (let i = 0; i < w.length; i++) e += w[i] * (re[k + i] ** 2 + im[k + i] ** 2); out[o + b] = Math.log(Math.max(e, 1.1920929e-7)); }
}
/** Trames calculées au fil de l'eau ; la trame i est centrée sur (i + 0,5) x 10 ms. */
export class Trames {
  constructor() { this.son = new Float32Array(SR * 8); this.n = 0; this.base = 0; this.f = []; this.debut = 0; }
  ajouter(x) {
    if (this.n - this.base + x.length > this.son.length) { const garde = SR * 2, d = this.n - garde - this.base; this.son.copyWithin(0, d, this.n - this.base); this.base += d; }
    this.son.set(x, this.n - this.base); this.n += x.length;
    for (;;) {
      const i = this.debut + this.f.length, d = i * PAS + PAS / 2 - FEN / 2; if (d + FEN > this.n) break;
      const v = new Float32Array(MEL); trame(k => { const p = d + k; return this.son[(p < 0 ? -p - 1 : p) - this.base]; }, v, 0); this.f.push(v);
    }
    if (this.f.length > 1500) { this.f.splice(0, 700); this.debut += 700; }
  }
  get fin() { return this.debut + this.f.length; }
  bloc(a, n) { const o = new Float32Array(n * MEL); for (let i = 0; i < n; i++) o.set(this.f[a - this.debut + i], i * MEL); return o; }
}

/* ---------- transcription ---------- */
const plat = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/œ/g, 'oe').replace(/’/g, "'");
/** Lexique personnel : favorise les prénoms et mots donnés par l'utilisateur pendant la recherche. */
class Lexique {
  constructor(l, force = 1.2) { this.force = force; this.mots = new Map(); for (const m of l) { const k = plat(m.trim()); if (k.length > 2) this.mots.set(k, m.trim()); } this.debuts = new Set(); for (const k of this.mots.keys()) for (let i = 1; i <= k.length; i++) this.debuts.add(k.slice(0, i)); }
  /** e = {p: début de mot en cours, g: bonus accordé et non encore acquis} -> nouvel état et variation de score */
  suivre(e, piece) {
    let {p, g} = e, d = 0; const neuf = piece.startsWith('▁'), t = plat(piece.replace(/▁/g, ''));
    if (neuf) { if (p && !this.mots.has(p)) { const q = p + ' '; if (this.debuts.has(q + t.slice(0, 1))) p = q; else { d -= g; g = 0; p = ''; } } else if (p) { g = 0; p = ''; } }
    else if (p === null) return {e: {p: null, g: 0}, d: 0};
    if (/^[^\p{L}]*$/u.test(t) && t !== "'") { if (p && !this.mots.has(p)) { d -= g; } return {e: {p: neuf ? '' : p, g: 0}, d}; }
    const q = (p || '') + t; if (this.debuts.has(q)) { const x = this.force * (1 + .12 * t.length); return {e: {p: q, g: g + x}, d: d + x}; }
    if (/'$/.test(t)) return {e: {p: '', g: 0}, d: d - g};
    return {e: {p: null, g: 0}, d: d - g};
  }
  graphie(m) { const r = m.match(/^(.*?)([^\p{L}]*)$/u), i = r[1].lastIndexOf("'") + 1 || r[1].lastIndexOf('’') + 1, v = this.mots.get(plat(r[1].slice(i))); return v ? r[1].slice(0, i) + v + r[2] : m; }
}
const T = 141, CH = 128, LARGE = 4;
export class Transcripteur {
  constructor(ort, enc, dec, joi, tokens, lexique = []) { Object.assign(this, {ort, enc, dec, joi}); this.tokens = tokens; this.pos = 0; this.cache = new Map(); this.lexique(lexique); this.vider(); }
  lexique(l) { this.lex = l.length ? new Lexique(l) : null; }
  vider() {
    const {Tensor} = this.ort; this.etats = {};
    for (const m of this.enc.inputMetadata) { if (m.name === 'x') continue; const d = m.shape.map(s => typeof s === 'number' && s > 0 ? s : 1), n = d.reduce((a, b) => a * b, 1); this.etats[m.name] = new Tensor(m.type, m.type === 'int64' ? new BigInt64Array(n) : new Float32Array(n), d); }
    this.phrase();
  }
  phrase() { this.pistes = [{c: this.pistes?.[0]?.c ?? [-1, 0], s: 0, h: null, l: {p: '', g: 0}, k: ''}]; this.mots = []; this.dernier = this.pos; }
  async contexte(c) {
    const k = c[0] + ',' + c[1]; let r = this.cache.get(k);
    if (!r) { r = (await this.dec.run({y: new this.ort.Tensor('int64', BigInt64Array.from(c.map(BigInt)), [1, 2])})).decoder_out.data.slice(); if (this.cache.size > 3000) this.cache.clear(); this.cache.set(k, r); }
    return r;
  }
  async encoder(x) {
    const r = await this.enc.run({x: new this.ort.Tensor('float32', x, [1, T, MEL]), ...this.etats}), e = {}; for (const k in this.etats) e[k] = r['new_' + k];
    return {e: r.encoder_out, etats: e};
  }
  /** Recherche en faisceau sur les n premières sorties. */
  async chercher(pistes, e, n, tours) {
    const {Tensor} = this.ort, [, tot, d] = e.dims;
    for (let i = 0; i < n; i++) {
      const N = pistes.length, E = new Float32Array(N * d), D = new Float32Array(N * d), f = e.data.subarray(i * d, (i + 1) * d);
      for (let j = 0; j < N; j++) { E.set(f, j * d); D.set(await this.contexte(pistes[j].c), j * d); }
      const l = (await this.joi.run({encoder_out: new Tensor('float32', E, [N, d]), decoder_out: new Tensor('float32', D, [N, d])})).logit.data, V = l.length / N, cand = [];
      for (let j = 0; j < N; j++) {
        let m = -Infinity, z = 0; const o = j * V; for (let y = 0; y < V; y++) if (l[o + y] > m) m = l[o + y]; for (let y = 0; y < V; y++) z += Math.exp(l[o + y] - m); z = m + Math.log(z);
        for (let y = 0; y < V; y++) { const p = l[o + y] - z; if (y && p < -7) continue; const q = pistes[j]; if (y === 0 || this.tokens[y] === '<unk>') { cand.push({c: q.c, s: q.s + p, h: q.h, l: q.l, k: q.k}); continue; }
          let b = 0, x = q.l; if (this.lex) { const r = this.lex.suivre(q.l, this.tokens[y]); b = r.d; x = r.e; }
          cand.push({c: [q.c[1], y], s: q.s + p + b, h: {y, t: (tours + i * CH / tot) / 100, av: q.h}, l: x, k: q.k + ',' + y}); }
      }
      const u = new Map(); for (const c of cand) { const a = u.get(c.k); if (!a) u.set(c.k, c); else { const g = Math.max(a.s, c.s), s = g + Math.log1p(Math.exp(-Math.abs(a.s - c.s))); if (c.s > a.s) u.set(c.k, {...c, s}); else a.s = s; } }
      pistes = [...u.values()].sort((a, b) => b.s - a.s).slice(0, LARGE);
    }
    return pistes;
  }
  lire(p) {
    const l = []; for (let h = p.h; h; h = h.av) l.push(h); const m = [];
    for (const {y, t} of l.reverse()) { let s = this.tokens[y]; const neuf = s.startsWith('▁'); s = s.replace(/▁/g, ''); if (neuf || !m.length) m.push({m: s, t, f: t}); else { const x = m.at(-1); x.m += s; x.f = t; } }
    if (this.lex) for (const x of m) x.m = this.lex.graphie(x.m); return m.filter(x => x.m);
  }
  /** Avance d'un bloc de 1,28 s si les trames sont prêtes. */
  async avancer(tr) {
    if (tr.fin < this.pos + T) return false;
    const {e, etats} = await this.encoder(tr.bloc(this.pos, T)); this.etats = etats;
    this.pistes = await this.chercher(this.pistes, e, e.dims[1], this.pos); this.mots = this.lire(this.pistes[0]);
    if (this.mots.length) this.dernier = Math.max(this.dernier, this.mots.at(-1).f * 100); else this.dernier = Math.max(this.dernier, this.pos - 1000);
    this.pos += CH; return true;
  }
  /** Aperçu immédiat du bloc en cours, sans rien valider : le texte s'affiche avant la fin du bloc puis se corrige. */
  async apercu(tr) {
    const n = Math.min(T, tr.fin - this.pos); if (n < 34) return null;
    const x = new Float32Array(T * MEL).fill(-13); x.set(tr.bloc(this.pos, n)); // la suite est remplacée par du silence
    const {e} = await this.encoder(x), k = Math.min(e.dims[1], Math.floor((n - 6) / CH * e.dims[1]));
    return this.lire((await this.chercher(this.pistes, e, k, this.pos))[0]);
  }
  get silence() { return (this.pos - this.dernier) / 100; }
}

/* ---------- voix ---------- */
export async function empreinte(ort, mod, tr, a, n) {
  const x = tr.bloc(a, n); for (let b = 0; b < MEL; b++) { let m = 0; for (let i = 0; i < n; i++) m += x[i * MEL + b]; m /= n; for (let i = 0; i < n; i++) x[i * MEL + b] -= m; }
  const e = Object.values(await mod.run({[mod.inputNames[0]]: new ort.Tensor('float32', x, [1, n, MEL])}))[0].data; let q = 0; for (const v of e) q += v * v; q = Math.sqrt(q); return Float32Array.from(e, v => v / q);
}

/** Suit qui parle : une empreinte toutes les 0,4 s sur 1,3 s de parole, comparée aux voix déjà entendues. */
export class Voix {
  constructor(calc, o = {}) { this.calc = calc; this.o = {fen: 130, pas: 40, meme: .45, neuf: .34, max: 6, ...o}; this.profils = []; this.collecte = null; this.connue = () => {}; this.recolte = () => {}; this.vider(); }
  vider() { this.locs = []; this.points = []; this.pos = 0; this.doute = []; this.bruit = null; }
  parole(tr, a, n) { // part de trames nettement au-dessus du bruit de fond
    let c = 0; const f = i => { const v = tr.f[i - tr.debut]; let s = 0; for (let b = 5; b < 60; b++) s += v[b]; return s / 55; };
    const l = Array.from({length: n}, (_, i) => f(a + i)), bas = [...l].sort((x, y) => x - y)[Math.floor(n * .1)];
    this.bruit = this.bruit === null ? bas : bas < this.bruit ? bas * .5 + this.bruit * .5 : this.bruit + Math.min(.05, bas - this.bruit);
    for (const x of l) if (x > this.bruit + 2.2) c++; return c / n;
  }
  async avancer(tr) {
    const {fen, pas} = this.o; if (tr.fin < this.pos + fen) return false;
    if (this.pos < tr.debut) this.pos = tr.debut;
    const a = this.pos, t = (a + fen / 2) / 100; this.pos += pas;
    if (this.parole(tr, a, fen) < .45) { this.doute = []; return true; }
    const d0 = performance.now(), e = await this.calc(tr, a, fen);
    if (this.collecte) { this.collecte.push(e); this.recolte(this.collecte.length); return true; }
    this.cout = (this.cout ?? performance.now() - d0) * .8 + (performance.now() - d0) * .2; this.o.pas = Math.min(110, Math.max(40, Math.round(this.cout / 10 / .22))); // au plus 22 % du temps de calcul
    this.points.push({t, v: this.classer(e, t)}); if (this.points.length > 2000) this.points.splice(0, 500); return true;
  }
  classer(e, t) {
    const n = this.locs.map(l => this.cos(e, l.c)), k = n.indexOf(Math.max(...n)), s = k < 0 ? -1 : n[k];
    const libre = Math.max(0, ...this.profils.filter(p => !this.locs.some(l => l.profil === p.id)).map(p => this.proche(e, p))); // ressemble plus à une voix enregistrée pas encore entendue
    const autre = libre >= .5 && libre > s + .05 && this.locs.length < this.o.max;
    if (s >= this.o.meme && !autre) { this.apprendre(this.locs[k], e); this.identifier(k); this.doute = []; return k; }
    if ((s < this.o.neuf || autre) && this.locs.length < this.o.max) { // voix inconnue : confirmée par deux fenêtres semblables et espacées
      const d = this.doute.find(x => t - x.t >= .75 && t - x.t < 2.5 && this.cos(x.e, e) > this.o.meme);
      if (d || !this.locs.length) { const l = {s: Float32Array.from(e), c: e, n: 1}; if (d) this.apprendre(l, d.e); this.locs.push(l); const v = this.locs.length - 1; if (d) for (const p of this.points) if (p.t >= d.t && p.v === null) p.v = v; this.doute = []; return v; }
      this.doute.push({e, t}); return null;
    }
    return k >= 0 && s > (this.o.meme + this.o.neuf) / 2 ? k : null;
  }
  /** Une voix suivie est-elle une voix enregistrée ? Décidé sur la moyenne de plusieurs fenêtres, avec un net écart sur la deuxième. */
  identifier(k) {
    const l = this.locs[k]; if (l.n < 4 || l.profil === '!') return; // « ! » : la personne a corrigé le nom elle-même
    if (l.profil) { if (l.n === 20 && this.proche(l.c, this.profils.find(p => p.id === l.profil)) < .48) { l.profil = null; this.connue(k, null); } return; }
    const q = this.profils.map(p => [this.proche(l.c, p), p.id]).sort((x, y) => y[0] - x[0]);
    if (q.length && q[0][0] >= (l.n < 8 ? .6 : .55) && q[0][0] - (q[1]?.[0] ?? 0) >= .07) { l.profil = q[0][1]; this.connue(k, l.profil); }
  }
  mesures(v, a, b) { let n = 0; for (let i = this.points.length - 1; i >= 0 && this.points[i].t > a - .4; i--) if (this.points[i].v === v && this.points[i].t < b + .4) n++; return n; }
  proche(c, p) { return p ? Math.max(...p.es.map(e => this.cos(c, e))) : 0; }
  enregistrees(l) { this.profils = l.map(p => ({id: p.id, es: p.es.map(unite)})); this.locs.forEach((x, k) => { if (x.profil && x.profil !== '!' && !l.some(p => p.id === x.profil)) x.profil = null; this.identifier(k); }); }
  cos(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
  apprendre(l, e) { const p = Math.max(.04, 1 / (l.n + 1)); let q = 0; for (let i = 0; i < e.length; i++) { l.s[i] = l.s[i] * (1 - p) + e[i] * p; q += l.s[i] ** 2; } q = Math.sqrt(q); l.c = l.s.map(v => v / q); l.n++; }
  /** Voix la plus probable entre deux instants (secondes). */
  qui(a, b) { const c = {}; for (const p of this.points) if (p.v !== null && p.t > a - .8 && p.t < b + .8) { const w = 1 / (1 + 3 * Math.max(0, a - p.t, p.t - b)); c[p.v] = (c[p.v] || 0) + w; } const k = Object.keys(c).sort((x, y) => c[y] - c[x])[0]; return k === undefined ? null : +k; }
}
const unite = v => { let q = 0; for (const x of v) q += x * x; q = Math.sqrt(q) || 1; return Float32Array.from(v, x => x / q); };
/** Résume des fenêtres en une empreinte (entiers, pour la garder facilement). Les fenêtres qui détonnent sont écartées. */
export function resumer(f) {
  const moy = l => { const m = new Float32Array(l[0].length); for (const e of l) for (let i = 0; i < m.length; i++) m[i] += e[i]; return unite(m); }, cos = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  let m = moy(f); const g = f.filter(e => cos(e, m) > .5); if (g.length) m = moy(g); return {e: Array.from(m, x => Math.round(x * 1e4)), net: g.length / f.length};
}
/** Attribue une voix à chaque mot, puis lisse : un changement se fait de préférence en fin de phrase. */
export function attribuer(mots, voix) {
  const v = mots.map(m => voix.qui(m.t, m.f + .25)); for (let i = 1; i < v.length; i++) v[i] ??= v[i - 1]; for (let i = v.length - 2; i >= 0; i--) v[i] ??= v[i + 1];
  // Interruption : quelques mots d'une autre voix, encadrés par la même personne et confirmés par au moins deux mesures. Le lissage ne doit pas les effacer.
  const garde = new Set(); for (let i = 1; i < v.length - 1;) { let j = i; while (j + 1 < v.length && v[j + 1] === v[i]) j++;
    if (v[i] !== null && v[i] !== v[i - 1] && j < v.length - 1 && v[j + 1] === v[i - 1] && j - i < 12 && voix.mesures(v[i], mots[i].t, mots[j].f) >= 2) for (let k = i; k <= j; k++) garde.add(k); i = j + 1; }
  const g = []; let a = 0; for (let i = 0; i < mots.length; i++) if (/[.!?…]$/.test(mots[i].m) || i === mots.length - 1 || mots[i + 1].t - mots[i].f > .7) { g.push([a, i + 1]); a = i + 1; }
  for (const [x, y] of g) { const c = {}; let n = 0; for (let i = x; i < y; i++) if (!garde.has(i)) n++; for (let i = x; i < y; i++) if (v[i] !== null && !garde.has(i)) c[v[i]] = (c[v[i]] || 0) + 1; const o = Object.entries(c).sort((p, q) => q[1] - p[1]); if (o.length && o[0][1] >= .7 * n) { for (let i = x; i < y; i++) if (!garde.has(i)) v[i] = +o[0][0]; } else for (let i = x + 1; i < y - 1; i++) if (!garde.has(i) && v[i - 1] === v[i + 1]) v[i] = v[i - 1]; }
  return v;
}
