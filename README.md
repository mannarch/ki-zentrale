# KI-Zentrale

Eine Weboberfläche für ein Team aus KI-Mitarbeitern. Jeder Mitarbeiter hat eine Rolle und eine Arbeitsanweisung
(`skills/.../SKILL.md`). Gibst du einen Auftrag, startet im Hintergrund [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
(`claude -p`) mit dieser Anweisung und deinem Firmenwissen. Ergebnisse landen als Dateien im Ordner `arbeit/`,
Entscheidungen kommen als „Rückfragen“ zu dir.

Alle Firmen, Marken, Personen und Preise in diesem Repository sind **Beispieldaten** (Musterbuch, Musterweb,
Erika Mustermann). Ersetze sie durch deine eigenen.

![Heute: Morgen-Briefing, Ziele und Rückfragen](docs/heute.png)

| KI-Teams | Kanban je Bereich | Rückfragen zum Freigeben |
|---|---|---|
| ![KI-Teams](docs/team.png) | ![Akquise-Board](docs/akquise.png) | ![Rückfragen](docs/rueckfragen.png) |

## Funktionen
- Teams mit Kanban-Spalten (Akquise, Kundenprojekte, Content & Social, Finanzen) und 11 Beispiel-Mitarbeitern
- Mehrere Marken pro Zentrale (`team.json` → `brands`), Marke pro Auftrag wählbar
- Rückfragen zum Freigeben, Ziele, Morgen-Briefing, Verlauf mit Kosten je Auftrag
- Automatik: wiederkehrende Aufträge nach Zeitplan (Seite „Automatik“)
- Übergaben: z. B. Finn findet Leads → Nora schreibt sofort Brief-Entwürfe dazu
- Optional: Mail-Entwürfe per Klick über dein eigenes Postfach senden (SMTP, Kopie in „Gesendet“)
- Optional: Rechnungs-Postfach lesen (IMAP, nur lesend), Theo erkennt Rechnungen, nach Freigabe als Ausgabe in Fakturio
- Optional: Brandforge-Anbindung für Social-Media-Ideen (Mitarbeiter Bruno)

## Schnellstart (lokal)
Voraussetzungen: Node.js 18+ und Claude Code (`claude`), angemeldet.

```bash
npm install          # nur nötig für Mailversand/Postfach
./start.sh           # Windows: start.bat
```
Dann im Browser `http://127.0.0.1:4321` öffnen. Ist Tailscale installiert, lauscht die App zusätzlich auf der Tailscale-IP.

## Mit Docker (Server)
```bash
cp .env.example .env   # CLAUDE_CODE_OAUTH_TOKEN (aus `claude setup-token`) und ZENTRALE_TOKEN eintragen
docker compose up -d --build
```
Die App lauscht auf `127.0.0.1:4321`. Davor gehört ein Reverse-Proxy mit HTTPS (z. B. nginx + certbot).
Mit gesetztem `ZENTRALE_TOKEN` fragt die Oberfläche einmal nach dem Zugangscode.

## Ordner
- `team.json`: Marken, Teams, Spalten und Mitarbeiter (Name, Rolle, Farben, Pfad zur SKILL.md, Übergaben)
- `skills/`: Arbeitsanweisungen, auch direkt in der App bearbeitbar
- `wissen/`: Firmenwissen (`Firmen.md`, `Tonalitaet.md`, `Leads.md`) und je Marke ein Unterordner mit Preisen und Leistungen
- `arbeit/<mitarbeiter>/`: Ergebnisse der Mitarbeiter (nicht im Repository)
- `data/db.json`: Karten, Rückfragen, Ziele, Verlauf, Zeitpläne (nicht im Repository)

## Optionen (Umgebungsvariablen)
| Variable | Bedeutung |
|---|---|
| `PORT` | Port, Standard 4321 |
| `HOST` | Adressen, kommagetrennt, Standard 127.0.0.1 |
| `ZENTRALE_TOKEN` | Zugangscode für die Oberfläche |
| `CLAUDE_MODEL` | z. B. `sonnet` |
| `CLAUDE_BIN` | Pfad zu `claude` |
| `CLAUDE_TOOLS` | erlaubte Werkzeuge, Standard `Read,Write,Edit,Glob,Grep,WebSearch,WebFetch` |
| `EXTRA_DIRS` | weitere Ordner, die die Mitarbeiter lesen dürfen |
| `MAILBOXES` | JSON-Liste mit IMAP-Postfächern (`host`, `port`, `user`, `pass`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SENDER_NAME` | Mailversand |
| `FAKTURIO_URL`, `FAKTURIO_EMAIL`, `FAKTURIO_PASSWORD` | Rechnungen als Ausgabe anlegen |
| `BRANDFORGE_URL`, `BRANDFORGE_PUBLIC`, `BRANDFORGE_PASSWORD` | Brandforge-Anbindung |

`postfach-einrichten.sh` fragt die Postfach- und Fakturio-Zugänge ab, testet sie und schreibt sie in `.env`.

Fakturio und Brandforge sind eigene, selbst gehostete Apps des Autors und nicht öffentlich. Die Anbindungen sind
optional und bleiben ohne die Variablen aus. Sie zeigen, wie man eigene Systeme über ihre API einbindet.

## Sicherheit
- Die Mitarbeiter dürfen nur lesen, schreiben, suchen und im Web recherchieren (kein Terminal).
- Sie schicken nie selbst etwas nach außen. Mails gehen nur raus, wenn du in der Zentrale auf „Senden“ klickst.
- Das Postfach wird nur lesend geöffnet.
- Jeder Auftrag kostet Claude-Nutzung. Automatische Zeitpläne laufen nur, solange die App läuft.

## Lizenz
MIT, siehe `LICENSE`.
