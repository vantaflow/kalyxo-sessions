#!/bin/sh
# Réseau d'un espace d'une autre personne : reseau-espace.sh ouvrir | fermer <numéro>. 10.77.<n>.1 (serveur) — 10.77.<n>.2 (ses sessions).
# Mêmes règles que reseau.sh ; aucun passage vers les autres espaces, le propriétaire ou le VPN (tous en 10.0.0.0/8). La fermeture ne touche
# jamais au passage général (ip_forward) : elle couperait les autres.
set -eu
N=${2:-}
case "$N" in ''|0*|*[!0-9]*) echo "usage : reseau-espace.sh ouvrir | fermer <numéro>" >&2; exit 2 ;; esac
[ "$N" -lt 200 ] || { echo "numéro trop grand" >&2; exit 2; }
NS=espace$N V=vke$N A=10.77.$N OUT=$(ip -4 route show default | awk '{print $5; exit}')
rule() { t=$1 c=$2; shift 2; iptables -t "$t" -C "$c" "$@" 2>/dev/null || iptables -t "$t" -I "$c" "$@"; }
unrule() { t=$1 c=$2; shift 2; while iptables -t "$t" -D "$c" "$@" 2>/dev/null; do :; done; }
drop6() { ip6tables -C "$@" -j DROP 2>/dev/null || ip6tables -I "$@" -j DROP; }
undrop6() { while ip6tables -D "$@" -j DROP 2>/dev/null; do :; done; }
# adresses internes : serveur, autres espaces, VPN, réseau de l'hébergeur, métadonnées
INTERNES='10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8'
case "${1:-}" in
  ouvrir)
    [ -e "/run/netns/$NS" ] || ip netns add "$NS"
    ip link show "$V" >/dev/null 2>&1 || ip link add "$V" type veth peer name ens0 netns "$NS"
    # pas d'IPv6 du tout, des deux côtés, avant d'allumer le lien : les règles ci-dessous ne le verraient pas
    ip netns exec "$NS" sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1
    sysctl -qw "net.ipv6.conf.$V.disable_ipv6=1"
    drop6 INPUT -i "$V"; drop6 FORWARD -i "$V"; drop6 FORWARD -o "$V"
    ip addr replace "$A.1/30" dev "$V"; ip link set "$V" up
    ip -n "$NS" addr replace "$A.2/30" dev ens0; ip -n "$NS" link set lo up; ip -n "$NS" link set ens0 up
    ip -n "$NS" route replace default via "$A.1"
    # règles posées avant d'activer le passage ; la dernière insérée est lue en premier
    iptables -P FORWARD DROP
    rule filter FORWARD -i "$OUT" -o "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    rule filter FORWARD -i "$V" -o "$OUT" -j ACCEPT
    rule filter FORWARD -i "$V" -p tcp --dport 25 -j REJECT # pas d'envoi de mails en direct
    # 512 connexions à la fois, pas plus : une seule personne ne remplit pas la table de tout le serveur
    rule filter FORWARD -i "$V" -m conntrack --ctstate NEW -m connlimit --connlimit-above 512 --connlimit-mask 32 --connlimit-saddr -j REJECT
    for n in $INTERNES; do rule filter FORWARD -i "$V" -d "$n" -j REJECT; done
    # nouvelles connexions : 50 par seconde, 200 d'un coup
    rule filter FORWARD -i "$V" -m conntrack --ctstate NEW -m hashlimit --hashlimit-above 50/sec --hashlimit-burst 200 --hashlimit-mode srcip --hashlimit-name "$NS" -j REJECT
    # l'espace ne joint jamais le serveur, ni ses sites : il n'en a pas besoin (jamais relié à la synchro). Seules ses réponses à la porte passent
    rule filter INPUT -i "$V" -j REJECT
    rule filter INPUT -i "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    # 50 Mbit/s dans chaque sens, pages servies par la porte comprises : le reste de la ligne est au serveur. Posé en root, hors de portée de la personne
    tc qdisc replace dev "$V" root tbf rate 50mbit burst 256kb latency 200ms
    tc -n "$NS" qdisc replace dev ens0 root tbf rate 50mbit burst 256kb latency 200ms
    rule nat POSTROUTING -s "$A.2/32" -o "$OUT" -j MASQUERADE
    sysctl -qw net.ipv4.ip_forward=1
    ;;
  fermer)
    unrule nat POSTROUTING -s "$A.2/32" -o "$OUT" -j MASQUERADE
    unrule filter FORWARD -i "$OUT" -o "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    unrule filter FORWARD -i "$V" -o "$OUT" -j ACCEPT
    unrule filter FORWARD -i "$V" -p tcp --dport 25 -j REJECT
    unrule filter FORWARD -i "$V" -m conntrack --ctstate NEW -m connlimit --connlimit-above 512 --connlimit-mask 32 --connlimit-saddr -j REJECT
    for n in $INTERNES; do unrule filter FORWARD -i "$V" -d "$n" -j REJECT; done
    unrule filter FORWARD -i "$V" -m conntrack --ctstate NEW -m hashlimit --hashlimit-above 50/sec --hashlimit-burst 200 --hashlimit-mode srcip --hashlimit-name "$NS" -j REJECT
    unrule filter INPUT -i "$V" -j REJECT
    unrule filter INPUT -i "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    undrop6 INPUT -i "$V"; undrop6 FORWARD -i "$V"; undrop6 FORWARD -o "$V"
    ip link del "$V" 2>/dev/null || true
    ip netns del "$NS" 2>/dev/null || true
    ;;
  *) echo "usage : reseau-espace.sh ouvrir | fermer <numéro>" >&2; exit 2 ;;
esac
