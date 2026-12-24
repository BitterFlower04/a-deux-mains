/** Repère les interruptions : quelques mots d'une autre voix au milieu d'une phrase que la première personne continue.
 *  blocs : [{mots: [[mot, voix, début, fin]…], fini}], dans l'ordre. voixDe : voix finale après fusion.
 *  Rend, pour chaque bloc, un tableau aligné sur ses mots : null, ou la voix de la personne interrompue si le mot est à ignorer. */
const URGENT = /^(attention|stop|arr[êe]tez?|aide|aidez|aider|secours|danger|feu|a[ïi]e|vite|urgent|urgence|malaise|tombe|tombé|ambulance|pompiers)$/i;
const FIN = /[.!?…]["»)]*$/;
export function interruptions(blocs, voixDe = v => v) {
  const l = [], res = blocs.map(b => b.mots.map(() => null));
  blocs.forEach((b, i) => b.mots.forEach((m, k) => l.push({m: m[0], v: voixDe(m[1]), t: m[2], f: m[3], b: i, k, fini: b.fini})));
  if (l.some(x => x.t === undefined)) return res; // ancienne version de l'appli, sans les heures
  const g = []; for (const x of l) { const d = g.at(-1); if (d && d.v === x.v) d.l.push(x); else g.push({v: x.v, l: [x]}); }
  const ponctue = blocs.some(b => b.fini && b.mots.some(m => /[.!?…,]$/.test(m[0])));
  for (let i = 1; i < g.length - 1; i++) {
    const a = g[i - 1], b = g[i], c = g[i + 1]; if (a.v === null || b.v === null || a.v !== c.v || a.ignore) continue;
    const da = a.l.at(-1), b0 = b.l[0], b1 = b.l.at(-1), c0 = c.l[0];
    if (b.l.length > 8 || b1.f - b0.t > 3.5) continue;               // plus qu'une interruption : une vraie prise de parole
    if (b.l.some(x => URGENT.test(x.m.replace(/[^\p{L}]/gu, '')))) continue; // jamais cacher une alerte
    if (a.l.length < 3 && !g[i - 2]?.ignore || c.l.length < 2) continue; // la première personne parlait déjà, et elle a vraiment repris
    if (FIN.test(da.m)) continue;                                    // sa phrase était finie : c'est une réponse
    const sur = ponctue && da.fini && b1.fini, max = sur ? 1.2 : .45; // sans ponctuation sûre, il faut un enchaînement serré
    if (b0.t - da.f > max || c0.t - b1.f > max) continue;
    b.ignore = true; for (const x of b.l) res[x.b][x.k] = a.v;
    // a, b, c ne font plus qu'un : la suite peut être interrompue à son tour
    c.l = [...a.l, ...c.l];
  }
  return res;
}
