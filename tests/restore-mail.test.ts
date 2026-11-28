import { afterAll, describe, expect, test } from "bun:test";
import { setLocale } from "../src/i18n/index.ts";
import { reportBody, reportSubject, type Outcome } from "../src/screens/restore.ts";

const head = ["Backup: 4f2a9c1e · 2026-11-27 03:00 · coolify-1", "What:   shop-frontend · App › Image (saved)", "Where:  docker"];
const out: Outcome[] = [
  { ok: true, text: "shop-frontend runs commit 4f2a9c1 again", url: "https://coolify.example.com/project/p/environment/e/application/k8s3j2wq/deployment/d1" },
  { ok: false, text: "Drop-in of plausible failed: ambiguous", hint: "By hand: ...", url: "https://coolify.example.com/project/p/environment/e/service/zz9q1w2e", issue: "https://github.com/lgicc/korektup/issues/new?title=x" },
];

describe("restore report mail", () => {
  afterAll(() => setLocale("en"));

  test("one block per image: result, manual steps, Coolify page, issue link", () => {
    setLocale("en");
    const body = reportBody(head, out);
    expect(body).toContain("but 1 image(s) could not be put back");
    expect(body).toContain("OK: shop-frontend runs commit");
    expect(body).toContain("ERROR: Drop-in of plausible failed");
    expect(body).toContain("  In Coolify: https://coolify.example.com/project/p/environment/e/service/zz9q1w2e");
    expect(body).toContain("  https://github.com/lgicc/korektup/issues/new?title=x");
    expect(reportBody(head, [out[0]!])).toContain("The restore on");
  });

  test("subject like the backup mails, ASCII, in the chosen language", () => {
    setLocale("de");
    expect(reportSubject(true)).toMatch(/^\[korektup\] FEHLER - \S+ \(Wiederherstellung\) - \d{4}-\d\d-\d\d \d\d:\d\d$/);
    expect(reportSubject(false)).toMatch(/^\[korektup\] OK - /);
    expect(reportBody(head, out)).toContain("FEHLER: Drop-in of plausible");
    expect(reportBody(head, out)).toContain("In Coolify:");
  });
});
