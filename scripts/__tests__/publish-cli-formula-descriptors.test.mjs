// The step of publish-cli-package-managers.yml that downloads the CLI
// descriptors for the Homebrew formula, run as written with a fake `gh`.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";
import { writeFakeCommand } from "./fixtures/fake-command.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const step = parse(
  readFileSync(
    join(REPO_ROOT, ".github/workflows/publish-cli-package-managers.yml"),
    "utf8",
  ),
).jobs["publish-homebrew-formula"].steps.find(
  (candidate) => candidate.name === "Download CLI descriptors for the formula",
);

const descriptor = (platform) => `cli-descriptor-${platform}.json`;
const MACOS = [descriptor("darwin-arm64"), descriptor("darwin-x64")];
const LINUX = [descriptor("linux-arm64"), descriptor("linux-x64")];
const listed = (assets) => ({ exit: 0, stdout: `${assets.join("\n")}\n` });

// A listing prints the answer. A download writes the asset it names, and fails
// for one the release does not have.
const FAKE_GH = `if (args[1] === "view") {
  process.stdout.write(answer.stdout ?? "");
  process.stderr.write(answer.stderr ?? "");
} else {
  const asset = args[args.indexOf("--pattern") + 1];
  if ((answer.stdout ?? "").split("\\n").includes(asset)) {
    fs.writeFileSync(path.join(args[args.indexOf("--dir") + 1], asset), "{}");
  } else {
    process.stderr.write("no assets match the file patterns\\n");
    process.exitCode = 1;
  }
}`;

function downloadDescriptors(answer) {
  const directory = mkdtempSync(join(tmpdir(), "cli-descriptors-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  mkdirSync(join(directory, "scripts"));
  copyFileSync(
    join(REPO_ROOT, "scripts/with-gh-retry.cjs"),
    join(directory, "scripts/with-gh-retry.cjs"),
  );
  const calls = writeFakeCommand(bin, "gh", [answer], FAKE_GH);
  // The flags GitHub gives a `shell: bash` step.
  const run = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run],
    {
      cwd: directory,
      env: {
        PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
        VERSION: "1.2.3",
        RELEASE_REPO: "acme/releases",
        GH_TOKEN: "stub",
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  return {
    status: run.status,
    output: `${run.stdout}${run.stderr}`,
    commands: calls().map((args) => args[1]),
    saved: readdirSync(join(directory, "descriptors")).sort(),
  };
}

// Each case starts several processes, which a busy machine slows past the
// default five seconds.
const CASE = { timeout: 60_000 };

// The step is bash on a Linux runner.
describe.skipIf(process.platform === "win32")(
  "the formula's descriptor download",
  CASE,
  () => {
    it("downloads every descriptor the release lists", () => {
      const result = downloadDescriptors(listed([...MACOS, ...LINUX]));

      expect(result.status, result.output).toBe(0);
      expect(result.saved).toEqual([...MACOS, ...LINUX].sort());
    });

    it("skips a Linux descriptor the release does not have", () => {
      // A signature alone is not the descriptor.
      const result = downloadDescriptors(
        listed([...MACOS, `${descriptor("linux-x64")}.minisig`]),
      );

      expect(result.status, result.output).toBe(0);
      expect(result.saved).toEqual(MACOS);
    });

    it("fails at the listing when the assets cannot be read", () => {
      const result = downloadDescriptors({
        exit: 1,
        stderr: "gh: Not Found (HTTP 404)\n",
      });

      expect(result.status).not.toBe(0);
      expect(result.commands).toEqual(["view"]);
      // Not later, at the check for the macOS descriptors.
      expect(result.output).not.toContain("Required macOS descriptor");
    });
  },
);
