'use strict';
// Essais de la version téléphone (test/app.test.js). La fenêtre d'essai est cachée : elle ne dessine qu'une image par seconde, ses animations n'avancent
// presque pas et le changement de taille lui arrive en retard. On attend donc un état, jamais une durée, et l'application passe elle-même en mode téléphone.
/* global document, window, sessionStorage, innerWidth, hideMenu -- lus dans la page, pas ici */
const { isDeepStrictEqual } = require('node:util');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = function phoneTools(win) {
  // animations en cours menées à leur fin (une roue d'attente, sans fin, continue)
  const rest = async (ms = 0) => {
    await sleep(ms);
    await win().evaluate(() => { for (const a of document.getAnimations()) if (a.effect?.getTiming().iterations !== Infinity) a.finish(); });
  };
  // écran de 390 px qui se dit tactile ; on arrive sur la liste des sessions
  const phoneOn = async () => {
    await win().evaluate(() => {
      sessionStorage.removeItem('csm.phoneIn');
      window.realMedia ??= window.matchMedia;
      window.matchMedia = q => (q === '(pointer: coarse)' ? { matches: true } : window.realMedia(q));
    });
    await win().setViewportSize({ width: 390, height: 800 });
    await win().waitForFunction(() => innerWidth === 390 && ['mobile', 'phone', 'sideOpen'].every(c => document.body.classList.contains(c)), null, { timeout: 20000 });
    await rest();
  };
  const phoneOff = async () => {
    await win().evaluate(() => {
      hideMenu();
      for (const d of document.querySelectorAll('dialog[open]')) d.close('cancel');
      if (window.realMedia) window.matchMedia = window.realMedia;
      delete window.realMedia;
      sessionStorage.removeItem('csm.phoneIn');
    });
    await win().setViewportSize({ width: 1280, height: 800 });
    await win().waitForFunction(() => innerWidth === 1280 && !['mobile', 'phone', 'sideOpen'].some(c => document.body.classList.contains(c)), null, { timeout: 20000 });
    await rest();
  };
  // lu et relu jusqu'à la valeur voulue, 15 s au plus ; l'écart est montré sinon
  const same = async (read, want, why) => {
    let got;
    for (const end = Date.now() + 15000; Date.now() < end; await sleep(60)) {
      await rest(); got = await read();
      if (isDeepStrictEqual(got, want)) return;
    }
    assert.deepEqual(got, want, why);
  };
  return { phoneOn, phoneOff, rest, same };
};
