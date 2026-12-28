'use strict';
// Code du téléphone (TOTP) exigé par cet ordinateur avant d'ouvrir une session demandée par le serveur de l'utilisateur (lib/peers.js). Le secret
// est tiré ici et n'en sort que par le QR code montré une fois à l'écran : ni la synchro ni le serveur ne le connaissent, donc un serveur piraté
// ne peut rien ouvrir seul. Rangé comme la clé de machine (trousseau, DPAPI ; lib/vault/backend.js), hors du coffre synchronisé, des réglages et
// des sauvegardes. À côté, un petit fichier sans secret : dernier code accepté, essais ratés, blocage.
// Un code à six chiffres se devine à force d'essais : après dix faux depuis le dernier juste, blocages compris, le secret est effacé (erreur
// « off ») et il faut relier le téléphone de nouveau. Chance totale d'un serveur piraté : environ deux sur dix mille.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { totp } = require('./vault/totp');

const ID = 'csmopencode', STEP = 30e3, OLD = 20, TRIES = 5, WRONG_MAX = 10, HOLD = 3600e3, SETUP = 10 * 60e3, A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const fail = (m, code = 403) => Object.assign(new Error(m), { code });
// celui qui appelle éteint le réglage, puis efface le secret (off) ; d'ici là, tout est refusé
const spent = () => Object.assign(fail('10 codes faux : ouverture par le serveur éteinte. Relie ton téléphone de nouveau pour la rallumer', 429), { off: true });
const newSecret = () => [...crypto.randomBytes(32)].map(b => A[b & 31]).join('');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

module.exports = function phonecode({ DATA, backend, now = Date.now }) {
  const FILE = path.join(DATA, 'open-code.json');
  let setup = null, turn = Promise.resolve();
  // illisible ou disparu alors que le téléphone est relié : bloqué une heure, jamais remis à zéro en silence
  const read = () => {
    try {
      const kept = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if ([kept.last, kept.fails, kept.wrong, kept.until].every(Number.isFinite)) return kept;
    } catch { /* abîmé ou disparu */ }
    const held = { last: Math.floor(now() / STEP), fails: 0, wrong: TRIES, until: now() + HOLD };
    write(held);
    return held;
  };
  const write = v => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(v), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); };
  // pas de 30 s auquel correspond ce code, à l'horloge d'ici : du suivant (téléphone en avance) à dix minutes en arrière
  function stepOf(secret, code, back) {
    const cur = Math.floor(now() / STEP); let found = 0;
    for (let s = cur + 1; s >= cur - back; s--) if (same(totp(secret, s * STEP), code) && !found) found = s;
    return found;
  }
  const digits = c => { const d = String(c ?? '').replace(/\s/g, ''); return /^\d{6}$/.test(d) ? d : ''; };
  async function check(code) {
    const secret = (await backend.load([ID])).get(ID);
    if (!secret) throw fail('code du téléphone pas encore réglé sur cet ordinateur');
    const st = read();
    if (st.wrong >= WRONG_MAX) throw spent();
    if (st.until > now()) throw fail(`trop de codes faux : bloqué encore ${Math.ceil((st.until - now()) / 60e3)} min`, 429);
    const d = digits(code), step = d ? stepOf(secret, d, OLD) : 0;
    if (step && step > st.last) { write({ last: step, fails: 0, wrong: 0, until: 0 }); return; } // noté avant d'ouvrir : jamais deux fois
    const fails = st.fails + 1, wrong = st.wrong + 1, held = fails >= TRIES;
    write({ last: st.last, fails: held ? 0 : fails, wrong, until: held ? now() + HOLD : 0 });
    if (wrong >= WRONG_MAX) throw spent();
    if (held) throw fail('5 codes faux : plus aucune ouverture par le serveur pendant une heure', 429);
    if (!d) throw fail('demande reçue sans code du téléphone');
    throw fail(step ? 'code du téléphone déjà utilisé : attendre le suivant' : 'code du téléphone faux ou trop vieux');
  }
  async function off() { setup = null; await backend.drop(ID); await backend.drop(ID); /* deux fois : la copie .bak aussi */ fs.rmSync(FILE, { force: true }); if (await backend.left([ID])) throw new Error('secret du code du téléphone non effacé'); }
  return {
    // un à la fois : deux demandes ensemble avec le même code, une seule passe
    check(code) { const run = turn.then(() => check(code)); turn = run.catch(() => { }); return run; },
    begin(name) {
      setup = { secret: newSecret(), at: now() };
      const label = encodeURIComponent([...String(name || 'ordinateur').replace(/[^\p{L}\p{N} ._-]/gu, '')].slice(0, 12).join('').normalize('NFD').replace(/\p{M}/gu, ''));
      return { secret: setup.secret, uri: `otpauth://totp/Kalyxo:${label}?secret=${setup.secret}&issuer=Kalyxo` };
    },
    async confirm(code) {
      if (!setup || now() - setup.at > SETUP) throw fail('recommencer : ce QR code est périmé', 409);
      const d = digits(code), step = d ? stepOf(setup.secret, d, 1) : 0;
      if (!step) throw fail('code faux : vérifier l’heure du téléphone, puis réessayer', 400);
      await backend.put(ID, setup.secret); write({ last: step, fails: 0, wrong: 0, until: 0 }); setup = null;
    },
    off,
  };
};
module.exports.ID = ID;
