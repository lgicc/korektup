# Contributing to korektup

Thanks for wanting to help! 💜

## Development

All you need is [Bun](https://bun.sh).

```bash
bun install
bun run dev          # DEV=1: simulation, nothing is changed (works on Windows & macOS too)
bun test             # unit tests; on Linux/WSL also real runs of backup.sh with fake restic/curl
bun run typecheck
bun run build        # typecheck + tests + standalone binaries in dist/
```

Try the interface in German with `KOREKTUP_LANG=de bun run dev`. DEV writes nothing, so every start looks like the first one (setup wizard). `KOREKTUP_DEV_MENU=1 bun run dev` opens the menu directly. In DEV, tab fills every input with its example (masked fields get `dev-password`), so you can click through without typing.

There are no runtime dependencies, and it should stay that way.

## Project structure

The code is layered: a module only imports from its own layer or the ones above it in this list, so there are no import cycles. (`ui` must not import `system`; cleanup on exit is registered the other way round, via `onExit()`.)

```
src/
├── main.ts              entry point: argument parsing, locale, dispatch to a command
├── constants.ts         version, repository, all file paths (P), DEV flag
├── i18n/                en.json (source of truth), de.json, type-safe t() / tn()
├── lib/                 pure helpers without side effects: text, format, shell quoting, versions
├── ui/                  full-screen terminal: screen + view stack, page/log, key parser
│   └── widgets/         line editor, input, confirm/select, checkbox list, editable list, form, secret display
├── system/              talks to the OS: processes, files, locks, network, audit log
├── config/              config.json schema + validation, the shared cfg object, labels
├── services/            domain logic: ssh, restic, path scan, mail, self-install
├── generators/          files korektup writes: backup.sh, cron, launcher, restic.env
├── steps/               the 12 setup steps (one file each) plus the engine that runs them
├── screens/             wizard (questions → review → run), menu, settings, e-mail reports, help, summary
└── commands/            interactive (wizard / menu), --rescan, --status, upgrade
tests/                   one test file per area; helpers/sandbox.ts runs backup.sh for real
```

### Adding a setup step

1. Create `src/steps/my-step.ts` with `export const myStep = defineStep({ id, deps, check, run, touches })`.
2. Add the id to `StepId` in `src/steps/types.ts` and the step to `STEPS` in `src/steps/index.ts`.
3. Add `steps.<id>.title`, `.short` and `.desc` (plus your messages) to **every** locale file.

`check()` must be side-effect free and fast; `run(auto)` changes the system. With `auto` (the wizard) it must not ask anything: the answers come from `ask*()` functions in the step file, collected up front and handed over via `preset`. Changes go only through `act()`, `writeFileAct()`, `copyAct()` & co., so DEV mode only *shows* what would happen. If the step needs a question, add it as a section in `src/screens/wizard.ts`.

## Translations

- `src/i18n/en.json` defines every key. A typo in `t("…")` is a compile error.
- Other locales must have exactly the same keys and the same `{placeholders}`; `tests/i18n.test.ts` checks this.
- Plurals use `one` / `other` children and are read with `tn(key, count)`.
- Texts under `script.*` end up in the generated `backup.sh`. Write them as plain text: they are always escaped, so they can never run shell code.

**Adding a language:** copy `en.json` to `xx.json`, translate it, and register it in `CATALOGS` and `LOCALE_NAMES` in `src/i18n/index.ts`.

## Pull requests

- One topic per PR, with a short description of *why*.
- `bun run typecheck` and `bun test` must pass (CI checks this).
- Everything that writes files as root must only be displayed in DEV mode (see above).
- New user-facing text goes into the locale files, never inline.

## Publishing a release (maintainers)

One command, from a clean, pushed `main` (works on Windows, macOS and Linux, needs `bun`, `git` and a logged-in `gh`):

```bash
bun run release 2.1.0        # or: patch | minor | major   (npm run release 2.1.0 works too)
```

The signing key goes into `release-signing.key` in the repo folder (gitignored, keep a copy in your password manager). Other places: `~/.config/korektup/release-signing.key`, `$KOREKTUP_SIGNING_KEY` or a path as 2nd argument.

It checks everything up front (branch, clean tree, in sync with origin, tag is new, signing key readable), asks once, then:

1. bumps `package.json` and `VERSION` in `src/constants.ts`, commits `Release v2.1.0`, tags and pushes,
2. waits for `.github/workflows/release.yml`, which checks tag and version, tests, builds both binaries, writes `SHA256SUMS` and creates a **draft** release with `install.sh` (drafts are invisible to servers),
3. signs `SHA256SUMS` on your machine (`SHA256SUMS.sig`, Ed25519, the key never goes to GitHub), verifies it against the public key in `src/keys.ts`, uploads it and publishes the release. korektup refuses updates without a valid signature.

Do **not** use GitHub's "Draft a new release" button, it publishes an unsigned release. If the workflow fails, the script prints how to delete the tag; rerun with the same version afterwards. To retry only the signing of an existing draft: `bun scripts/sign-release.mjs v2.1.0`. A new key: `npm run generate:release-key`, then sign the next release with the *old* key, since servers only know the new one after updating once.

   Servers pick it up with `korektup upgrade`, or overnight if automatic updates are switched on (`upgrade --auto` from cron). Every release goes out to those servers on its own, so only tag what is ready. A new **major** version is only installed automatically on servers set to "all new versions". Use one when an update needs manual steps.

## Trying it on a test server

```bash
bun run build
scp dist/korektup-linux-x64 root@server:/root/korektup
ssh root@server 'chmod 700 /root/korektup && /root/korektup'
```

`install.sh` also understands `KOREKTUP_VERSION=1.2.3` (a specific version) and `KOREKTUP_NO_START=1` (install only).
