'use strict';
// Tests unitaires du coffre : valeurs protégées (mode fichier), organisation Azure DevOps d'un dossier, vérification d'un PAT.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');

test('valeurs : enregistrées hors des métadonnées, relues, retirées', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffre-'));
  const b = require('../lib/vault/backend').open(dir, { fileOnly: true });
  await b.put('aaaa1111', 'secret-très-long-1');
  await b.put('bbbb2222', 'autre');
  const again = require('../lib/vault/backend').open(dir, { fileOnly: true });
  const m = await again.load(['aaaa1111', 'bbbb2222']);
  assert.equal(m.get('aaaa1111'), 'secret-très-long-1');
  assert.ok(!fs.readFileSync(path.join(dir, 'vault-values.json'), 'utf8').includes('secret-très-long-1'), 'pas en clair');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'vault-values.json')).mode & 0o777, 0o600);
  await again.drop('bbbb2222');
  assert.equal((await require('../lib/vault/backend').open(dir, { fileOnly: true }).load(['aaaa1111', 'bbbb2222'])).has('bbbb2222'), false);
  // cibles (mode fichier : secrets.env des données, comme lib/secrets.js)
  await again.writeTarget({ env: 'MON_JETON_TEST' }, 'valeur-cible');
  assert.equal(await again.readTarget({ env: 'MON_JETON_TEST' }), 'valeur-cible');
  await again.removeTarget({ env: 'MON_JETON_TEST' });
  assert.equal(await again.readTarget({ env: 'MON_JETON_TEST' }), null);
  await assert.rejects(again.writeTarget({ env: 'PATH' }, 'x'), /refus/);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const { orgOf, verify } = require('../lib/vault/azure');
