// `download` in scripts/ci-tools.cjs: which failed reads it repeats, and which
// Electron files an install takes from the cache. Both run in a child whose
// only `curl` is a fake that records each call. `download`'s waits are recorded
// instead of slept.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { recordWaits, writeFakeCommand } from "./fixtures/fake-command.mjs";

const CI_TOOLS = fileURLToPath(new URL("../ci-tools.cjs", import.meta.url));
const PAYLOAD = "locked tool bytes";
const ENTRY = {
  name: "fixture",
  version: "1.0.0",
  sha256: createHash("sha256").update(PAYLOAD).digest("hex"),
  upstreamUrl: "https://upstream.example.test/releases/tool.tar.gz",
};
const OBJECT_KEY = "tools/fixture/1.0.0/tool.tar.gz";
const MIRROR = "https://mirror.example.test";
const CURL_STDERR = "curl-stderr-marker";

// `http` is what curl prints for `%{http_code}` and `exit` its exit status.
const SERVED = { exit: 0, http: "200", body: PAYLOAD };
const UNAVAILABLE = { exit: 22, http: "503" };

const FAKE_CURL = `if (answer.body !== undefined) {
  fs.writeFileSync(args[args.indexOf("--output") + 1], answer.body);
}
// Synchronous, so it is out before a signal ends the process.
fs.writeSync(2, "curl: ${CURL_STDERR}\\n");
if (answer.signal !== undefined) process.kill(process.pid, answer.signal);
if (args.includes("--write-out")) {
  const format = args[args.indexOf("--write-out") + 1];
  process.stdout.write(format.replace("%{http_code}", answer.http));
}`;

