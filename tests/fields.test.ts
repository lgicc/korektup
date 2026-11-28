import { describe, expect, test } from "bun:test";
import type { Key } from "../src/ui/keys.ts";
import { fieldsWidget, type Field } from "../src/ui/widgets/fields.ts";

/** Feeds keys (strings = typed text) into a fields widget and returns its result. */
function run(fields: Field[], keys: (string | Key)[]) {
  const w = fieldsWidget({ message: "Test", submitLabel: "Save", fields });
  let result: Record<string, string> | undefined;
  let cancelled = false;
  for (const k of keys) {
    if (typeof k === "string") for (const ch of k) w.key({ name: ch, ch }, (v) => { result = v; }, () => { cancelled = true; });
    else w.key(k, (v) => { result = v; }, () => { cancelled = true; });
    w.render(100, 40); // must never throw
  }
  return { result, cancelled, screen: w.render(100, 40).join("\n") };
}
const K = (name: string): Key => ({ name });
const tab = K("tab"), enter = K("enter");

const mailish = (): Field[] => [
  { id: "host", label: "Host", placeholder: "smtp.example.com" },
  {
    id: "sec", label: "Security", value: "starttls",
    options: [{ label: "STARTTLS", value: "starttls" }, { label: "TLS", value: "tls" }],
    onChange: (get, set) => { if (["587", "465"].includes(get("port"))) set("port", ""); },
  },
  { id: "port", label: "Port", default: (get) => (get("sec") === "tls" ? "465" : "587"), validate: (v) => (/^\d+$/.test(v) ? null : "bad port") },
  { id: "user", label: "User", optional: () => true },
  { id: "pw", label: "Password", mask: true, hidden: (get) => !get("user") },
  { id: "to", label: "To", default: (get) => get("user") || undefined },
];

describe("fields widget", () => {
  test("tab moves between fields, enter on the last row submits, defaults fill empty fields", () => {
    const { result } = run(mailish(), ["smtp.x.de", tab, tab, tab, "me@x.de", tab, "secret", tab, tab, enter]);
    expect(result).toEqual({ host: "smtp.x.de", sec: "starttls", port: "587", user: "me@x.de", pw: "secret", to: "me@x.de" });
  });

  test("changing a choice resets a standard port to the new default", () => {
    const { result } = run(mailish(), ["h.de", tab, K("right"), tab, tab, "u", tab, "p", tab, "a@b.de", tab, enter]);
    expect(result?.sec).toBe("tls");
    expect(result?.port).toBe("465");
  });

  test("hidden fields are skipped and resolve to empty", () => {
    // without a user the password row is not there: host, sec, port, user, to, submit
    const { result } = run(mailish(), ["h.de", tab, tab, tab, tab, "a@b.de", tab, enter]);
    expect(result).toEqual({ host: "h.de", sec: "starttls", port: "587", user: "", pw: "", to: "a@b.de" });
  });

  test("submit with an invalid or missing field jumps there and shows the error", () => {
    const { result, screen } = run(mailish(), [K("shift-tab"), enter]);
    expect(result).toBeUndefined();
    expect(screen).toContain("Please enter a value");
    const r2 = run(mailish(), ["h.de", tab, tab, K("backspace"), "x", K("up"), K("down"), enter]);
    expect(r2.result).toBeUndefined();
    expect(r2.screen).toContain("bad port");
  });

  test("enter validates the current field before moving on; esc cancels", () => {
    const { result, cancelled } = run(mailish(), ["h.de", enter, enter, "abc", enter, enter, K("escape")]);
    expect(result).toBeUndefined();
    expect(cancelled).toBe(true);
  });

  test("masked values never show up on screen", () => {
    const { screen } = run(mailish(), [tab, tab, tab, "u", tab, "hunter2", tab]);
    expect(screen).not.toContain("hunter2");
  });
});
