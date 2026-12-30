'use strict';
// Gros fichier de tests découpé en parties, lancées en même temps sur plusieurs machines : CSM_TEST_PART=2 ne joue que la partie 2. Dans le fichier,
// part(1), part(2)… marquent le début de chacune ; ce qui vient avant part(1) sert aux suivantes et se joue partout. Sans réglage : tout.
const node = require('node:test');
const want = Number(process.env.CSM_TEST_PART) || 0;
let now = 0;
const part = n => { now = n; };
const test = (...a) => (want && now && now !== want ? undefined : node.test(...a));
module.exports = { ...node, test, part };
