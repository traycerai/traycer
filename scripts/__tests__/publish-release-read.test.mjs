// The first release read of the three package publishers, run as written with a
// `gh` that never finds the release: only a release event waits for it.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";
import { recordWaits, writeFakeCommand } from "./fixtures/fake-command.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function publisher(workflow, job, stepName, env, tag) {
  const step = parse(
    readFileSync(join(REPO_ROOT, ".github/workflows", workflow), "utf8"),
  ).jobs[job].steps.find((candidate) => candidate.name === stepName);
  return { workflow, step, env, tag };
}

const PUBLISHERS = [
  publisher(
    "publish-cli-package-managers.yml",
    "resolve",
    "Verify release is published",
    { TAG: "cli-v1.2.3" },
    "cli-v1.2.3",
  ),
  publisher(
    "publish-desktop-cask.yml",
    "render-and-pr",
    "Download desktop artifacts from desktop release",
    { VERSION: "1.2.3" },
    "desktop-v1.2.3",
  ),
  publisher(
    "publish-desktop-windows-package-managers.yml",
    "render",
    "Download the Windows installer from the desktop release",
    { VERSION: "1.2.3" },
    "desktop-v1.2.3",
  ),
];

function runStep({ step, env }, eventName) {
  const directory = mkdtempSync(join(tmpdir(), "release-read-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  mkdirSync(join(directory, "scripts"));
  copyFileSync(
    join(REPO_ROOT, "scripts/with-gh-retry.cjs"),
    join(directory, "scripts/with-gh-retry.cjs"),
  );
  const calls = writeFakeCommand(
    bin,
    "gh",
    [{ exit: 1, stderr: "release not found\n" }],
    "process.stderr.write(answer.stderr);",
  );
  const waits = recordWaits(directory);
  // The flags GitHub gives a `shell: bash` step.
  const run = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run],
    {
      cwd: directory,
      env: {
        ...env,
        PATH: [bin, "/usr/bin", "/bin"].join(":"),
        NODE_OPTIONS: `--require "${waits.preload}"`,
        EVENT_NAME: eventName,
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
    calls: calls().map((args) => args.slice(0, 3)),
    waits: waits.seconds(),
  };
}

describe.each(PUBLISHERS)("the release read of $workflow", (publisher) => {
  it("is told which event started the run", () => {
    expect(publisher.step.env.EVENT_NAME).toBe("${{ github.event_name }}");
  });

  // The step is bash on a Linux runner.
  describe.skipIf(process.platform === "win32")("run as written", () => {
    it.each([
      ["release", 4, [2, 5, 10]],
      ["workflow_dispatch", 1, []],
    ])(
      "on a %s event reads a missing release %i time(s) and fails",
      (eventName, attempts, waits) => {
        const result = runStep(publisher, eventName);

        expect(result.status, result.output).toBe(1);
        expect(result.calls).toEqual(
          Array(attempts).fill(["release", "view", publisher.tag]),
        );
        expect(result.waits).toEqual(waits);
        expect(result.output).toContain(
          `::error::Release '${publisher.tag}' does not exist on acme/releases`,
        );
      },
    );
  });
});
