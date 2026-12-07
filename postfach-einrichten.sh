#!/usr/bin/env bash
# Richtet das Rechnungs-Postfach (und optional Fakturio) für die KI-Zentrale ein.
# Testet die Logins und schreibt die Werte in die lokale .env. Passwörter werden nicht angezeigt.
set -euo pipefail
cd "$(dirname "$0")"
echo "== Rechnungs-Postfach (nur lesend) =="
read -rp "IMAP-Server (z. B. imap.example.com): " HOST
read -rp "Port [993]: " PORT; PORT=${PORT:-993}
read -rp "Benutzer (z. B. office@example.com): " MUSER
read -rsp "Passwort für $MUSER (unsichtbar): " MPASS; echo
echo -n "Teste Postfach-Login ... "
H="$HOST" P="$PORT" U="$MUSER" W="$MPASS" python3 -c '
import imaplib,os,sys
try:
    m=imaplib.IMAP4_SSL(os.environ["H"],int(os.environ["P"]),timeout=20); m.login(os.environ["U"],os.environ["W"]); m.select("INBOX",readonly=True); m.logout(); print("ok")
except Exception as e:
    print("FEHLER:",e); sys.exit(1)'
echo
read -rp "Fakturio-URL (leer lassen, wenn du kein Fakturio nutzt): " FURL
FEMAIL=""; FPASS=""
if [ -n "$FURL" ]; then
  read -rp "Fakturio-E-Mail: " FEMAIL
  read -rsp "Fakturio-Passwort (unsichtbar): " FPASS; echo
fi
touch .env; chmod 600 .env
H="$HOST" P="$PORT" U="$MUSER" W="$MPASS" FU="$FURL" E="$FEMAIL" F="$FPASS" python3 -c '
import json,os
def q(v):
    if "\x27" not in v: return "\x27"+v+"\x27"
    return "\""+v.replace("\\","\\\\").replace("\"","\\\"").replace("$","$$")+"\""
print("MAILBOXES="+q(json.dumps([{"host":os.environ["H"],"port":int(os.environ["P"]),"user":os.environ["U"],"pass":os.environ["W"]}])))
print("FAKTURIO_URL="+os.environ["FU"])
print("FAKTURIO_EMAIL="+q(os.environ["E"]))
print("FAKTURIO_PASSWORD="+q(os.environ["F"]))' > .env.mail
grep -vE "^(MAILBOXES|FAKTURIO_URL|FAKTURIO_EMAIL|FAKTURIO_PASSWORD)=" .env > .env.neu || true
cat .env.mail >> .env.neu; rm .env.mail; mv .env.neu .env; chmod 600 .env
echo "In .env gespeichert. Danach neu starten (z. B. docker compose up -d --force-recreate)."
