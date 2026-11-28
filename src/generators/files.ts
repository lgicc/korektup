import { MARKER, P } from "../constants.ts";
import { repoUrl } from "../config/store.ts";
import { t } from "../i18n/index.ts";
import { bq, shq } from "../lib/shell.ts";

export function launcherContent(): string {
  return `#!/bin/sh\n# korektup – launcher (${MARKER})\nexec ${shq(P.installExe)} "$@"\n`;
}

export function envContent(): string {
  return [
    `# ${MARKER}`,
    `# ${t("files.envUsage", { file: P.envFile })}`,
    `export RESTIC_REPOSITORY=${bq(repoUrl())}`,
    `export RESTIC_PASSWORD_FILE=${bq(P.passFile)}`,
    "",
  ].join("\n");
}