test('organisation Azure DevOps : https, ssh, visualstudio.com, worktree, sans remote', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'org-'));
  const repo = (name, url) => {
    const d = path.join(root, name); fs.mkdirSync(path.join(d, '.git'), { recursive: true });
    fs.writeFileSync(path.join(d, '.git', 'config'), `[core]\n\tbare = false\n${url ? `[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n` : ''}`);
    return d;
  };
  assert.equal(orgOf(repo('a', 'https://Org-Une@dev.azure.com/Org-Une/Projet/_git/Depot')), 'Org-Une');
  assert.equal(orgOf(repo('b', 'git@ssh.dev.azure.com:v3/OrgDeux/Projet/Depot')), 'OrgDeux');
  assert.equal(orgOf(repo('c', 'https://orgtrois.visualstudio.com/Projet/_git/Depot')), 'orgtrois');
  assert.equal(orgOf(repo('d', 'orgquatre@vs-ssh.visualstudio.com:v3/orgquatre/Projet/Depot')), 'orgquatre');
  assert.equal(orgOf(repo('e', 'https://github.com/x/y.git')), '');
  assert.equal(orgOf(repo('f', '')), '');
  // sous-dossier d'un dépôt, puis worktree (.git fichier vers .git/worktrees/<nom>, commondir)
  const sub = path.join(root, 'a', 'src', 'lib'); fs.mkdirSync(sub, { recursive: true });
  assert.equal(orgOf(sub), 'Org-Une');
  const wtGit = path.join(root, 'a', '.git', 'worktrees', 'wt'); fs.mkdirSync(wtGit, { recursive: true });
  fs.writeFileSync(path.join(wtGit, 'commondir'), '../..\n');
  const wt = path.join(root, 'wt'); fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${wtGit}\n`);
  assert.equal(orgOf(wt), 'Org-Une');
  assert.equal(orgOf(path.join(root, 'introuvable')), '');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('vérification d’un PAT : accepté, refusé (401, 203 vers la connexion), réseau coupé', async () => {
  const seen = [];
  const who = { authenticatedUser: { id: '3f2a9c1e-0000-4000-8000-000000000001', descriptor: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;x' } };
  const anon = { authenticatedUser: { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', descriptor: 'System:PublicAccess;aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } };
  const fake = (status, body = who) => async (url, o) => { seen.push({ url, auth: o.headers.Authorization }); if (status === 'err') throw new Error('réseau'); return { status, json: async () => body }; };
  assert.equal(await verify('MonOrg', 'pat1', { fetch: fake(200) }), 'ok');
  assert.equal(await verify('MonOrg', 'pat1', { fetch: fake(200, anon) }), 'refused', 'connexion anonyme : PAT refusé');
  assert.equal(seen[0].url, 'https://dev.azure.com/MonOrg/_apis/connectionData');
  assert.equal(seen[0].auth, 'Basic ' + Buffer.from(':pat1').toString('base64'));
  assert.equal(await verify('MonOrg', 'pat1', { fetch: fake(401) }), 'refused');
  assert.equal(await verify('MonOrg', 'pat1', { fetch: fake(203) }), 'refused');
  assert.equal(await verify('MonOrg', 'pat1', { fetch: fake('err') }), 'error');
  assert.equal(await verify('../x', 'pat1', { fetch: fake(200) }), 'error', 'organisation invalide : aucun appel');
});

test('sessions : secrets du coffre donnés par variable (PAT rangé en « secret » compris) et listés dans le contexte, sans valeur', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffre-ses-'));
  const prev = process.env.CSM_SECRETS_FILE_ONLY; process.env.CSM_SECRETS_FILE_ONLY = '1';
  try {
    const b = require('../lib/vault/backend').open(dir, { fileOnly: true });
    await b.put('aaaaaaaaaaaa', 'jeton-turso-123');
    await b.put('bbbbbbbbbbbb', 'pat-azure-456');
    await b.put('cccccccccccc', 'sonar-789');
    await b.put('dddddddddddd', 'sonar-recu-012');
    const ok = { 'Org-Une': { ok: true, at: Date.now() } };
    fs.writeFileSync(path.join(dir, 'vault.json'), JSON.stringify({ items: [
      { id: 'aaaaaaaaaaaa', name: 'Turso R/W', kind: 'secret', targets: { env: 'TURSO_AUTH_TOKEN' }, applied: true, orgs: {} },
      // PAT rangé en secret libre, variable déjà prise sur la machine par une autre valeur (cible en attente)
      { id: 'bbbbbbbbbbbb', name: 'PAT Azure DevOps', kind: 'secret', targets: { env: 'AZURE_DEVOPS_PAT' }, applied: false, targetBlocked: true, orgs: ok },
      { id: 'cccccccccccc', name: 'SONAR', kind: 'secret', targets: { keychain: 'sonar' }, applied: false, orgs: {} },
      // reçu d'un Mac avec trousseau + variable d'un service : hors macOS le trousseau est sans effet, la variable est posée seule
      { id: 'dddddddddddd', name: 'Sonar du Mac', kind: 'secret', targets: { keychain: 'sonar-mac', env: 'SONAR_TOKEN' }, applied: false, orgs: {} },
    ], map: { orgs: { 'Org-Une': 'bbbbbbbbbbbb' }, folders: {}, def: '', updated: 1 } }));
    const ctx = { route() { }, json() { }, readBody() { }, DATA: dir, IS_MAC: false, IS_WIN: false, getSettings: () => ({}) };
    require('../lib/vault')(ctx);
    require('../lib/csmcontext')(ctx);
    await ctx.vault.ready; await new Promise(r => setTimeout(r, 200));
    const repo = path.join(dir, 'depot'); fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://dev.azure.com/Org-Une/P/_git/D\n');
    const az = { id: 's1', name: 'az', cwd: repo }, perso = { id: 's2', name: 'perso', cwd: dir };
    assert.deepEqual(ctx.vaultEnv(az), { TURSO_AUTH_TOKEN: 'jeton-turso-123', SONAR_TOKEN: 'sonar-recu-012', AZURE_DEVOPS_PAT: 'pat-azure-456', AZURE_DEVOPS_EXT_PAT: 'pat-azure-456' });
    assert.deepEqual(ctx.vaultEnv(perso), { TURSO_AUTH_TOKEN: 'jeton-turso-123', SONAR_TOKEN: 'sonar-recu-012' });
    const cAz = ctx.csmContext(az), cPerso = ctx.csmContext(perso);
    assert.match(cAz, /« Turso R\/W » → `TURSO_AUTH_TOKEN` ; « Sonar du Mac » → `SONAR_TOKEN` ; « PAT Azure DevOps » → `AZURE_DEVOPS_PAT` et `AZURE_DEVOPS_EXT_PAT`/);
    assert.match(cAz, /pas donnés à cette session : « SONAR »/);
    assert.match(cPerso, /pas donnés à cette session : « PAT Azure DevOps », « SONAR »/);
    for (const c of [cAz, cPerso]) assert.doesNotMatch(c, /jeton-turso|pat-azure|sonar-789|sonar-recu/, 'aucune valeur dans le contexte');
    ctx.salonsOf = () => [{ name: 'salon' }];
    assert.match(ctx.csmContext(az), /partagée avec un autre utilisateur, le coffre de Kalyxo ne lui est pas donné/);
  } finally {
    if (prev === undefined) delete process.env.CSM_SECRETS_FILE_ONLY; else process.env.CSM_SECRETS_FILE_ONLY = prev;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('back-office : code TOTP du moment (RFC 6238) calculé avec le secret du coffre, jamais le secret', () => {
  const { totp } = require('../lib/vault/totp');
  const S = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // « 12345678901234567890 » en base32 (vecteurs de la RFC 6238, SHA-1)
  assert.equal(totp(S, 59000), '287082');
  assert.equal(totp(S, 1111111109000), '081804');
  assert.equal(totp(S, 2000000000000), '279037');
  assert.equal(totp('abc', 59000), '', 'secret trop court : rien');
});

test('coffre : valeurs relues après un premier échec au démarrage (PowerShell lent), plus de « PAT inconnu »', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffre-relu-'));
  const prev = process.env.CSM_SECRETS_FILE_ONLY; process.env.CSM_SECRETS_FILE_ONLY = '1';
  try {
    const id = 'abcdef012345', VALUES = path.join(dir, 'vault-values.json');
    await require('../lib/vault/backend').open(dir, { fileOnly: true }).put(id, 'pat-relu');
    fs.writeFileSync(path.join(dir, 'vault.json'), JSON.stringify({ items: [{ id, name: 'PAT', kind: 'azure-pat', targets: {}, orgs: {} }] }));
    const good = fs.readFileSync(VALUES); fs.writeFileSync(VALUES, '{illisible'); // premier chargement en échec
    const routes = [];
    const ctx = { route: (m, re, fn) => routes.push({ m, re, fn }), json: (res, code, body) => Object.assign(res, { code, body }), readBody: async () => ({}), DATA: dir, IS_MAC: false, IS_WIN: false, getSettings: () => ({}) };
    require('../lib/vault')(ctx);
    await new Promise(r => setTimeout(r, 50));
    fs.writeFileSync(VALUES, good); // valeurs de nouveau lisibles (PowerShell revenu)
    const url = `/api/vault/${id}/check`, r = routes.find(x => x.m === 'POST' && x.re.test(url)), res = {};
    await r.fn({ req: {}, res, m: url.match(r.re) });
    assert.notEqual(res.code, 404, JSON.stringify(res.body));
  } finally {
    if (prev === undefined) delete process.env.CSM_SECRETS_FILE_ONLY; else process.env.CSM_SECRETS_FILE_ONLY = prev;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// Lot P0 (S-01) : une session libre ne reçoit aucune incitation à passer par Chantier ; la méthode reste disponible
// à la demande, et la couper ne retire que sa ligne (le coffre et les autres consignes restent identiques)
test('contexte des sessions : Chantier disponible à la demande, jamais proposé d’office ; coupé, seule sa ligne disparaît', () => {
  const OLD = '- Développement : méthode Chantier disponible (`/chantier <besoin>` pour démarrer ou reprendre) : cadrer, concevoir, découper, réaliser (barrière après chaque story), auditer (agents indépendants), corriger, vérifier, livrer, documents dans `docs/chantiers/<nom>/`. Pour un développement de plus de quelques lignes, propose-la à l\'utilisateur ; les étapes se lancent aussi par `/chantier:<étape>`.';
  const INCITE = /propose-la|plus de quelques lignes|propose à l'utilisateur/;
  let st = {};
  const ctx = { route() { }, json() { }, readBody() { }, getSettings: () => ({ ...st }), PORT: 7890 };
  require('../lib/csmcontext')(ctx);
  const s = { id: 's1', name: 'libre', cwd: os.tmpdir() };
  const on = ctx.csmContext(s);
  // en ligne seulement : la session sait qu'elle a Internet
  assert.doesNotMatch(on, /- Internet :/); const was = process.env.CSM_SERVER;
  try { process.env.CSM_SERVER = '1'; assert.match(ctx.csmContext(s), /- Internet : ce serveur y a accès\..*Les règles du projet .* passent avant/); } finally { if (was === undefined) delete process.env.CSM_SERVER; else process.env.CSM_SERVER = was; }
  st = { chantier: false };
  const off = ctx.csmContext(s);
  assert.match(on, /`\/chantier <besoin>`/);
  assert.match(on, /à la demande/);
  assert.doesNotMatch(on, INCITE, 'aucune incitation, Chantier actif');
  assert.doesNotMatch(off, INCITE, 'aucune incitation, Chantier coupé');
  assert.ok(!off.includes('Chantier') && !off.includes('/chantier'), 'coupé : aucune mention de Chantier');
  const line = on.split('\n').filter(l => l.includes('/chantier'));
  assert.equal(line.length, 1, 'une seule ligne Chantier');
  assert.deepEqual(on.split('\n').filter(l => !l.includes('/chantier')), off.split('\n'), 'le reste du contexte est identique');
  assert.ok(Buffer.byteLength(line[0]) < Buffer.byteLength(OLD), 'ligne plus courte que l’ancienne');
  assert.ok(Buffer.byteLength(on) <= 9000, 'budget du contexte de démarrage');
});

test('coffre d’un serveur : chiffré avec la clé de systemd, anciennes valeurs reprises, copie du dossier illisible sans la clé', async () => {
  const seal = require('../lib/vault/seal'), { open } = require('../lib/vault/backend'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-coffre-cle-')), keys = path.join(dir, 'cles'), autre = path.join(dir, 'autre'), old = process.env.KALYXO_ESSAI_A;
  const read = f => fs.readFileSync(path.join(dir, f), 'utf8'), plain = v => Buffer.from(v).toString('base64'), all = () => read('vault-values.json') + read('vault-values.json.bak') + read('secrets.env');
  try {
    for (const d of [keys, autre]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, seal.NAME), require('node:crypto').randomBytes(48)); }
    let b = open(dir, { fileOnly: true }); await b.put('aaaa1111', 'ancien-secret'); await b.put('bbbb2222', 'second-secret'); await b.writeTarget({ env: 'KALYXO_ESSAI_A' }, 'variable-secrete');
    assert.ok(all().includes(plain('ancien-secret')), 'sans clé : encodé, comme avant');
    seal.useKey(keys); b = open(dir, { fileOnly: true });
    for (const v of ['ancien-secret', 'second-secret', 'variable-secrete']) assert.ok(!all().includes(plain(v)), v + ' : chiffré, copie de secours comprise');
    assert.equal((await b.load(['aaaa1111'])).get('aaaa1111'), 'ancien-secret'); assert.equal(await b.readTarget({ env: 'KALYXO_ESSAI_A' }), 'variable-secrete');
    await b.put('cccc3333', 'nouveau-é'); assert.equal((await b.load(['cccc3333'])).get('cccc3333'), 'nouveau-é');
    const f = JSON.parse(read('vault-values.json')); f.dddd4444 = f.aaaa1111; fs.writeFileSync(path.join(dir, 'vault-values.json'), JSON.stringify(f)); assert.deepEqual((await b.load(['dddd4444'])).failed, ['dddd4444'], 'valeur déplacée : refusée');
    for (const k of [null, autre]) { seal.useKey(k); const c = open(dir, { fileOnly: true }), r = await c.load(['aaaa1111']); assert.equal(r.has('aaaa1111'), false); assert.deepEqual(r.failed, ['aaaa1111']); assert.deepEqual(r.absent, []); }
    seal.useKey(null); b = open(dir, { fileOnly: true }); await assert.rejects(b.put('eeee5555', 'x'), /clé absente/); await assert.rejects(b.writeTarget({ env: 'KALYXO_ESSAI_A' }, 'y', { overwrite: true }), /clé absente/); assert.ok(!all().includes(plain('x')));
  } finally { seal.useKey(null); if (old === undefined) delete process.env.KALYXO_ESSAI_A; else process.env.KALYXO_ESSAI_A = old; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

// coffre en mémoire de fichiers, avec une panne possible à l'écriture de la variable
async function coffre(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coffre-cible-')), lib = require('../lib/vault/backend'), real = lib.open, old = { ...process.env }, x = { fail: 0, dir, routes: [] };
  process.env.CSM_SECRETS_FILE_ONLY = '1'; lib.open = (...a) => { const b = real(...a), write = b.writeTarget; x.b = b; return { ...b, writeTarget: async (...w) => { if (x.fail > 0) { x.fail--; throw new Error('PowerShell trop lent'); } return write(...w); } }; };
  const ctx = { route: (m, re, fn) => x.routes.push({ m, re, fn }), json: (res, code, v) => Object.assign(res, { code, v }), readBody: async q => q.body, DATA: dir, IS_MAC: false, IS_WIN: false, getSettings: () => ({}), sessions: new Map() };
  x.call = async (m, p, body) => { for (const r of x.routes) { const k = r.m === m && p.match(r.re); if (k) { const res = {}; await r.fn({ req: { body, headers: {} }, res, m: k, url: new URL('http://x' + p) }); return res; } } return null; };
  try { require('../lib/vault')(ctx); await ctx.vault.ready; await run(x, ctx); } finally {
    lib.open = real; for (const k of Object.keys(process.env)) if (!(k in old)) delete process.env[k]; Object.assign(process.env, old); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
const GH = { v: 1, id: 'abcdefabcdef', name: 'GitHub', kind: 'secret', targets: { env: 'GH_TOKEN' }, origin: 'mac' };

test('secret remplacé sur un autre ordinateur : la variable d’ici suit ; posée par un autre outil, elle n’est pas touchée', () => coffre(async (x, ctx) => {
  delete process.env.GH_TOKEN; assert.equal(await ctx.vault.receive('sec-abcdefabcdef', { ...GH, value: 'jeton-v1', updated: 1000 }), true); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'jeton-v1');
  await ctx.vault.receive('sec-abcdefabcdef', { ...GH, value: 'jeton-v2', updated: 2000 }); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'jeton-v2'); assert.deepEqual((await x.call('GET', '/api/vault')).v.items.map(i => [i.applied, i.pendingTargets]), [[true, false]]);
  await x.b.writeTarget({ env: 'GH_TOKEN' }, 'posé à la main', { overwrite: true }); await ctx.vault.receive('sec-abcdefabcdef', { ...GH, value: 'jeton-v3', updated: 3000 }); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'posé à la main'); assert.equal((await x.call('GET', '/api/vault')).v.items[0].pendingTargets, true);
}));
test('variable impossible à écrire sur le moment : la nouvelle valeur reste, dite en attente, puis posée ; jamais l’ancienne reprise', () => coffre(async (x, ctx) => {
  delete process.env.GH_TOKEN; const { v: it } = await x.call('POST', '/api/vault', { name: 'GitHub', kind: 'secret', value: 'ancien', targets: { env: 'GH_TOKEN' } }); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'ancien');
  x.fail = 2; const r = await x.call('PATCH', `/api/vault/${it.id}`, { value: 'nouveau' }); assert.equal(r.code, 200); assert.equal(r.v.targetLate, true);
  await ctx.vault.refreshFromTargets(); assert.equal((await x.call('POST', `/api/vault/${it.id}/reveal`)).v.value, 'nouveau'); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'ancien', 'encore en panne');
  await ctx.vault.refreshFromTargets(); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'nouveau'); assert.equal((await x.call('GET', '/api/vault')).v.items[0].targetLate, false);
}));
test('« Tout effacer » : une variable que Kalyxo n’a pas posée reste', () => coffre(async (x, ctx) => {
  await x.b.writeTarget({ env: 'GH_TOKEN' }, 'à moi'); await ctx.vault.receive('sec-abcdefabcdef', { ...GH, value: 'jeton-recu', updated: 1000 }); assert.equal((await x.call('GET', '/api/vault')).v.items[0].applied, false);
  await ctx.vault.wipeAll(); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'à moi');
}));
test('deux valeurs posées coup sur coup : la dernière reste, même si l’écriture de la première finit tard ; lecture ratée une fois : la variable suit quand même', () => coffre(async (x, ctx) => {
  delete process.env.GH_TOKEN; const { v: it } = await x.call('POST', '/api/vault', { name: 'GitHub', kind: 'secret', value: 'v1', targets: { env: 'GH_TOKEN' } });
  await Promise.all([x.call('PATCH', `/api/vault/${it.id}`, { value: 'v2' }), x.call('PATCH', `/api/vault/${it.id}`, { value: 'v3' })]); const kept = (await x.call('POST', `/api/vault/${it.id}/reveal`)).v.value;
  assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), kept); await ctx.vault.refreshFromTargets(); assert.equal((await x.call('POST', `/api/vault/${it.id}/reveal`)).v.value, kept);
}));
test('« Tout effacer » : une variable posée par Kalyxo part ; son empreinte est gardée, jamais sa valeur', () => coffre(async (x, ctx) => {
  delete process.env.GH_TOKEN; await ctx.vault.receive('sec-abcdefabcdef', { ...GH, value: 'posée par Kalyxo', updated: 1000 }); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), 'posée par Kalyxo');
  const f = path.join(x.dir, 'vault.json'); assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')).items[0].placed, 'empreinte gardée'); assert.equal(fs.readFileSync(f, 'utf8').includes('posée par Kalyxo'), false, 'jamais la valeur');
  await ctx.vault.wipeAll(); assert.equal(await x.b.readTarget({ env: 'GH_TOKEN' }), null);
}));
