-- Machine qui a envoyé chaque morceau en attente : deux machines qui envoient la même conversation en même temps (après une saisie de code)
-- ne mélangent plus leurs morceaux, chiffrés différemment. À passer une fois, AVANT le déploiement ; le Worker précédent continue de marcher avec.
ALTER TABLE csm_parts ADD COLUMN dev TEXT NOT NULL DEFAULT '';
