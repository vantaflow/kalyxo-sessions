# Kalyxo sur un serveur

Kalyxo sans écran sur un serveur Linux, ouvert depuis un navigateur avec le code de synchro.

- `porte.js`, `page.js` : seule entrée depuis Internet. Le code reste dans le navigateur ; la porte vérifie la clé qui en est tirée auprès du serveur de synchro.
- `deploy/` : services systemd, réseau isolé des sessions, exemples Caddy et `porte.env`.
- `CSM_SERVER=1` : Kalyxo hébergé, jamais relié au compte de synchro (`lib/settings.js`).

`/etc/kalyxo-porte/cles` contient les empreintes (SHA-256) des clés d'accès admises, une par ligne. Après un changement de code, y mettre la nouvelle.

## Travailler sur Kalyxo depuis le serveur

Une session du serveur peut développer Kalyxo lui-même, ordinateurs éteints, sans jamais détenir de clé :

1. Elle pousse une branche `vps/<nom>` dans un dépôt local. Le facteur (`brouillons.js`, autre compte Linux, seul à avoir la clé) la contrôle : commits du propriétaire seulement, rien dans `.github/`, `session-server/`, ni dans ce qui signe, vérifie ou déploie une version (liste : `CLOSED`). Résultat dans `/var/lib/kalyxo-brouillons/resultats.json`.
2. GitHub lance tous les tests puis ouvre une proposition (`.github/workflows/brouillon.yml`), avec un résumé tiré du code.
3. Le propriétaire approuve depuis son téléphone. L'application GitHub du serveur a sa propre identité : les règles du dépôt lui interdisent de toucher `main` et les étiquettes.
4. `enligne.js` installe le commit si ses tests sont verts et qu'aucune session ne travaille (tests du dernier commit pas encore verts : le plus récent des précédents qui l'est, jamais plus ancien que celui installé) ; il revient à l'ancienne version si la nouvelle ne répond pas. Une version nouvelle dans `package.json` donne au propriétaire un lien pour la publier.

La porte et ces programmes ne se changent que depuis un ordinateur. Services : `deploy/kalyxo-brouillons.*`, `deploy/kalyxo-enligne.*`, `deploy/kalyxo-failles.*` (chaque matin, alerte si une faille est publiée pour Caddy ou les paquets de la synchro), réglages : `deploy/brouillons.env.exemple`.

## Chiffrer le Coffre du serveur
Linux n'a pas de trousseau pour un service. systemd garde donc la clé, chiffrée et réservée à root, et la donne à Kalyxo au démarrage. Sans elle, le Coffre marche, mais ses valeurs sont seulement encodées.

```
install -d -m 700 /etc/kalyxo-coffre
head -c 48 /dev/urandom | systemd-creds encrypt --with-key=host --name=kalyxo-coffre - /etc/kalyxo-coffre/kalyxo-coffre.cred
mkdir -p /etc/systemd/system/kalyxo.service.d
printf '[Service]\nLoadCredentialEncrypted=kalyxo-coffre:/etc/kalyxo-coffre/kalyxo-coffre.cred\n' > /etc/systemd/system/kalyxo.service.d/coffre.conf
systemctl daemon-reload && systemctl restart kalyxo
```

Protège une copie des données de Kalyxo, pas d'une session du serveur : elle tourne avec le même compte. La clé ne marche que sur ce serveur. S'il est perdu, les secrets de son Coffre sont à ressaisir.
