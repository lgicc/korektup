<div align="center">

<img src=".github/assets/banner.svg" alt="korektup: Dead simple, fully encrypted Coolify backups" width="100%">

[![Release](https://img.shields.io/github/v/release/lgicc/korektup?style=for-the-badge&color=7c3aed&labelColor=1e1b2e)](https://github.com/lgicc/korektup/releases/latest)
[![Tests](https://img.shields.io/github/actions/workflow/status/lgicc/korektup/ci.yml?branch=main&style=for-the-badge&label=tests&labelColor=1e1b2e)](https://github.com/lgicc/korektup/actions/workflows/ci.yml)
[![Lizenz](https://img.shields.io/badge/lizenz-MIT-22d3ee?style=for-the-badge&labelColor=1e1b2e)](LICENSE)

Nächtliche, verschlüsselte Backups deines [Coolify](https://coolify.io)-Servers auf eine [Hetzner Storage Box](https://www.hetzner.com/storage/storage-box), mit [restic](https://restic.net).

[English](README.md) · **Deutsch**

</div>

## Installation

Auf deinem Coolify-Server, als root:

```bash
curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
```

Ein Assistent fragt nach Storage Box, Passwort, was gesichert wird und Zeitplan, und richtet dann alles ein: SSH-Schlüssel, restic, Repository und Cron.

## Features

- 🔐 **Verschlüsselt**: die Storage Box sieht nur Datensalat
- 🔎 **Findet alles**: jede App, jedes Volume, jede DB, neue Apps sind automatisch dabei
- 📬 **Berichte**: E-Mail und Heartbeat-Alarm
- 🗓️ **Aufbewahrung**: täglich, wöchentlich, monatlich, jährlich
- 🧱 **Ein Binary**: keine Abhängigkeiten, x86_64 und ARM
- ⬆️ **Aktualisiert sich**: signierte Updates, Einstellungen bleiben
- 🌍 **Deutsch und Englisch**: folgt der Systemsprache, oder `KOREKTUP_LANG=en`

## Benutzung

```bash
korektup                   # Menü: Status, jetzt sichern, wiederherstellen, Einstellungen
korektup setup             # Assistent erneut starten
korektup --status          # schneller Check, Exit-Code 1 bei Problemen (fürs Monitoring)
korektup --status --full   # prüft zusätzlich Storage Box und Repository
korektup upgrade           # korektup und restic aktualisieren
korektup uninstall         # korektup entfernen (Backups bleiben auf der Storage Box)
```

In den Einstellungen kannst du eigene Ordner hinzufügen, Container während des Backups stoppen und Pre/Post-Backup-Hooks anlegen (`/opt/korektup/hooks/`).

> [!IMPORTANT]
> **Bewahre die Notfalldaten außerhalb des Servers auf** (Einstellungen → Notfalldaten). Ohne das restic-Passwort kann niemand die Backups lesen, auch du nicht.

> [!NOTE]
> Für konsistente Datenbanken schalte die geplanten Datenbank-Backups in Coolify ein. korektup sichert deren Dumps in `/data/coolify/backups`. Rohe Volumes, die im laufenden Betrieb kopiert werden, sind nur ein Notnagel.

## Wiederherstellen

**`korektup` → Wiederherstellen**: Snapshot wählen, alles oder einzelne Dateien, und das Ziel: ein neuer Ordner oder der Originalort. Beim Originalort stoppt korektup die betroffenen Container und startet sie danach wieder.

**Server weg?** korektup auf dem neuen Server installieren, dieselbe Storage Box und dein restic-Passwort angeben, bestätigen, dass er den alten Server ersetzt, Coolify installieren und den neuesten Snapshot an den Originalort zurückspielen.

Ohne korektup kann jeder Rechner mit restic die Backups lesen:

```bash
restic -r sftp://USER@HOST:23/PFAD snapshots
```

## Sicherheit

Alles liegt in `/opt/korektup` und ist nur für root lesbar. Host-Keys werden gegen Hetzners Fingerprints geprüft. Updates werden nur installiert, wenn sie mit einem offline gehaltenen Release-Schlüssel signiert sind, restic-Downloads werden gegen ihre GPG-Signatur geprüft.

Sicherheitslücken bitte privat über [Security Advisories](https://github.com/lgicc/korektup/security/advisories/new) melden, nicht als Issue.

## Mitmachen

Siehe [CONTRIBUTING.md](CONTRIBUTING.md). Du brauchst nur [Bun](https://bun.sh):

```bash
bun install && bun run dev    # Simulationsmodus, läuft auch unter Windows und macOS
```

## Lizenz

[MIT](LICENSE) · von [Daniel Amzovski](https://daniel.amzovski.de) · Kein offizielles Projekt von Coolify oder Hetzner.
