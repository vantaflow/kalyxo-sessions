# Kalyxo sur un serveur

Kalyxo sans écran sur un serveur Linux, ouvert depuis un navigateur avec le code de synchro.

- `porte.js`, `page.js` : seule entrée depuis Internet. Le code reste dans le navigateur ; la porte vérifie la clé qui en est tirée auprès du serveur de synchro.
- `deploy/` : services systemd, réseau isolé des sessions, exemples Caddy et `porte.env`.
- `CSM_SERVER=1` : Kalyxo hébergé, jamais relié au compte de synchro (`lib/settings.js`).

`/etc/kalyxo-porte/cles` contient les empreintes (SHA-256) des clés d'accès admises, une par ligne. Après un changement de code, y mettre la nouvelle.

## D'autres personnes sur le même serveur

Éteint au départ. Chaque personne a son propre Kalyxo : compte Linux, disque de 10 Go, réseau, Coffre, adresse et compte Claude. 1 Go de mémoire chacune (environ 2 sessions éveillées).

Leur nombre est automatique. À chaque passage, `espaces.js` calcule combien de personnes le serveur peut tenir, endormies comprises : 1,3 Go de mémoire et 10 Go de disque par personne, une fois gardés 10 Go de disque et la mémoire que `kalyxo.service` et la synchro peuvent encore prendre jusqu'à leur limite (`RESERVE_UNITS`). Le nombre annoncé ne change qu'après cinq passages d'accord, et ne monte qu'avec de la marge. Une baisse ne ferme personne : elle arrête les nouvelles demandes. Le processeur, lui, reste partagé (`CPUQuota=150%` pour tous) : à relever dans la tranche si le serveur a beaucoup de cœurs.

1. `sync-worker/src/places.js` : la personne demande depuis Mon compte, le propriétaire accepte dans l'administration. `PLACES_MAX` est une limite de sécurité (50 au plus ; 0 ou absente : la fonction n'existe pas) ; 50 laisse jouer le calcul automatique. L'administration n'a qu'un interrupteur. Il ne s'allume que si `kalyxo-espaces` s'est signalé dans les 10 minutes, si l'enregistrement DNS générique mène à ce serveur, si le serveur web est réglé et s'il y a au moins une place possible.
2. `espaces.js` (root, chaque minute) demande les places accordées à `/porte/espaces` avec `PLACES_KEY`, revérifie chaque compte, crée l'espace étape par étape et défait tout en cas d'échec. Il l'inscrit ensuite dans `espaces.json`. Il le ferme si la place est retirée ou l'option éteinte, l'endort après 30 minutes sans connexion ni travail (jamais tant que Kalyxo est ouvert sur un ordinateur de la personne : il relève son courrier chaque minute), et n'efface jamais rien. Synchro muette : au bout d'une heure sans confirmation, les espaces des autres personnes et leurs accès se ferment, puis se rouvrent seuls à la première réponse ; le propriétaire, lui, garde les siens.
3. `porte.js` lit `espaces.json` (`SPACES_FILE`) : une empreinte mène à un seul espace, à son adresse. Doublon ou ligne douteuse : refus. Il répond aussi au serveur web, sur la boucle locale (`ASK_PORT`), quand celui-ci veut créer un certificat : oui seulement pour l'adresse d'un espace ouvert. Un cookie ou un billet ne vaut que pour l'adresse où il a été ouvert. Chaque espace a sa part, comptée à part de celle du propriétaire (`PARTS`) : demandes et connexions en direct à la fois, demandes et entrées par minute. Son réseau est borné à 50 Mbit/s dans chaque sens et 50 nouvelles connexions par seconde, et il ne joint jamais le serveur lui-même.
4. `enligne.js` attend les sessions des autres personnes six heures au plus par 24 heures, toutes mises à jour confondues, puis relance leurs espaces.

Adresse : la personne choisit son nom dans Mon compte (`lea` → `lea.<domaine>`), réservé dès la demande dans `csm_place_names`. Refusés : noms techniques ou trompeurs, noms présents dans la configuration du serveur web, liste du propriétaire (rubrique Personnes). Avant l'accord, `espaces.js` demande au DNS si le nom ne répond que par l'enregistrement générique. Un nom libéré reste réservé 90 jours à la même personne ; donné ensuite à une autre, la porte efface ce que son navigateur en gardait. Ces noms sont publics : chaque certificat est inscrit dans des registres ouverts à tous.

