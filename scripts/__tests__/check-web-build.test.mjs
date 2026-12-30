import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(import.meta.dirname, "../check-web-build.mjs");

let folder;
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function check(files) {
  folder = mkdtempSync(join(tmpdir(), "check-web-build-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  return spawnSync(process.execPath, [SCRIPT, folder], { encoding: "utf8" });
}

const CLEAN = {
  "index.html": "<!doctype html>",
  "sandbox/index.html": "<!doctype html>",
  "page-headers.json": '{"paths":[],"default":{}}',
  "app-assets/a.js": "1",
  "app-assets/settings.general-a1b2.js": "1",
};

describe("check-web-build", () => {
  it("passes a clean build", () => {
    expect(check(CLEAN).status).toBe(0);
  });

  it.each([
    [
      "a private key",
      { "app-assets/b.js": ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ") },
    ],
    [
      "an OpenPGP private key",
      {
        "app-assets/b.js": ["-----BEGIN PGP PRIVATE KEY", "BLOCK-----"].join(
          " ",
        ),
      },
    ],
    ["the key file's name", { "app-assets/b.js": "iap-service-account" }],
    ["the key file", { "keys/iap-service-account.json": "{}" }],
    ["the dev lookup", { "app-assets/b.js": '"/__traycer/dev-host"' }],
    ["a source map", { "app-assets/b.js.map": "{}" }],
    [
      "a script's link to a source map",
      { "app-assets/b.js": "1;\n//# sourceMappingURL=b.js.map\n" },
    ],
    [
      "a stylesheet's link to a source map",
      { "app-assets/b.css": "a{}/*# sourceMappingURL=b.css.map */" },
    ],
  ])("fails a build that holds %s and names the file", (_name, extra) => {
    const run = check({ ...CLEAN, ...extra });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(Object.keys(extra)[0]);
  });

  it("passes a script that only mentions a source map link", () => {
    const script = 'const note = "//# sourceMappingURL=x"; run(note);';
    expect(check({ ...CLEAN, "app-assets/b.js": script }).status).toBe(0);
  });

  it("fails a build whose pages were not split off", () => {
    const { "app-assets/settings.general-a1b2.js": _split, ...unsplit } = CLEAN;
    const run = check(unsplit);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("no page was split off");
  });

  it.each(["index.html", "sandbox/index.html", "page-headers.json"])(
    "fails a build with no %s",
    (missing) => {
      const files = Object.fromEntries(
        Object.entries(CLEAN).filter(([name]) => name !== missing),
      );
      const run = check(files);
      expect(run.status).toBe(1);
      expect(run.stderr).toContain(`${missing} is missing`);
    },
  );
});
