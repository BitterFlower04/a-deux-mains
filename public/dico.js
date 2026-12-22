/* Dictionnaire vidéo LSF intégré. Vidéos : Laura Jauvert, montage Édouard Lopez, CC BY 3.0, Wikimedia Commons. */
const dico = new Map(); // mot affiché -> fichier
const SANS = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/œ/g, 'oe');
const alias = {travail: 'travailler', soeur: 'sœur', soeurs: 'sœur', 'sœurs': 'sœur', frères: 'frère', 'ça': null, 'où': 'où', content: 'content', contente: 'content', fatiguée: 'fatigué', aime: null, amie: 'ami', maisons: 'maison', voitures: 'voiture', professeur: null, fini: 'terminer', achète: 'acheter', acheté: 'acheter', travaillé: 'travailler', écris: 'écrire', pars: 'partir', part: 'partir', grande: 'grand', belle: 'beau', bonne: 'bon', importante: 'important', sourde: 'sourd', sourds: 'sourd', entendante: 'entendant', entendants: 'entendant'};
export const film = m => dico.get(m);
export const mots = () => [...dico.keys()];

// un mot du dictionnaire est toujours cliquable dans la conversation, même « oui » ou « moi »
const utile0 = window.motUtile;
window.motUtile = m => dico.has(m) || !!alias[m] || utile0(m);
const base0 = window.motBase;
window.motBase = m => dico.has(m) ? m : alias[m] || base0(m);

const credit = () => el('p', 'petit', 'Laura Jauvert, montage Édouard Lopez, CC BY 3.0, Wikimedia Commons.');
export function lecteur(m) {
  const v = el('video'); v.src = 'lsf/' + dico.get(m) + '.mp4'; v.muted = v.loop = v.autoplay = v.controls = v.playsInline = true; v.setAttribute('aria-label', 'Signe : ' + m); return v;
}
window.montrerModele = (z, m) => { if (!dico.has(m)) return false; z.append(lecteur(m), credit()); return true; };

/* ---------- onglet Mes signes ---------- */
const bloc = el('div');
bloc.innerHTML = `<h2>Dictionnaire</h2><p id="d-n"></p><input id="d-q" class="saisie" type="search" placeholder="Chercher un mot" aria-label="Chercher un mot" autocomplete="off" autocapitalize="off"><div class="choix" id="d-l"></div>`;
$('#carnet').append(bloc);
function lister() {
  const q = SANS($('#d-q').value.trim().toLowerCase()), l = mots().filter(m => SANS(m).includes(q));
  $('#d-l').replaceChildren(...l.map(m => { const b = el('button', 'puce', m); b.onclick = () => ouvrir(m); return b; }));
  if (!l.length) { const b = el('button', 'puce', `Chercher « ${$('#d-q').value.trim()} » sur Elix`); b.onclick = () => ouvrir($('#d-q').value.trim().toLowerCase()); $('#d-l').append(b); }
}
$('#d-q').oninput = lister;
export const pret = fetch('lsf/mots.json').then(r => r.json()).then(l => {
  l.forEach(o => dico.set(o.m, o.f));
  $('#d-n').textContent = `${l.length} signes du quotidien en vidéo. Les signes varient selon les régions : faites-les vérifier par une personne qui signe.`;
  lister(); document.dispatchEvent(new Event('dico'));
}).catch(() => { $('#d-n').textContent = 'Le dictionnaire n’a pas pu se charger. Vérifiez la connexion, puis rechargez la page.'; });

/* ---------- apprendre un signe à l'appli en imitant le modèle ---------- */
const b = el('button', 'btn clair', 'Apprendre ce signe à l’appli'); $('#f-ajouter').after(b);
b.onclick = () => { const m = $('#f-titre').textContent; $('#fiche').close(); document.dispatchEvent(new CustomEvent('apprendre', {detail: m})); };