Prêt : `espaces.js` ouvre l'adresse lui-même, en HTTPS et avec un certificat valable, avant de le dire. Sans réponse, il y retourne après 1, 2, 5 puis 15 minutes : l'autorité des certificats limite les échecs. Alors seulement, Mon compte montre « Ouvrir » et un mail part (`csm_place_news`), une fois. Raté, il se rejoue ; abandonné, l'administration propose de le renvoyer. L'adresse mail est confirmée par un code et ne sert qu'à cela. Codes envoyés : 40 par jour en tout, et seulement quand une demande est possible.

Compte supprimé : l'espace se ferme, son disque reste. Le propriétaire reçoit une alerte et le journal de l'administration garde l'adresse concernée ; effacer le disque est un geste à la main.

Entrée : un seul code, celui de la synchro, tapé dans Mon compte et jamais sur l'adresse de la personne. Sans accès ouvert, son adresse renvoie vers Mon compte puis y revient.

Disque d'un espace : sa racine est à root, avec `maison` (tout ce que la personne a), `tmp` et `var-tmp`. systemd relie ces dossiers en root, en suivant les liens : une source de liaison ne se prend donc jamais dans `maison`, où la personne pourrait la remplacer.

Un espace retiré garde son disque (`/srv/kalyxo-espaces/images/<n>.img`) et son numéro ; l'effacer est un geste à la main, avec l'accord de la personne. Un compte Linux sépare des proches, pas des inconnus : pour eux, un autre serveur.

Une personne ne joint, ne voit et ne cherche rien chez le propriétaire, ni l'inverse ; seul root peut ouvrir les fichiers des deux. Les contacts sont fermés en ligne, pour tout le monde. Entre son espace et ses propres ordinateurs, tout passe par la porte avec la clé de son compte. `ouvrir_session` y reste fermé : il demande la clé d'envoi de mails du propriétaire (`KALYXO_ACTION_KEY`), jamais donnée à un espace.

### Installer
Dans cet ordre ; l'option reste éteinte jusqu'au dernier point.

1. Une seule fois : enregistrement DNS générique (A, `*`, vers ce serveur, sans relais), puis les deux réglages de `deploy/Caddyfile.exemple` (`on_demand_tls` et le bloc `https://` sans nom), et le blocage de l'administration depuis `10.77.0.0/16`. Plus rien à faire par personne.
2. Claude Code posé par root dans `/opt/kalyxo-claude/bin/claude`, lisible par tous.
3. `/opt/kalyxo-espaces/` : `espaces.js`, `sonde.js`, `deploy/reseau-espace.sh`. `/opt/kalyxo/reseau.sh` : celle de `deploy/`, obligatoire (sans `ip_forward=0`, et sans confondre les réseaux). Services et tranche de `deploy/kalyxo-espace*` dans `/etc/systemd/system/`.
4. Dossiers, en 700 pour root : `/srv/kalyxo-espaces/images`, `/etc/kalyxo-espaces/coffre`. `/srv/kalyxo-espaces` lui-même en 755. Réglages : `deploy/espaces.env.exemple` → `/etc/kalyxo-espaces/env`. Clé partagée avec la synchro : `head -c 48 /dev/urandom | base64 -w0 | tr -d '/+=' > /etc/kalyxo-espaces/cle` (600), la même valeur dans `PLACES_KEY`.
5. Sauvegarde complète : exclure `/srv/kalyxo-espaces` et `/etc/kalyxo-espaces`. Sans cela, les données des autres personnes partent chez le propriétaire.
6. Service du propriétaire : reprendre `InaccessiblePaths` de `deploy/kalyxo.service` (dossiers des espaces fermés à ses sessions).
7. `SPACES_FILE` dans `porte.env`, `ICON_FILE` si l'icône n'est pas dans `/opt/kalyxo/courant/public/`, nouvelles `porte.js` et `page.js`, relance de la porte. Puis la synchro (`schema.sql`, ou `migrations/2026-12-31-adresses.sql` sur une base déjà en service : tables neuves seulement ; `PLACES_MAX`, `PLACES_KEY`), et enfin `kalyxo-espaces.timer`.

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
