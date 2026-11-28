import { audit } from "./audit.ts";

export const actions: string[] = [];

export function record(msg: string) {
  actions.push(msg);
  audit(msg);
}
