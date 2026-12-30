-- Espace en ligne demandé par une autre personne, accordé à la main par le propriétaire (src/places.js).
CREATE TABLE IF NOT EXISTS csm_places (
  space   TEXT PRIMARY KEY,
  name    TEXT NOT NULL,              -- écrit par la personne : ne prouve rien
  code    TEXT NOT NULL,              -- code court à se confirmer de vive voix
  at      INTEGER NOT NULL,
  state   TEXT NOT NULL,              -- demande, oui, non
  decided INTEGER NOT NULL DEFAULT 0  -- date de l'accord, du refus ou du retrait
);
