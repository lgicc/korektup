/**
 * A setup step: `check()` finds out whether it is already done, `run()` does it.
 * Title, short name and description come from the locale (`steps.<id>.*`).
 */
import { SSH_ALIAS } from "../constants.ts";
import { t } from "../i18n/index.ts";

export type StepId =
  | "harden" | "creds" | "sshkey" | "sshconfig" | "upload" | "restic" | "password"
  | "repo" | "paths" | "script" | "cron" | "test";

export interface Status { state: "done" | "ready" | "warn" | "error" | "locked"; note?: string }

export interface StepDef {
  id: StepId;
  deps: StepId[];
  /** Files/places the step changes (shown in the detail pane). */
  touches: () => string[];
  local?: boolean;        // check is local/cheap → run it even if dependencies are missing
  net?: boolean;          // check needs the network → result is cached
  optional?: boolean;     // ask before running it in "run all"
  fixWarn?: boolean;      // fix a warning automatically in "run all"
  free?: boolean;         // re-run without asking
  invalidates?: StepId[]; // other steps whose check must run again afterwards
  check(): Promise<Status>;
  /** `auto` is true when run unattended ("run all open steps", the setup wizard): no confirmations. */
  run(auto: boolean): Promise<void>;
}

export interface Step extends StepDef {
  readonly title: string;
  readonly short: string;
  readonly desc: string;
}

/** Adds the translated title/short/desc as getters, so they follow the current language. */
export function defineStep(def: StepDef): Step {
  return Object.defineProperties(def, {
    title: { get: () => t(`steps.${def.id}.title` as const), enumerable: true },
    short: { get: () => t(`steps.${def.id}.short` as const), enumerable: true },
    desc: { get: () => t(`steps.${def.id}.desc` as const, { alias: SSH_ALIAS }), enumerable: true },
  }) as Step;
}
