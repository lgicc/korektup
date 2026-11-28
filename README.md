<div align="center">

<img src=".github/assets/banner.svg" alt="korektup: Dead simple, fully encrypted Coolify backups" width="100%">

[![Release](https://img.shields.io/github/v/release/lgicc/korektup?style=for-the-badge&color=7c3aed&labelColor=1e1b2e)](https://github.com/lgicc/korektup/releases/latest)
[![Tests](https://img.shields.io/github/actions/workflow/status/lgicc/korektup/ci.yml?branch=main&style=for-the-badge&label=tests&labelColor=1e1b2e)](https://github.com/lgicc/korektup/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-22d3ee?style=for-the-badge&labelColor=1e1b2e)](LICENSE)

Nightly, encrypted backups of your [Coolify](https://coolify.io) server to a [Hetzner Storage Box](https://www.hetzner.com/storage/storage-box), powered by [restic](https://restic.net).

**English** · [Deutsch](README.de.md)

</div>

## Install

On your Coolify server, as root:

```bash
curl -fsSL https://github.com/lgicc/korektup/releases/latest/download/install.sh | sudo bash
```

A setup wizard asks for your Storage Box, password, what to back up and the schedule, and then sets everything up: SSH key, restic, repository and cron.

## Features

- 🔐 **Encrypted**: the Storage Box only sees noise
- 🔎 **Finds everything**: every app, volume and database, and new apps are added automatically
- 📬 **Reports**: e-mail and heartbeat alerts
- 🗓️ **Retention**: daily, weekly, monthly, yearly
- 🧱 **One binary**: no dependencies, x86_64 and ARM
- ⬆️ **Self-updating**: signed updates, settings kept
- 🌍 **English and German**: follows your locale, or set `KOREKTUP_LANG=de`

## Usage

```bash
korektup                   # menu: status, back up now, restore, settings
korektup setup             # run the wizard again
korektup --status          # quick health check, exit code 1 on problems (for monitoring)
korektup --status --full   # also checks the Storage Box and repository
korektup upgrade           # update korektup and restic
korektup uninstall         # remove korektup (backups stay on the Storage Box)
```

Settings let you add your own folders, stop containers during the backup and add pre/post-backup hooks (`/opt/korektup/hooks/`).

> [!IMPORTANT]
> **Save the recovery info somewhere off the server** (Settings → Recovery info). Without the restic password nobody can read the backups, not even you.

> [!NOTE]
> For consistent databases, turn on Coolify's scheduled database backups. korektup backs up their dumps in `/data/coolify/backups`. Raw volumes copied while the database is running are only a fallback.

## Restore

**`korektup` → Restore**: pick a snapshot, everything or single files, and a target: a new folder, or the original place. When restoring to the original place, korektup stops the affected containers and starts them again afterwards.

**Server lost?** Install korektup on the new server, enter the same Storage Box and your restic password, confirm that it replaces the old server, install Coolify and restore the newest snapshot to the original place.

Without korektup, any machine with restic can read the backups:

```bash
restic -r sftp://USER@HOST:23/PATH snapshots
```

## Security

Everything lives in `/opt/korektup` and is readable only by root. Host keys are checked against Hetzner's fingerprints. Updates are only installed if they are signed with an offline release key, and restic downloads are checked against their GPG signature.

Report vulnerabilities privately via [Security Advisories](https://github.com/lgicc/korektup/security/advisories/new), not as an issue.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). You only need [Bun](https://bun.sh):

```bash
bun install && bun run dev    # simulation mode, works on Windows and macOS too
```

## License

[MIT](LICENSE) · by [Daniel Amzovski](https://daniel.amzovski.de) · Not an official project of Coolify or Hetzner.