/** Runs one `download`; each curl call takes the next answer, the last repeats. */
function download(answers, mirror) {
  const directory = mkdtempSync(join(tmpdir(), "ci-tools-download-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const file = (name) => join(directory, name);
  const destination = file("tool.tar.gz");

  const calls = writeFakeCommand(directory, "curl", answers, FAKE_CURL);
  const waits = recordWaits(directory);
  writeFileSync(
    file("run.cjs"),
    `const { download } = require(${JSON.stringify(CI_TOOLS)});
try {
  console.log("source=" + download(${JSON.stringify(ENTRY)}, ${JSON.stringify(destination)}, ${JSON.stringify(mirror)}));
} catch (error) {
  console.log("threw=" + error.message);
  // As Node prints it uncaught, with any cause.
  console.log(require("node:util").inspect(error));
}
`,
  );

  const run = spawnSync(
    process.execPath,
    ["--require", waits.preload, file("run.cjs")],
    { env: { PATH: directory }, encoding: "utf8", timeout: 30_000 },
  );
  expect(run.status, run.stderr).toBe(0);

  return {
    output: `${run.stdout}${run.stderr}`,
    urls: calls().map((args) => args[args.indexOf("--url") + 1]),
    waits: waits.seconds(),
    saved: existsSync(destination) ? readFileSync(destination, "utf8") : null,
  };
}

// The fake curl is a shebang script, which Windows does not execute.
describe.skipIf(process.platform === "win32")("ci-tools download", () => {
  it.each([
    ["an upstream 503", UNAVAILABLE],
    ["a broken upstream connection", { exit: 56, http: "000" }],
  ])("reads upstream again after %s", (_name, failure) => {
    const result = download([failure, SERVED], null);

    expect(result.urls).toEqual([ENTRY.upstreamUrl, ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([2]);
    expect(result.saved).toBe(PAYLOAD);
  });

  it("gives up on a persistent upstream 503 after four reads, printing none of curl's stderr", () => {
    const result = download([UNAVAILABLE], null);

    expect(result.urls).toEqual(Array(4).fill(ENTRY.upstreamUrl));
    expect(result.waits).toEqual([2, 5, 10]);
    expect(result.output).toContain(
      `threw=Both origins failed for ${OBJECT_KEY}`,
    );
    expect(result.output).not.toContain(CURL_STDERR);
    expect(result.saved).toBeNull();
  });

  it.each([
    ["a 404", { exit: 22, http: "404" }],
    ["a timeout", { exit: 28, http: "000" }],
    ["a digest mismatch", { exit: 0, http: "200", body: "other bytes" }],
  ])("reads upstream once on %s", (_name, failure) => {
    const result = download([failure, SERVED], null);

    expect(result.urls).toEqual([ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([]);
    expect(result.output).toContain(
      `threw=Both origins failed for ${OBJECT_KEY}`,
    );
    expect(result.saved).toBeNull();
  });

  // Node's message for a curl ended by a signal holds its command and stderr.
  it("names the signal that ended curl, printing neither its command nor its stderr", () => {
    const result = download([{ signal: "SIGKILL" }, SERVED], null);

    expect(result.urls).toEqual([ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([]);
    expect(result.output).toContain(
      `threw=Both origins failed for ${OBJECT_KEY}: SIGKILL`,
    );
    expect(result.output).not.toContain(CURL_STDERR);
    expect(result.output).not.toContain("--fail");
    expect(result.saved).toBeNull();
  });

  it("goes from a mirror 503 straight to upstream", () => {
    const result = download([UNAVAILABLE, SERVED], MIRROR);

    expect(result.urls).toEqual([`${MIRROR}/${OBJECT_KEY}`, ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([]);
    expect(result.saved).toBe(PAYLOAD);
  });
});

describe.skipIf(process.platform === "win32")(
  "ci-tools install electron",
  () => {
    const RELEASE = "https://upstream.example.test/download/v1.0.0";
    const CHECKSUMS = "electron checksum bytes";
    const lockedFile = (filename, body, more) => ({
      name: "electron",
      version: "1.0.0",
      sha256: createHash("sha256").update(body).digest("hex"),
      upstreamUrl: `${RELEASE}/${filename}`,
      os: "any",
      arch: "any",
      kind: "electron",
      ...more,
    });
    const served = (body) => ({ ...SERVED, body });

    /** One job's directory, and what its commands read and wrote. */
    function job({ archives, answers, platform, mirror }) {
      const directory = mkdtempSync(join(tmpdir(), "ci-tools-electron-"));
      onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
      const file = (name) => join(directory, name);
      const checksums = lockedFile("SHASUMS256.txt", CHECKSUMS, {
        role: "metadata",
      });
      writeFileSync(
        file("lock.json"),
        JSON.stringify({
          schemaVersion: 1,
          artifacts: [...archives, checksums],
        }),
      );
      writeFileSync(
        file("platform.cjs"),
        `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });`,
      );
      const calls = writeFakeCommand(directory, "curl", answers, FAKE_CURL);
      const run = (command) => {
        const written = file(`${command}.txt`);
        const result = spawnSync(
          process.execPath,
          [
            "--require",
            file("platform.cjs"),
            CI_TOOLS,
            command,
            file("lock.json"),
            "electron",
          ],
          {
            env: {
              PATH: directory,
              CI_TOOLS_CACHE: file("cache"),
              CI_TOOLS_MIRROR: mirror ?? "",
              GITHUB_ENV: written,
              GITHUB_OUTPUT: written,
            },
            encoding: "utf8",
            timeout: 30_000,
          },
        );
        expect(result.status, result.stderr).toBe(0);
        return readFileSync(written, "utf8");
      };
      return {
        cache: file("cache"),
        run,
        urls: () => calls().map((args) => args[args.indexOf("--url") + 1]),
      };
    }

    it("needs no download when the cached paths of an earlier job are restored", () => {
      const linux = {
        archives: [lockedFile("electron.zip", "linux archive", {})],
        platform: "linux",
        mirror: null,
      };
      const first = job({
        ...linux,
        answers: [served("linux archive"), served(CHECKSUMS)],
      });
      const paths = first.run("cache-paths");
      first.run("install");
      expect(first.urls()).toEqual([
        `${RELEASE}/electron.zip`,
        `${RELEASE}/SHASUMS256.txt`,
      ]);

      const second = job({ ...linux, answers: [UNAVAILABLE] });
      const kept = join("archives", "electron");
      expect(paths).toContain(`\n${join(first.cache, kept)}\n`);
      mkdirSync(join(second.cache, "archives"), { recursive: true });
      renameSync(join(first.cache, kept), join(second.cache, kept));

      const environment = second.run("install");
      expect(second.urls()).toEqual([]);
      expect(environment).toContain("ELECTRON_CUSTOM_DIR=v1.0.0");
    });

    // Electron's installer looks for an archive under a hash of the address it
    // would download it from.
    it("puts both macOS archives where the installer looks when the mirror serves them", () => {
      const files = {
        "darwin-x64.zip": "x64 archive",
        "darwin-arm64.zip": "arm64 archive",
        "SHASUMS256.txt": CHECKSUMS,
      };
      const mac = job({
        archives: ["x64", "arm64"].map((arch) =>
          lockedFile(`darwin-${arch}.zip`, files[`darwin-${arch}.zip`], {
            os: "darwin",
            arch,
          }),
        ),
        platform: "darwin",
        mirror: MIRROR,
        answers: [
          served(files["darwin-x64.zip"]),
          served(CHECKSUMS),
          served(files["darwin-arm64.zip"]),
        ],
      });

      const environment = mac.run("install");

      const exported = (name) =>
        environment
          .split("\n")
          .findLast((line) => line.startsWith(`${name}=`))
          .slice(name.length + 1);
      const address = `${exported("ELECTRON_MIRROR")}${exported("ELECTRON_CUSTOM_DIR")}`;
      expect(address).toBe(`${MIRROR}/tools/electron/1.0.0`);
      const directory = join(
        exported("electron_config_cache"),
        createHash("sha256").update(address).digest("hex"),
      );
      for (const [name, body] of Object.entries(files))
        expect(readFileSync(join(directory, name), "utf8"), name).toBe(body);
      expect(mac.urls()).toHaveLength(3);
    });
  },
);
