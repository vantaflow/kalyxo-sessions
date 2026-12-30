'use strict';
// Langue des réponses de Claude (réglage « language » de Claude Code), d'après les réglages et la langue du système.
const REPLY_LANGS = { fr: 'french', en: 'english', es: 'spanish', ar: 'arabic', de: 'german', it: 'italian', pt: 'portuguese' };
// « fr_FR.UTF-8 », « fr-FR » ou « fr » → « fr ». « C », « C.UTF-8 », « POSIX » (serveur où aucune langue n'a été choisie) → '' : inconnue
const localeLang = v => (/^([a-z]{2})(?![a-z])/i.exec(v || '')?.[1] || '').toLowerCase();
// sys : langue du système en deux lettres, '' si inconnue. → '' : rien d'imposé, Claude suit la langue de la discussion
function replyLanguage(st, sys) {
  const v = st.replyLanguage || 'app';
  if (v === 'claude') return ''; // laisser le réglage de Claude Code
  if (v !== 'app') return REPLY_LANGS[v] || '';
  // « Celle de l'interface » : même règle que l'interface (public/i18n.js : français si le système est en français, anglais sinon)
  if (st.lang && st.lang !== 'auto') return REPLY_LANGS[st.lang] || '';
  if (!sys) return '';
  return sys === 'fr' ? 'french' : 'english';
}
module.exports = { localeLang, replyLanguage };
