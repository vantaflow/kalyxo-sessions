---
titre: Piloter un ordinateur à distance
resume: Utiliser le Kalyxo d'un autre ordinateur depuis ton portable, un navigateur ou ton téléphone.
groupe: Plusieurs ordinateurs
ordre: 3
---
Ton ordinateur du bureau travaille, et tu es ailleurs ? Tu peux suivre ses sessions et leur écrire à distance. Il y a trois façons de faire.

| Tu as sous la main | Utilise |
|---|---|
| Un ordinateur avec Kalyxo | Le pilotage depuis Kalyxo |
| Un navigateur seulement | L'accès web, avec un mot de passe |
| L'app Claude sur ton téléphone | L'accès depuis l'app Claude |

## Autoriser l'ordinateur à piloter

La [synchro](synchro.md) doit être active. Fais ceci sur l'ordinateur à piloter :

1. Ouvre **Réglages › Synchronisation › Avancé**.
2. Sous **Pilotage à distance**, coche **Autoriser le contrôle à distance de cette machine**.
3. Laisse-le allumé et branché, avec Kalyxo ouvert. Laisse aussi le capot d'un portable ouvert.

## Depuis un autre Kalyxo

1. Au-dessus de la liste, clique sur **…**, puis sur **Piloter une autre machine**.
2. Choisis l'ordinateur. Sa fenêtre Kalyxo s'affiche.
3. Pour finir, clique sur **Revenir sur cette machine**.

## Entre ton serveur et tes ordinateurs

- **Depuis un ordinateur :** la même icône, puis **Mon serveur**. Il s'ouvre dans le navigateur.
- **Depuis ton serveur :** la même icône, puis **Mes ordinateurs**. Dans Mon compte, clique sur **Ouvrir** à côté du bon ordinateur. S'il n'y a pas ce bouton, choisis **Créer l'accès web…**.

L'ordinateur doit être allumé, avec le contrôle à distance autorisé. Ton serveur ne reçoit jamais la clé de tes ordinateurs.

## Depuis un navigateur ou un téléphone

1. Sur l'ordinateur à piloter, tape un **Mot de passe d'accès web** (12 caractères au moins).
2. Clique sur **Enregistrer**, puis sur **Copier le lien**.
3. Ouvre ce lien dans le navigateur et tape le mot de passe.

Sur téléphone, le bouton ☰ montre les sessions. Écris en bas de l'écran, puis touche **Envoyer**.

## Depuis l'app Claude

Il faut un abonnement Claude Pro, Max, Team ou Enterprise.

1. Ouvre l'app Claude sur ton téléphone.
2. Va dans l'onglet **Code**.
3. Choisis ta session. Elle porte le même nom que dans Kalyxo.

Cet accès est actif au départ pour toutes les sessions. Il passe par les serveurs d'Anthropic. Pour l'enlever à une session : clic droit › **Désactiver l'accès depuis l'app Claude**. Pour toutes : **Réglages › Sessions**, décoche **Rendre toutes les sessions joignables**.

## Continuer sur un serveur, ordinateur éteint

Si ton serveur le propose, fais un clic droit sur une session, puis **Continuer sur le serveur…**.

1. Coche les projets et les dossiers à envoyer. Il en manque un ? Clique sur **Ajouter un dossier…**.
2. Choisis la discussion. La conversation complète (conseillé) garde le même historique des deux côtés. La copie nettoyée retire les mots et les secrets, mais l'historique n'est pas commun.
3. Écris les mots à garder pour toi. Si Kalyxo en trouve, ou un fichier secret, il te le montre avant d'envoyer.

Tu es sur le serveur ? Demande à une session « ramène UTV ici ». Ton ordinateur, allumé, affiche une fenêtre : clique sur **Choisir quoi envoyer…**. Coche **Ne plus demander pour cette session** et elle partira seule la prochaine fois. Le même choix est dans son menu. Un dépôt d'entreprise, un mot interdit ou un fichier secret demande toujours ton accord sur l'ordinateur.

Sur l'ordinateur, la session est en pause. **Voir sur le serveur** l'ouvre dans un navigateur, même sur téléphone. Elle utilise le compte Claude connecté là-bas.

Un fichier fini t'attend dans **Mes fichiers**. Pour le télécharger, ouvre [Mon compte](https://compte.kalyxo.cc), sur n'importe quel appareil. Le même menu a **Mes sessions**.

**Reprendre ici** ramène tout. Le code arrive dans une branche à part. Un fichier changé là-bas arrive à côté du tien, avec « (serveur) » dans son nom. La conversation continue au même endroit. Un message pour Claude est prêt : relis-le, puis appuie sur Entrée.

Une session créée sur le serveur se reprend de la même façon : choisis le dossier où la ranger. Pour lire seulement une conversation du serveur, ouvre **Historique** : elle y est étiquetée **sur le Kalyxo en ligne**. Les sessions créées en ligne sont aussi en haut de la liste, sous **Kalyxo en ligne**.

Ton ordinateur garde une copie de ces conversations. Si le serveur ne répond plus, elles restent dans l'**Historique**, avec l'étiquette **venue du Kalyxo en ligne** : tu peux les lire, et les reprendre dans un dossier de ton choix. Une conversation verrouillée en ligne n'est pas copiée. Pour arrêter ces copies : **Réglages**, puis **Espace disque**.

## Rester en sécurité

Celui qui pilote a les mêmes droits que toi sur l'ordinateur. Choisis un mot de passe long, que tu n'utilises nulle part ailleurs.

Un bandeau **Pilotée à distance depuis…** s'affiche sur l'ordinateur piloté. Clique sur **Couper** pour arrêter. Le lien web se retire avec **Couper l'accès web**.

## Si ça ne marche pas

- **Pas d'icône en haut à gauche** : aucun ordinateur n'autorise le pilotage. Vérifie la case, puis attends une minute.
- **« machine hors ligne »** : l'ordinateur dort, ou Kalyxo y est fermé.
- **La session manque dans l'app Claude** : une session verrouillée par mot de passe n'y apparaît jamais.

## Pour aller plus loin

- [Pilotage à distance](guide.html#g16-reglages)
- [Accès depuis l'app Claude](guide.html#g14-notifications-zone-de-notification-arriere-plan)
