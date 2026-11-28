<div align="center">

<img src=".github/assets/banner.svg" alt="korektup: Dead simple, fully encrypted Coolify backups" width="100%">

<br>

[![Release](https://img.shields.io/github/v/release/lgicc/korektup?style=for-the-badge&color=7c3aed&labelColor=1e1b2e)](https://github.com/lgicc/korektup/releases/latest)
[![Tests](https://img.shields.io/github/actions/workflow/status/lgicc/korektup/ci.yml?branch=main&style=for-the-badge&label=tests&labelColor=1e1b2e)](https://github.com/lgicc/korektup/actions/workflows/ci.yml)
[![Lizenz](https://img.shields.io/badge/lizenz-MIT-22d3ee?style=for-the-badge&labelColor=1e1b2e)](LICENSE)
[![Stars](https://img.shields.io/github/stars/lgicc/korektup?style=for-the-badge&color=f59e0b&labelColor=1e1b2e)](https://github.com/lgicc/korektup/stargazers)

**Ein Befehl. Ein Setup-Assistent. Danach sichert sich dein [Coolify](https://coolify.io)-Server jede Nacht selbst –<br>verschlüsselt mit [restic](https://restic.net) auf eine [Hetzner Storage Box](https://www.hetzner.com/storage/storage-box).**

```bash
curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
```

[Schnellstart](#-schnellstart) •
[Features](#-features) •
[So funktioniert's](#-so-funktionierts) •
[Wiederherstellen](#-wiederherstellen) •
[FAQ](#-faq)

[English](README.md) · **Deutsch**

</div>

<br>

## ⚡ Schnellstart

Per SSH als root auf deinem Coolify-Server:

```bash
curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
```

Der Einrichtungsassistent stellt ein paar Fragen – Storage Box, Passwort, was gesichert wird, Zeitplan – zeigt dir einen Überblick und erledigt danach alles Weitere selbst. **Fertig.** Ab jetzt läuft jede Nacht ein Backup.

<br>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔐 Verschlüsselt, bevor es den Server verlässt
restic verschlüsselt und dedupliziert jedes Backup. Die Storage Box sieht nur Datensalat, und jede Nacht wird nur übertragen, was sich geändert hat.

</td>
<td width="50%" valign="top">

### 🔎 Findet selbst, was wichtig ist
Coolify-Daten, Docker-Volumes und Bind-Mounts werden automatisch erkannt und so sortiert, wie Coolify sie zeigt: **Projekt › Umgebung › App/Service/Datenbank › ihre Ordner** (Konfiguration, Volumes, Bind-Mounts, Coolifys Datenbank-Dumps). Die Zuordnung kommt aus den Labels, die Coolify an jeden Container hängt. Alles ist vorausgewählt; abwählen kannst du ein ganzes Projekt, eine Umgebung, eine Ressource oder einen einzelnen Ordner. Was später neu dazukommt, wird standardmäßig mitgesichert.

</td>
</tr>
<tr>
<td valign="top">

### 🆕 Neue Apps sind automatisch dabei
Ein nächtlicher Scan nimmt neu deployte Apps und Volumes ins Backup auf. Du musst nie wieder daran denken.

</td>
<td valign="top">

### 📬 Berichte per E-Mail
Optional, jederzeit in den Einstellungen einzurichten: nach jedem Backup oder nur, wenn etwas schiefgeht – Ergebnis, Dauer, Datenmenge, freier Speicher und was sich geändert hat. Auch ein hängendes Backup wird gemeldet, und eine Heartbeat-URL (healthchecks.io, Uptime Kuma) schlägt Alarm, wenn Backups ganz ausbleiben.

</td>
</tr>
<tr>
<td valign="top">

### 🗓️ Intelligente Aufbewahrung
7 tägliche, 4 wöchentliche, 6 monatliche und 1 jährlicher Stand, dazu eine wöchentliche Integritätsprüfung, die jedes Mal einen anderen Teil der Daten liest – so werden reihum alle Daten gelesen. Alles im Menü anpassbar.

</td>
<td valign="top">

### 🧱 Nur ein Binary
Keine Abhängigkeiten, kein Node, kein Python, kein extra Container. Läuft auf x86_64 und ARM.

</td>
</tr>
<tr>
<td valign="top">

### 🧪 Gefahrlos ausprobieren
`DEV=1 korektup` simuliert das komplette Setup und zeigt jede Änderung an, ohne etwas anzufassen.

</td>
<td valign="top">

### ⬆️ Aktualisiert sich selbst
`korektup upgrade` lädt die neueste Version, prüft sie und passt alles Nötige an. Deine Einstellungen bleiben, wie sie sind. Wenn du willst, schaltest du unter Einstellungen **automatische Updates** ein (standardmäßig aus): korektup prüft dann jede Nacht kurz vor dem Backup, standardmäßig nur innerhalb der aktuellen Hauptversion, und erwähnt das Update im nächsten Bericht.

</td>
</tr>
</table>

<br>

## 🧭 So funktioniert's

```mermaid
flowchart LR
    A["🖥️ Coolify-Server<br/><sub>Apps · Datenbanken · Volumes</sub>"] -->|"🔐 restic über SSH<br/>verschlüsselt & dedupliziert"| B[("☁️ Hetzner<br/>Storage Box")]
    C["⏰ jede Nacht"] -.-> A
    A -.->|"📬 Bericht"| D["✉️ dein Postfach"]
```

Der Einrichtungsassistent fragt alles vorab ab, zeigt einen Überblick und erledigt dann alles, was du sonst von Hand zusammensuchen würdest:

| | Schritt | |
|:-:|---|---|
| 🔑 | **SSH-Zugang** | Key erzeugen, Host-Key gegen Hetzners Fingerprints prüfen, Key hochladen |
| 📦 | **restic** | neueste Version installieren, Repository anlegen, Passwort erzeugen |
| 📂 | **Auswahl** | Ordner und Volumes scannen und auswählen, was mit soll |
| ⏰ | **Zeitplan** | Backup-Skript und Cronjobs anlegen, auf Wunsch sofort ein Test-Backup |

Was schon eingerichtet ist, wird erkannt und übersprungen. Danach öffnet `korektup` ein kleines Menü – Status, *Jetzt sichern*, *Wiederherstellen*, Einstellungen (inklusive E-Mail-Berichten und Ausnahmeliste) – und `korektup setup` startet den Assistenten erneut, mit deinen aktuellen Antworten vorausgefüllt.

Die Oberfläche spricht **Deutsch** und **Englisch**. Sie folgt der Sprache deines Systems; umstellen kannst du sie in den Einstellungen oder mit `KOREKTUP_LANG=de`.

<br>

## 💻 Befehle

```bash
korektup              # erster Start: Einrichtungsassistent · danach: Menü (Status, jetzt sichern, Einstellungen)
korektup setup        # Einrichtungsassistent erneut starten (aktuelle Antworten vorausgefüllt)
korektup --status     # Zustand auf einen Blick, in deutlich unter einer Sekunde (Exit-Code 1 bei Problemen → ideal fürs Monitoring)
korektup --status --full   # dasselbe plus Storage-Box-Login und Repository-Prüfung
korektup upgrade      # korektup und restic auf die neueste Version aktualisieren
korektup uninstall    # korektup von diesem Server entfernen (die Backups bleiben auf der Storage Box)
```

<br>

## ♻️ Wiederherstellen

Im Menü: **`korektup` → Wiederherstellen**. Backup wählen, dann alles oder einen einzelnen Ordner bzw. eine Datei (du kannst im Backup stöbern), und wohin:

- **in einen neuen Ordner** (empfohlen) – nichts wird überschrieben, du kopierst zurück, was du brauchst;
- **zurück an den Originalort** – die gesicherten Dateien ersetzen die aktuellen, seitdem hinzugekommene bleiben;
- **zurück an den Originalort, exakt** – löscht zusätzlich, was nicht im Backup war, sodass der Ordner genau wie zum Backup-Zeitpunkt aussieht (restic 0.17+). Ein Probelauf zeigt vorher, wie viele Dateien gelöscht würden, und es werden nur die gewählten Ordner angefasst.

Vor dem Start prüft korektup, ob genug Platz frei ist. Bei einer Wiederherstellung an den Originalort stoppt es die Container, die die Daten nutzen (und startet sie danach wieder, auch nach einem Fehler), und das nächtliche Backup wartet, bis die Wiederherstellung fertig ist. Die wiederhergestellten Dateien werden danach geprüft.

Von Hand, direkt mit restic:

```bash
source /opt/korektup/restic.env
restic snapshots                                  # alle Stände anzeigen
restic restore latest --target /tmp/restore       # neuesten Stand wiederherstellen
```

> [!IMPORTANT]
> **Bewahre die Notfalldaten außerhalb des Servers auf** (Einstellungen → Notfalldaten): Storage-Box-Zugang, Repository und das restic-Passwort, dazu die Schritte unten. Ohne das Passwort kann niemand die Backups lesen, auch du nicht. `c` kopiert alles für deinen Passwort-Manager.

> [!TIP]
> Ein Backup ist erst gut, wenn der Restore klappt. Probier es einmal aus, solange alles läuft.

### 🆘 Server weg?

1. Neuen Server aufsetzen und korektup installieren (der Befehl ganz oben).
2. Im Assistenten **dieselbe Storage Box** angeben und **„Eigenes Passwort eingeben“** mit dem Passwort aus den Notfalldaten wählen. (Aus Versehen „generieren“ gewählt? korektup merkt, dass die vorhandenen Backups ein anderes Passwort brauchen, und fragt danach.)
3. korektup findet die Backups des alten Servers und fragt, ob dieser Server ihn ersetzt. Mit **Ja** führt der neue Server dieselbe Historie fort, und die Aufbewahrung dünnt auch die alten Snapshots weiter aus, statt sie ewig zu behalten.
4. Coolify auf dem neuen Server installieren (dieselbe Version wie vorher, falls bekannt).
5. **`korektup` → Wiederherstellen** → neuestes Backup → alles → **zurück an den Originalort, exakt**. korektup stoppt die Container, die die Daten nutzen, und startet sie danach wieder.
6. In Coolify die Apps prüfen und bei Bedarf neu deployen – ihre Volumes behalten ihre Namen und nutzen so die wiederhergestellten Daten.

Ohne korektup kann jeder Rechner mit restic die Backups lesen: `restic -r sftp://USER@HOST:23/PFAD snapshots` (die genaue Zeile steht in den Notfalldaten).

<br>

## 🧩 Feinschliff

Alles unter **`korektup` → Einstellungen**:

- **Eigene Ordner** – auch Ordner außerhalb von Coolify sichern (z. B. `/srv/data`, `/etc/nginx`), zusätzlich zu dem, was der Scan gefunden hat.
- **Während Backup stoppen** – Container (meist Datenbanken), die gestoppt werden, während restic ihre Daten liest, und gleich danach wieder starten. Ihre Dateien sind dann konsistent statt einer Kopie mitten im Schreiben; die App ist so lange offline. Ohne Ausfallzeit geht es mit Coolifys eigenen Datenbank-Dumps (`/data/coolify/backups`).
- **Eigene Skripte** – `/opt/korektup/hooks/pre-backup` läuft vor jedem Backup (z. B. ein Datenbank-Dump in einen gesicherten Ordner; ein Exit-Code ≠ 0 bricht das Backup ab und meldet es), `post-backup` läuft danach – immer, auch nach einem Fehler. Beide müssen root gehören und `chmod 700` haben; sie bekommen `KOREKTUP_STATUS` (`ok`/`warn`/`fail`) und `KOREKTUP_SNAPSHOT`. Die Einstellungen können leere Vorlagen anlegen.
- Das Dashboard zeigt, wie viel Platz auf der Storage Box noch frei ist – gelb ab 80 %, rot ab 90 %.

<br>

## 🛡️ Sicherheit

korektup läuft als root, deshalb ist es entsprechend vorsichtig gebaut:

- Programm, Schlüssel und Zugangsdaten liegen nur für root lesbar unter `/opt/korektup`.
- Host-Keys werden vor der ersten Verbindung mit den veröffentlichten Fingerprints von Hetzner verglichen; ein Schlüssel, der nicht passt, wird dir gezeigt und nur vertraut, wenn du ihn bestätigst.
- Updates von korektup – und die Erstinstallation per `install.sh` – werden nur installiert, wenn ihre Prüfsummen mit dem in korektup eingebauten Release-Schlüssel **signiert** sind. Der Schlüssel liegt offline, nicht bei GitHub – ein gekaperter GitHub-Account allein kann keinen Code auf deinen Server bringen. (Das Installationsskript selbst kommt von GitHub: Wer sichergehen will, vergleicht es vor dem Ausführen mit dem im Repository.)
- restic-Downloads werden gegen die SHA256SUMS von restic **und die GPG-Signatur** der restic-Entwickler geprüft.
- Automatische Updates von korektup musst du selbst einschalten; restic wird standardmäßig aktuell gehalten (abschaltbar in den Einstellungen). Kann eine neue korektup-Version ihr Update nicht abschließen, wird automatisch die vorherige wiederhergestellt. Ansonsten geht es nur bewusst zu einer älteren Version zurück: Einstellungen → Version.
- Updates und Backups laufen nie gleichzeitig: Ein Update wartet, bis ein laufendes Backup fertig ist, ein Backup, das während eines Updates startet, wartet auf dieses.
- Passwörter landen nie auf der Kommandozeile oder im Log, E-Mails werden nur über TLS versendet.
- Eigene Skripte (Hooks) laufen nur, wenn sie root gehören und sonst niemand sie schreiben darf.
- Sichern je zwei Server unter demselben Namen (z. B. läuft der alte Server nach einem Umzug noch), pausiert korektup das Aufräumen, statt dass die Aufbewahrung des einen die Backups des anderen löscht.

Eine Sicherheitslücke gefunden? Bitte **nicht** als Issue melden, sondern vertraulich über [Security Advisories](https://github.com/lgicc/korektup/security/advisories/new).

<br>

## ❓ FAQ

<details>
<summary><b>Funktioniert das auch mit anderem Speicher als der Hetzner Storage Box?</b></summary>
<br>
Aktuell ist korektup auf die Storage Box zugeschnitten (SSH-Key-Upload, Host-Key-Prüfung, Speicherplatzanzeige). Andere Ziele sind denkbar – ein Issue mit deinem Anwendungsfall hilft.
</details>

<details>
<summary><b>Sind Datenbanken konsistent gesichert?</b></summary>
<br>
Nutze die geplanten Datenbank-Backups von Coolify (pro Datenbank: <i>Backups</i>). Coolify erstellt sie mit dem Dump-Werkzeug der Datenbank (<code>pg_dump</code>, <code>mysqldump</code>, <code>mongodump</code>) – das geht im laufenden Betrieb und ergibt trotzdem einen konsistenten Stand. Die Dumps landen in <code>/data/coolify/backups</code>, und korektup sichert sie mit allem anderen. Die rohen Datenbank-Volumes werden auch gesichert, im laufenden Betrieb kopiert sind sie aber nur eine Rückfallebene: Dateien, die über Minuten gelesen werden, während die Datenbank weiterschreibt, passen nicht garantiert zusammen. Eine Datenbank ohne Coolify-Backups hat deshalb kein verlässliches Backup.
</details>

<details>
<summary><b>Was kostet das?</b></summary>
<br>
korektup ist kostenlos und Open Source. Du zahlst nur deine Storage Box bei Hetzner.
</details>

<details>
<summary><b>Kann ich korektup wieder entfernen?</b></summary>
<br>
Ja: <code>korektup uninstall</code> (oder Einstellungen → Deinstallieren). Es zeigt dir ein letztes Mal das Repository-Passwort und entfernt dann Zeitplan, Programm, Schlüssel, Passwort, SSH-Config-Eintrag, Cache und Log – auf Wunsch auch korektups Schlüssel auf der Storage Box und restic. Deine Backups auf der Storage Box bleiben erhalten.
</details>

<details>
<summary><b>Kann ich eine weitere Sprache beisteuern?</b></summary>
<br>
Sehr gern! Alle Texte stehen in <code>src/i18n/en.json</code>. Kopiere die Datei nach <code>xx.json</code>, übersetze sie und trage sie in <code>src/i18n/index.ts</code> ein – Compiler und Tests melden, wenn ein Schlüssel oder Platzhalter fehlt. Mehr dazu in <a href="CONTRIBUTING.md">CONTRIBUTING.md</a>.
</details>

<br>

## 🤝 Mitmachen

Ideen, Bugs und Pull Requests sind herzlich willkommen – siehe [CONTRIBUTING.md](CONTRIBUTING.md). Zum Loslegen brauchst du nur [Bun](https://bun.sh):

```bash
bun install && bun run dev    # startet das Setup im Simulationsmodus – auch unter Windows & macOS
```

Wenn dir korektup Arbeit erspart, freut sich das Projekt über einen ⭐.

<br>

---

<div align="center">

**[MIT](LICENSE)** · Gebaut mit ☕ von **[Daniel Amzovski](https://daniel.amzovski.de)**

<sub>Kein offizielles Projekt von Coolify oder Hetzner.</sub>

</div>
