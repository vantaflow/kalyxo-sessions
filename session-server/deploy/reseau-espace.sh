#!/bin/sh
# Réseau d'un espace d'une autre personne : reseau-espace.sh ouvrir | fermer <numéro>. 10.77.<n>.1 (serveur) — 10.77.<n>.2 (ses sessions).
# Mêmes règles que reseau.sh ; aucun passage vers les autres espaces, le propriétaire ou le VPN (tous en 10.0.0.0/8). La fermeture ne touche
# jamais au passage général (ip_forward) : elle couperait les autres.
set -eu
N=${2:-}
case "$N" in ''|0*|*[!0-9]*) echo "usage : reseau-espace.sh ouvrir | fermer <numéro>" >&2; exit 2 ;; esac
[ "$N" -lt 200 ] || { echo "numéro trop grand" >&2; exit 2; }
NS=kalyxo-e$N V=vke$N A=10.77.$N OUT=$(ip -4 route show default | awk '{print $5; exit}')
rule() { t=$1 c=$2; shift 2; iptables -t "$t" -C "$c" "$@" 2>/dev/null || iptables -t "$t" -I "$c" "$@"; }
unrule() { t=$1 c=$2; shift 2; while iptables -t "$t" -D "$c" "$@" 2>/dev/null; do :; done; }
case "${1:-}" in
  ouvrir)
    ip netns list | grep -qw "$NS" || ip netns add "$NS"
    ip link show "$V" >/dev/null 2>&1 || ip link add "$V" type veth peer name ens0 netns "$NS"
    ip addr replace "$A.1/30" dev "$V"; ip link set "$V" up
    ip -n "$NS" addr replace "$A.2/30" dev ens0; ip -n "$NS" link set lo up; ip -n "$NS" link set ens0 up
    ip -n "$NS" route replace default via "$A.1"
    # règles posées avant d'activer le passage ; la dernière insérée est lue en premier
    iptables -P FORWARD DROP
    rule filter FORWARD -i "$OUT" -o "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    rule filter FORWARD -i "$V" -o "$OUT" -j ACCEPT
    rule filter FORWARD -i "$V" -p tcp --dport 25 -j REJECT # pas d'envoi de mails en direct
    for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16; do rule filter FORWARD -i "$V" -d "$n" -j REJECT; done
    # le serveur n'est joint par l'espace que comme depuis Internet, jamais par ses adresses internes
    rule filter INPUT -i "$V" -j REJECT
    rule filter INPUT -i "$V" -p tcp -m multiport --dports 80,443 -j ACCEPT
    rule filter INPUT -i "$V" -d 10.0.0.0/8 -j REJECT
    rule filter INPUT -i "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    rule nat POSTROUTING -s "$A.2/32" -o "$OUT" -j MASQUERADE
    sysctl -qw net.ipv4.ip_forward=1
    ;;
  fermer)
    unrule nat POSTROUTING -s "$A.2/32" -o "$OUT" -j MASQUERADE
    unrule filter FORWARD -i "$OUT" -o "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    unrule filter FORWARD -i "$V" -o "$OUT" -j ACCEPT
    unrule filter FORWARD -i "$V" -p tcp --dport 25 -j REJECT
    for n in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16; do unrule filter FORWARD -i "$V" -d "$n" -j REJECT; done
    unrule filter INPUT -i "$V" -j REJECT
    unrule filter INPUT -i "$V" -p tcp -m multiport --dports 80,443 -j ACCEPT
    unrule filter INPUT -i "$V" -d 10.0.0.0/8 -j REJECT
    unrule filter INPUT -i "$V" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ip link del "$V" 2>/dev/null || true
    ip netns del "$NS" 2>/dev/null || true
    ;;
  *) echo "usage : reseau-espace.sh ouvrir | fermer <numéro>" >&2; exit 2 ;;
esac
