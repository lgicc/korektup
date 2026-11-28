import { audit } from "./audit.ts";

/** Changes made in this session (shown in the summary on exit). */
export const actions: string[] = [];

/** Remembers a change for the summary and writes it to the server log. */
export function record(msg: string) {
  actions.push(msg);
  audit(msg);
}
