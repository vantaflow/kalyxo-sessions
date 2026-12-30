'use strict';
// Gros fichier de tests découpé en parties, lancées en même temps sur plusieurs machines : CSM_TEST_PART=2 ne joue que la partie 2. Dans le fichier,
// part(1), part(2)… marquent le début de chacune ; ce qui vient avant part(1) sert aux suivantes et se joue partout. Sans réglage : tout.
const node = require('node:test');
const want = Number(process.env.CSM_TEST_PART) || 0;
let now = 0;
const part = n => { now = n; };
// après un essai raté seulement (l'erreur passe quand même) : ce qu'il a laissé ouvert à l'écran gênerait tous les suivants
let tidy = null;
const cleanly = fn => async (...x) => { try { return await fn(...x); } catch (e) { await Promise.resolve(tidy?.()).catch(() => { }); throw e; } };
const test = (...a) => (want && now && now !== want ? undefined : node.test(...a.map(x => (typeof x === 'function' && tidy ? cleanly(x) : x))));
const onFail = fn => { tidy = fn; };
module.exports = { ...node, test, part, onFail };
