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
export class Transcripteur {
  constructor(ort, enc, dec, joi, tokens) { Object.assign(this, {ort, enc, dec, joi, tokens}); this.pos = 0; this.vider(); }
  vider() {
    const {Tensor} = this.ort; this.etats = {};
    for (const m of this.enc.inputMetadata) { if (m.name === 'x') continue; const d = m.shape.map(s => typeof s === 'number' && s > 0 ? s : 1), n = d.reduce((a, b) => a * b, 1); this.etats[m.name] = new Tensor(m.type, m.type === 'int64' ? new BigInt64Array(n) : new Float32Array(n), d); }
    this.phrase();
  }
  phrase() { this.hyp = [-1, 0]; this.sortie = null; this.mots = []; this.dernier = this.pos; }
  async decodeur() { const c = this.hyp.slice(-2).map(BigInt); this.sortie = (await this.dec.run({y: new this.ort.Tensor('int64', BigInt64Array.from(c), [1, 2])})).decoder_out; }
  /** Avance d'un bloc de 1,28 s si les trames sont prêtes. */
  async avancer(tr) {
    const T = 141, CH = 128; if (tr.fin < this.pos + T) return false;
    const {Tensor} = this.ort, r = await this.enc.run({x: new Tensor('float32', tr.bloc(this.pos, T), [1, T, MEL]), ...this.etats});
    for (const k in this.etats) this.etats[k] = r['new_' + k];
    const e = r.encoder_out, [, n, d] = e.dims; if (!this.sortie) await this.decodeur();
    for (let i = 0; i < n; i++) {
      const l = (await this.joi.run({encoder_out: new Tensor('float32', e.data.slice(i * d, (i + 1) * d), [1, d]), decoder_out: this.sortie})).logit.data;
      let y = 0; for (let k = 1; k < l.length; k++) if (l[k] > l[y]) y = k;
      if (y !== 0 && this.tokens[y] !== '<unk>') { this.hyp.push(y); const t = (this.pos + i * CH / n) / 100; this.ecrire(this.tokens[y], t); this.dernier = this.pos + i * CH / n; await this.decodeur(); }
    }
    this.pos += CH; return true;
  }
  ecrire(s, t) { const neuf = s.startsWith('▁'); s = s.replace(/▁/g, ''); if (neuf || !this.mots.length) this.mots.push({m: s, t, f: t}); else { const x = this.mots.at(-1); x.m += s; x.f = t; } }
  get silence() { return (this.pos - this.dernier) / 100; }
}

/* ---------- voix ---------- */
export async function empreinte(ort, mod, tr, a, n) {
  const x = tr.bloc(a, n); for (let b = 0; b < MEL; b++) { let m = 0; for (let i = 0; i < n; i++) m += x[i * MEL + b]; m /= n; for (let i = 0; i < n; i++) x[i * MEL + b] -= m; }
  const e = Object.values(await mod.run({[mod.inputNames[0]]: new ort.Tensor('float32', x, [1, n, MEL])}))[0].data; let q = 0; for (const v of e) q += v * v; q = Math.sqrt(q); return Float32Array.from(e, v => v / q);
}

/** Suit qui parle : une empreinte toutes les 0,4 s sur 1,3 s de parole, comparée aux voix déjà entendues. */
export class Voix {
  constructor(calc, o = {}) { this.calc = calc; this.o = {fen: 130, pas: 40, meme: .45, neuf: .34, max: 6, ...o}; this.vider(); }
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
    this.cout = (this.cout ?? performance.now() - d0) * .8 + (performance.now() - d0) * .2; this.o.pas = Math.min(110, Math.max(40, Math.round(this.cout / 10 / .22))); // au plus 22 % du temps de calcul
    this.points.push({t, v: this.classer(e, t)}); if (this.points.length > 2000) this.points.splice(0, 500); return true;
  }
  classer(e, t) {
    const n = this.locs.map(l => this.cos(e, l.c)), k = n.indexOf(Math.max(...n)), s = k < 0 ? -1 : n[k];
    if (s >= this.o.meme) { this.apprendre(this.locs[k], e); this.doute = []; return k; }
    if (s < this.o.neuf && this.locs.length < this.o.max) { // voix inconnue : confirmée par deux fenêtres semblables et espacées
      const d = this.doute.find(x => t - x.t >= .75 && t - x.t < 2.5 && this.cos(x.e, e) > this.o.meme);
      if (d || !this.locs.length) { const l = {s: Float32Array.from(e), c: e, n: 1}; if (d) this.apprendre(l, d.e); this.locs.push(l); const v = this.locs.length - 1; if (d) for (const p of this.points) if (p.t >= d.t && p.v === null) p.v = v; this.doute = []; return v; }
      this.doute.push({e, t}); return null;
    }
    return k >= 0 && s > (this.o.meme + this.o.neuf) / 2 ? k : null;
  }
  cos(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }
  apprendre(l, e) { const p = Math.max(.04, 1 / (l.n + 1)); let q = 0; for (let i = 0; i < e.length; i++) { l.s[i] = l.s[i] * (1 - p) + e[i] * p; q += l.s[i] ** 2; } q = Math.sqrt(q); l.c = l.s.map(v => v / q); l.n++; }
  /** Voix la plus probable entre deux instants (secondes). */
  qui(a, b) { const c = {}; for (const p of this.points) if (p.v !== null && p.t > a - .8 && p.t < b + .8) { const w = 1 / (1 + 3 * Math.max(0, a - p.t, p.t - b)); c[p.v] = (c[p.v] || 0) + w; } const k = Object.keys(c).sort((x, y) => c[y] - c[x])[0]; return k === undefined ? null : +k; }
}
/** Attribue une voix à chaque mot, puis lisse : un changement se fait de préférence en fin de phrase. */
export function attribuer(mots, voix) {
  const v = mots.map(m => voix.qui(m.t, m.f + .25)); for (let i = 1; i < v.length; i++) v[i] ??= v[i - 1]; for (let i = v.length - 2; i >= 0; i--) v[i] ??= v[i + 1];
  const g = []; let a = 0; for (let i = 0; i < mots.length; i++) if (/[.!?…]$/.test(mots[i].m) || i === mots.length - 1 || mots[i + 1].t - mots[i].f > .7) { g.push([a, i + 1]); a = i + 1; }
  for (const [x, y] of g) { const c = {}; for (let i = x; i < y; i++) if (v[i] !== null) c[v[i]] = (c[v[i]] || 0) + 1; const o = Object.entries(c).sort((p, q) => q[1] - p[1]); if (o.length && o[0][1] >= .7 * (y - x)) for (let i = x; i < y; i++) v[i] = +o[0][0]; else for (let i = x + 1; i < y - 1; i++) if (v[i - 1] === v[i + 1]) v[i] = v[i - 1]; }
  return v;
}
