import { describe, expect, test } from "bun:test";
import { changedSince, parseImages, pinRef, relevantImages, repoOf } from "../src/services/images.ts";

const ID1 = "sha256:" + "a".repeat(64);
const ID2 = "sha256:" + "b".repeat(64);
const VOL = "/var/lib/docker/volumes/roeody3ewwqlidu8em9llnwn-rustfs-data/_data";
// label values in LABEL_KEYS order: type, 3 uuids, name, project, environment, resource, …
const lbl = (project: string, env: string, resource: string) => ["application", "", "", "", "", project, env, resource, "0", "", "", ""].join("\t");
const TSV = [
  "korektup-images\t1",
  `c\t/roeody3ewwqlidu8em9llnwn-195048302257\trustfs/rustfs:latest\t${ID1}\ttrue\tvolume::roeody3ewwqlidu8em9llnwn-rustfs-data::${VOL};;\t${lbl("jomawo-app", "production", "s3-storage")}`,
  `c\t/api-x7d1\tx7d1:4f2a9c1e\t${ID2}\tfalse\tbind::::/srv/api;;bind::::relative/path;;\t${lbl("shop", "staging", "api")}`,
  `c\t/evil\t$(reboot)\t${ID2}\ttrue\t\t`,
  "true",
  `i\t${ID1}\tdocker.io/other@sha256:${"c".repeat(64)} rustfs/rustfs@sha256:${"d".repeat(64)}\trustfs/rustfs:latest`,
  `i\t${ID2}\t\tx7d1:4f2a9c1e`,
].join("\n");

describe("image list", () => {
  const list = parseImages(TSV);

  test("parses containers, drops unsafe lines and paths", () => {
    expect(list.map((r) => r.container)).toEqual(["roeody3ewwqlidu8em9llnwn-195048302257", "api-x7d1"]);
    expect(list[0]).toMatchObject({ ref: "rustfs/rustfs:latest", running: true, project: "jomawo-app", resource: "s3-storage", sources: [VOL], local: false });
    expect(list[0]!.volumes).toEqual(["roeody3ewwqlidu8em9llnwn-rustfs-data"]);
    expect(list[0]!.labels["coolify.type"]).toBe("application");
    expect(list[1]).toMatchObject({ local: true, sources: ["/srv/api"], binds: ["/srv/api"] });
    expect(parseImages("c\tx")).toEqual([]);
  });

  test("pins the digest of the image's own repository", () => {
    expect(pinRef(list[0]!)).toBe(`rustfs/rustfs@sha256:${"d".repeat(64)}`);
    expect(pinRef(list[1]!)).toBeNull();
    expect(repoOf("registry:5000/team/app:1.2")).toBe("registry:5000/team/app");
    expect(repoOf("registry:5000/team/app")).toBe("registry:5000/team/app");
  });

  test("a Coolify build counts as self-built even with a digest (containerd image store)", () => {
    const tsv = `korektup-images\t1\nc\t/roeody3ewwqlidu8em9llnwn-1\troeody3ewwqlidu8em9llnwn:4f2a9c1e\t${ID1}\ttrue\t\t${lbl("p", "e", "app")}\n` +
      `i\t${ID1}\troeody3ewwqlidu8em9llnwn@${ID1}\troeody3ewwqlidu8em9llnwn:4f2a9c1e\t123`;
    const [r] = parseImages(tsv);
    expect(r).toMatchObject({ local: true, digests: [] });
    expect(pinRef(r!)).toBeNull();
  });

  test("only the containers whose data is restored", () => {
    expect(relevantImages(list, [VOL]).map((r) => r.resource)).toEqual(["s3-storage"]);
    expect(relevantImages(list, ["/var/lib/docker/volumes"]).map((r) => r.resource)).toEqual(["s3-storage"]);
    expect(relevantImages(list, ["/data/coolify"])).toEqual([]);
  });

  test("compares with the image that runs now, also after a redeploy renamed the container", () => {
    const labels = { "coolify.resourceName": "s3-storage", "coolify.projectName": "jomawo-app" };
    const now = (imageId: string) => [{ name: "roeody3ewwqlidu8em9llnwn-200000000000", labels, volumes: [], binds: [], image: "rustfs/rustfs:latest", imageId }];
    expect(changedSince(list[0]!, now(ID1))).toBe(false);
    expect(changedSince(list[0]!, now(ID2))).toBe(true);
    expect(changedSince(list[0]!, [])).toBeUndefined();
  });
});
