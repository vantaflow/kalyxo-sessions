-- Adresse choisie et mails des espaces en ligne (src/places.js). Tables neuves seulement : csm_places et csm_online ne changent pas ; rejouable sans perte.
-- Adresse choisie par la personne (lea → lea.<domaine>), réservée dès la demande. state : demande, oui (en service), libre (gardée 90 jours pour elle).
CREATE TABLE IF NOT EXISTS csm_place_names (
  name  TEXT PRIMARY KEY,
  space TEXT NOT NULL,
  state TEXT NOT NULL,
  used  INTEGER NOT NULL DEFAULT 0,   -- a déjà servi
  at    INTEGER NOT NULL,
  freed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS csm_place_names_space ON csm_place_names(space);
-- Un seul nom demandé et un seul en service par compte : un changement d'adresse a les deux, jamais deux du même état.
CREATE UNIQUE INDEX IF NOT EXISTS csm_place_names_one ON csm_place_names(space, state) WHERE state IN ('demande', 'oui');
-- Adresse mail de la personne, confirmée par un code : sert seulement à lui dire que son espace est prêt, refusé ou fermé. Effacée avec le compte.
CREATE TABLE IF NOT EXISTS csm_place_mail (
  space TEXT PRIMARY KEY,
  mail  TEXT NOT NULL DEFAULT '',     -- confirmée
  next  TEXT NOT NULL DEFAULT '',     -- à confirmer
  h     TEXT NOT NULL DEFAULT '',     -- empreinte du code envoyé
  exp   INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  at    INTEGER NOT NULL
);
-- Mails à envoyer, une seule fois chacun. kind : pret, refus, retrait ; mark : l'accord ou la décision concernée. sent : envoyé à, -1 : abandonné.
CREATE TABLE IF NOT EXISTS csm_place_news (
  space TEXT NOT NULL,
  kind  TEXT NOT NULL,
  mark  TEXT NOT NULL,
  host  TEXT NOT NULL DEFAULT '',
  at    INTEGER NOT NULL,
  due   INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  sent  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (space, kind, mark)
);
