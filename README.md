<div align="center">

<img src=".github/assets/banner.svg" alt="korektup: Dead simple, fully encrypted Coolify backups" width="100%">

<br>

[![Release](https://img.shields.io/github/v/release/lgicc/korektup?style=for-the-badge&color=7c3aed&labelColor=1e1b2e)](https://github.com/lgicc/korektup/releases/latest)
[![Tests](https://img.shields.io/github/actions/workflow/status/lgicc/korektup/ci.yml?branch=main&style=for-the-badge&label=tests&labelColor=1e1b2e)](https://github.com/lgicc/korektup/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-22d3ee?style=for-the-badge&labelColor=1e1b2e)](LICENSE)
[![Stars](https://img.shields.io/github/stars/lgicc/korektup?style=for-the-badge&color=f59e0b&labelColor=1e1b2e)](https://github.com/lgicc/korektup/stargazers)

**One command. One setup wizard. From then on your [Coolify](https://coolify.io) server backs itself up every night –<br>encrypted with [restic](https://restic.net) to a [Hetzner Storage Box](https://www.hetzner.com/storage/storage-box).**

```bash
curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
```

[Quick start](#-quick-start) •
[Features](#-features) •
[How it works](#-how-it-works) •
[Restore](#-restore) •
[FAQ](#-faq)

**English** · [Deutsch](README.de.md)

</div>

<br>

## ⚡ Quick start

On your Coolify server, as root via SSH:

```bash
curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
```

The setup wizard asks a few questions – Storage Box, password, what to back up, schedule – shows you a summary and then does everything else on its own. **Done.** From now on a backup runs every night.

<br>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔐 Encrypted before it leaves the server
restic encrypts and deduplicates every backup. The Storage Box only ever sees noise, and each night only what changed is transferred.

</td>
<td width="50%" valign="top">

### 🔎 Finds what matters on its own
Coolify data, Docker volumes and bind mounts are detected automatically and sorted the way Coolify shows them: **project › environment › app/service/database › its folders** (configuration, volumes, bind mounts, Coolify's database dumps). The grouping comes from the labels Coolify puts on every container. Everything starts selected; deselect a whole project, an environment, one resource or a single folder. Anything new that turns up later is backed up by default.

</td>
</tr>
<tr>
<td valign="top">

### 🆕 New apps are included automatically
A nightly scan adds newly deployed apps and volumes to the backup. You never have to think about it again.

</td>
<td valign="top">

### 📬 E-mail reports
Optional, set up any time under Settings: after every backup or only when something goes wrong – result, duration, data size, free space and what changed. A backup that hangs is reported too, and a heartbeat URL (healthchecks.io, Uptime Kuma) alerts you when backups stop altogether.

</td>
</tr>
<tr>
<td valign="top">

### 🗓️ Smart retention
7 daily, 4 weekly, 6 monthly and 1 yearly snapshot, plus a weekly integrity check that reads a different part of the data each time – so all of it gets read in turn. All adjustable in the menu.

</td>
<td valign="top">

### 🧱 Just one binary
No dependencies, no Node, no Python, no extra container. Runs on x86_64 and ARM.

</td>
</tr>
<tr>
<td valign="top">

### 🧪 Try it risk-free
`DEV=1 korektup` simulates the complete setup and shows every change without touching anything.

</td>
<td valign="top">

### ⬆️ Updates itself
`korektup upgrade` fetches the latest version, verifies it and adapts whatever is needed. Your settings stay as they are. If you like, switch on **automatic updates** under Settings (off by default): korektup then checks once a night shortly before the backup, by default only within the current major version, and mentions the update in the next report.

</td>
</tr>
</table>

<br>

## 🧭 How it works

```mermaid
flowchart LR
    A["🖥️ Coolify server<br/><sub>apps · databases · volumes</sub>"] -->|"🔐 restic over SSH<br/>encrypted & deduplicated"| B[("☁️ Hetzner<br/>Storage Box")]
    C["⏰ every night"] -.-> A
    A -.->|"📬 report"| D["✉️ your inbox"]
```

The setup wizard asks everything up front, shows a review and then handles everything you would otherwise piece together by hand:

| | Step | |
|:-:|---|---|
| 🔑 | **SSH access** | create a key, verify the host key against Hetzner's fingerprints, upload the key |
| 📦 | **restic** | install the latest version, create the repository, generate a password |
| 📂 | **Selection** | scan folders and volumes and choose what to include |
| ⏰ | **Schedule** | create the backup script and cron jobs, run a test backup right away if you like |

What is already in place is detected and skipped. Afterwards `korektup` opens a small menu – status, *back up now*, *restore*, settings (including e-mail reports and the exclude list) – and `korektup setup` runs the wizard again with your current answers prefilled.

The interface speaks **English** and **German**. It follows your system locale; set it in the settings or with `KOREKTUP_LANG=de`.

<br>

## 💻 Commands

```bash
korektup              # first start: setup wizard · afterwards: menu (status, back up now, settings)
korektup setup        # run the setup wizard again (current answers prefilled)
korektup --status     # state at a glance, in well under a second (exit code 1 on problems → ideal for monitoring)
korektup --status --full   # the same, plus Storage Box login and repository check
korektup upgrade      # update korektup and restic to the latest version
korektup uninstall    # remove korektup from this server (the backups stay on the Storage Box)
```

<br>

## ♻️ Restore

In the menu: **`korektup` → Restore**. Pick a backup, then everything or a single folder/file (you can browse the backup), and where it goes:

- **into a new folder** (recommended) – nothing is overwritten, you copy back what you need;
- **back to the original place** – the backed-up files replace the current ones, files added since stay;
- **back to the original place, exactly** – additionally deletes what was not in the backup, so the folder looks exactly like at backup time (restic 0.17+). A dry run first shows how many files would be deleted, and only the chosen folders are ever touched.

Before it starts, korektup checks that there is enough free space. For a restore to the original place it stops the containers that use the data (and starts them again afterwards, also after an error), and the nightly backup waits until the restore is done. The restored files are verified afterwards.

By hand, with restic directly:

```bash
source /opt/korektup/restic.env
restic snapshots                                  # list all snapshots
restic restore latest --target /tmp/restore       # restore the latest snapshot
```

> [!IMPORTANT]
> **Keep the recovery info outside the server** (Settings → Recovery info): Storage Box access, repository and the restic password, plus the steps below. Without the password nobody can read the backups – not even you. `c` copies it all for your password manager.

> [!TIP]
> A backup is only good once a restore works. Try it once while everything is running.

### 🆘 Server lost?

1. Set up a new server and install korektup on it (the command at the top).
2. In the wizard, enter the **same Storage Box** and choose **"Enter my own password"** with the password from your recovery info. (Picked "generate" by mistake? korektup notices that the existing backups need another password and asks for it.)
3. korektup finds the old server's backups and asks whether this server replaces it. Say **yes**: the new server continues the same history, and the retention keeps thinning out the old snapshots instead of keeping them forever.
4. Install Coolify on the new server (same version as before, if you know it).
5. **`korektup` → Restore** → the newest backup → everything → **back to the original place, exactly**. korektup stops the containers that use the data and starts them again afterwards.
6. In Coolify, check the apps and redeploy them where needed – their volumes keep their names, so they use the restored data.

Without korektup, any machine with restic can read the backups: `restic -r sftp://USER@HOST:23/PATH snapshots` (the recovery info has the exact line).

<br>

## 🧩 Fine-tuning

All under **`korektup` → Settings**:

- **Own folders** – back up folders outside Coolify too (e.g. `/srv/data`, `/etc/nginx`), in addition to what the scan found.
- **Stop during backup** – containers (typically databases) that are stopped while restic reads their data and started again right after. Their files are then consistent instead of a copy taken while writing; the app is offline for that time. Coolify's own database dumps (`/data/coolify/backups`) are the alternative that needs no downtime.
- **Own scripts** – `/opt/korektup/hooks/pre-backup` runs before every backup (e.g. a database dump into a backed-up folder; an exit code ≠ 0 cancels the backup and reports it), `post-backup` runs afterwards – always, also after a failure. Both must belong to root with `chmod 700`; they get `KOREKTUP_STATUS` (`ok`/`warn`/`fail`) and `KOREKTUP_SNAPSHOT`. Settings can create empty templates.
- The dashboard shows how much space is left on the Storage Box – yellow from 80 %, red from 90 %.

<br>

## 🛡️ Security

korektup runs as root, so it is built accordingly carefully:

- Program, keys and credentials are stored under `/opt/korektup`, readable for root only.
- Host keys are checked against Hetzner's published fingerprints before the first connection; a key that does not match them is shown to you and only trusted if you confirm it.
- Updates of korektup – and the first install via `install.sh` – are only installed if their checksums are **signed** with the release key built into korektup. The key is kept offline, not on GitHub – a hijacked GitHub account alone cannot push code onto your server. (The install script itself comes from GitHub: if you want to be sure, compare it with the one in the repository before piping it into bash.)
- restic downloads are checked against restic's SHA256SUMS **and the GPG signature** of the restic developers.
- Automatic updates of korektup are opt-in; restic is kept up to date by default (switch off under Settings). If a new korektup version cannot finish its update, the previous one is restored automatically. Going back to an older version otherwise only happens on purpose: Settings → Version.
- Updates and backups never overlap: an update waits until a running backup has finished, a backup that starts during an update waits for it.
- Passwords never end up on the command line or in the log, e-mails are only sent over TLS.
- Own scripts (hooks) only run if they belong to root and nobody else can write them.
- If two servers ever back up under the same name (e.g. the old server still runs after a move), korektup pauses the cleanup instead of letting one server's retention delete the other's backups.

Found a vulnerability? Please do **not** open an issue – report it privately via [Security Advisories](https://github.com/lgicc/korektup/security/advisories/new).

<br>

## ❓ FAQ

<details>
<summary><b>Does it work with storage other than a Hetzner Storage Box?</b></summary>
<br>
Right now korektup is tailored to the Storage Box (SSH key upload, host key check, disk space report). Other targets are conceivable – an issue describing your use case helps.
</details>

<details>
<summary><b>Are databases backed up consistently?</b></summary>
<br>
Use Coolify's scheduled database backups (per database: <i>Backups</i>). Coolify creates them with the database's own dump tool (<code>pg_dump</code>, <code>mysqldump</code>, <code>mongodump</code>) – that works while the database is running and still gives a consistent state. The dumps land in <code>/data/coolify/backups</code>, which korektup backs up with everything else. The raw database volumes are backed up too, but copied while running they are only a fallback: files read over minutes while the database keeps writing are not guaranteed to fit together. A database without Coolify backups therefore has no reliable backup.
</details>

<details>
<summary><b>What does it cost?</b></summary>
<br>
korektup is free and open source. You only pay for your Storage Box at Hetzner.
</details>

<details>
<summary><b>Can I remove korektup again?</b></summary>
<br>
Yes: <code>korektup uninstall</code> (or Settings → Uninstall). It shows you the repository password one last time, then removes the schedule, the program, keys, password, SSH config entry, cache and log – and, if you like, korektup's key on the Storage Box and restic. Your backups on the Storage Box stay where they are.
</details>

<details>
<summary><b>Can I add another language?</b></summary>
<br>
Gladly! All texts live in <code>src/i18n/en.json</code>. Copy it to <code>xx.json</code>, translate it and register it in <code>src/i18n/index.ts</code> – the compiler and the tests tell you if a key or placeholder is missing. See <a href="CONTRIBUTING.md">CONTRIBUTING.md</a>.
</details>

<br>

## 🤝 Contributing

Ideas, bugs and pull requests are very welcome – see [CONTRIBUTING.md](CONTRIBUTING.md). All you need to get started is [Bun](https://bun.sh):

```bash
bun install && bun run dev    # starts the setup in simulation mode – on Windows & macOS too
```

If korektup saves you work, the project is happy about a ⭐.

<br>

---

<div align="center">

**[MIT](LICENSE)** · Built with ☕ by **[Daniel Amzovski](https://daniel.amzovski.de)**

<sub>Not an official project of Coolify or Hetzner.</sub>

</div>
