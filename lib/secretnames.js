'use strict';
// Noms de fichiers qui contiennent d'ordinaire un secret, en une seule liste : jamais pris avec un travail pas encore envoyé (lib/worksync.js),
// jamais copiés dans le dossier d'un débat, où une autre IA les lirait (lib/party/guard.js).
const SECRETS = ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', '.dev.vars', '.envrc', '.npmrc', '.netrc', '.pypirc', '.git-credentials', 'credentials', 'credentials.*', 'secret.*', 'secrets.*', 'service-account*.json', '*.ppk', '*.tfvars', '*.env', '.pgpass', '*.kdbx', 'kubeconfig*', 'id_dsa*', 'secret-*', 'secrets-*'];
const patterns = SECRETS.map(g => g.replaceAll('.', String.raw`\.`).replaceAll('*', '.*'));
const byGlob = new RegExp(`^(?:${patterns.join('|')})$`, 'i');
const CODE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|cs|rb|php|vue|md)$/i; // « credentials.ts » est du code, pas un secret
const isSecretName = name => byGlob.test(name) && !CODE.test(name);
module.exports = { SECRETS, isSecretName };
