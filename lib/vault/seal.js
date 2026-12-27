'use strict';
// Coffre sur un serveur Linux (pas de trousseau du système) : valeurs chiffrées (AES-256-GCM) avec une clé que systemd donne à
// Kalyxo au démarrage (LoadCredentialEncrypted=kalyxo-coffre, session-server/README.md). La clé n'est jamais dans les données de
// l'app : une copie du dossier de données (sauvegarde, disque volé) ne suffit pas à lire les secrets. Elle ne protège pas d'un
// programme qui tourne ici avec le même compte. Sans cette clé (ordinateur, Linux sans systemd) : valeurs encodées, comme avant.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const NAME = 'kalyxo-coffre', PREFIX = 'v1:'; // « : » n'existe pas en base64 : une ancienne valeur se reconnaît
let key = null;
function useKey(dir) {
  key = null;
  if (!dir) return;
  let raw;
  try { raw = fs.readFileSync(path.join(dir, NAME)); } catch (e) {
    if (e.code !== 'ENOENT') console.error('[Kalyxo] clé du coffre illisible :', e.code);
    return;
  }
  if (raw.length < 32) { console.error('[Kalyxo] clé du coffre trop courte : ignorée'); return; }
  key = crypto.createHash('sha256').update('kalyxo-coffre-v1\0').update(raw).digest();
}
useKey(process.env.CREDENTIALS_DIRECTORY);
delete process.env.CREDENTIALS_DIRECTORY; // pas donné aux sessions

const sealed = s => String(s || '').startsWith(PREFIX);
// « of » : à qui est la valeur (identifiant ou variable) ; une valeur déplacée sous un autre nom ne se déchiffre pas
function enc(value, of) {
  if (!key) return Buffer.from(String(value), 'utf8').toString('base64');
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(String(of)));
  const body = Buffer.concat([c.update(String(value), 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function dec(text, of) {
  if (!sealed(text)) return Buffer.from(String(text || ''), 'base64').toString('utf8');
  if (!key) throw new Error('coffre chiffré : clé absente');
  const b = Buffer.from(String(text).slice(PREFIX.length), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(String(of))); d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
// valeurs d'un fichier du coffre : refuse d'écrire à côté de valeurs chiffrées quand la clé manque (rien ne repasse en clair)
function checkWritable(texts) { if (!key && texts.some(sealed)) throw new Error('coffre chiffré : clé absente, rien n\'est enregistré'); }
module.exports = { NAME, enc, dec, sealed, checkWritable, useKey, active: () => !!key };
