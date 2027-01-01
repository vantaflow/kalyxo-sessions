#!/bin/sh
# Sur le serveur, en root : deployer.sh <archive.tgz> <version>. Nouvelle version à côté de l'ancienne ; retour : relancer le lien « courant ».
set -eu
D=/opt/kalyxo/versions/$2; OLD=$(readlink -f /opt/kalyxo/courant)
[ ! -e "$D" ] || { echo "version déjà là : $D" >&2; exit 1; }
mkdir -p "$D"; tar -xzf "$1" -C "$D" --no-same-owner
if cmp -s "$OLD/package-lock.json" "$D/package-lock.json" || [ "${MEMES_MODULES:-}" = 1 ]; then cp -R "$OLD/node_modules" "$D/"; else echo "dépendances changées : npm ci à faire dans $D" >&2; exit 1; fi
chown -R root:root "$D"; chmod -R go-w,a+rX "$D"
install -m 644 "$D/session-server/porte.js" "$D/session-server/page.js" /opt/kalyxo-porte/
ln -sfn "versions/$2" /opt/kalyxo/courant
systemctl restart kalyxo kalyxo-porte; sleep 4; systemctl is-active kalyxo kalyxo-porte
# commit installé, noté pour la mise en ligne automatique : sans lui, elle repartirait de l'ancien et resterait bloquée. L'archive de git le contient.
# page : la page « Mon compte » n'est pas changée ici, son commit d'origine reste connu
E=/var/lib/kalyxo-enligne/etat.json; SHA=$(gzip -dc "$1" | git get-tar-commit-id 2>/dev/null || true)
if [ -f "$E" ] && [ "${#SHA}" = 40 ]; then
  node -e 'const fs=require("fs"),[f,sha]=process.argv.slice(1),s=JSON.parse(fs.readFileSync(f,"utf8"));fs.writeFileSync(f+".tmp",JSON.stringify({sha,at:new Date().toISOString(),page:s.page||s.sha}));fs.renameSync(f+".tmp",f)' "$E" "$SHA" && echo "commit noté : $SHA"
else echo "commit non noté (archive faite sans git archive ?) : à écrire dans $E" >&2; fi
# espaces d'autres personnes éveillés : même version, une fois le propriétaire reparti. Les endormis la prendront à leur réveil
for u in $(systemctl list-units --state=active --plain --no-legend --no-pager 'kalyxo-espace@*.service' | awk '{print $1}'); do
  systemctl restart "$u" && echo "relancé : $u" || echo "pas relancé : $u" >&2
done
# ménage, seulement une fois les services repartis (set -e) : version en service et précédente gardées, plus toute version encore utilisée
V=/opt/kalyxo/versions; NEW=$(readlink -f "$D")
case "$OLD" in "$V"/?*) ;; *) echo "version précédente inconnue : aucun ménage" >&2; exit 0;; esac
utilisee() { # un programme lancé depuis ce dossier tourne encore
  for p in /proc/[0-9]*; do
    case "$(readlink "$p/cwd" 2>/dev/null || true)/" in "$1"/*) return 0;; esac
    if tr '\0' '\n' <"$p/cmdline" 2>/dev/null | grep -qF -- "$1/"; then return 0; fi
  done
  return 1
}
for d in "$V"/*; do
  [ -d "$d" ] && [ ! -L "$d" ] && [ "$d" != "$NEW" ] && [ "$d" != "$OLD" ] || continue
  if utilisee "$d"; then echo "gardée, encore utilisée : $d"; continue; fi
  rm -rf -- "${d:?}"; echo "supprimée : $d"
done
