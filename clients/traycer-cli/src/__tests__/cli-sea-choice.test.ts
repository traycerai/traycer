// @vitest-environment node
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildCompatibleHostStartScript,
  buildHostStartLauncherScript,
} from "../service/platforms/host-start-script";

const require = createRequire(import.meta.url);
const choice: unknown = require("../../scripts/cli-sea-choice.cjs");

function isChoice(
  value: unknown,
): value is { startsSupervisor: (args: readonly string[]) => boolean } {
  return (
    typeof value === "object" &&
    value !== null &&
    "startsSupervisor" in value &&
    typeof value.startsSupervisor === "function"
  );
}

if (!isChoice(choice)) {
  throw new Error("cli-sea-choice.cjs has an unexpected export shape");
}
const { startsSupervisor } = choice;

const LABEL = "ai.traycer.host";
const NONCE = "00000000-0000-4000-8000-000000000001";
const tempDir = mkdtempSync(join(tmpdir(), "cli-sea-choice-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** The arguments `script` really starts the host with, run by a shell. */
async function argumentsOf(
  name: string,
  shellArgs: (cli: string) => readonly string[],
  nonce: string,
): Promise<readonly string[]> {
  const cli = join(tempDir, `${name}-cli`);
  const started = join(tempDir, `${name}-args`);
  writeFileSync(
    cli,
    `#!/bin/sh\ncase "$2" in\n  capabilities) exit 0 ;;\n  adoption-nonce) printf '%s' '${nonce}' ;;\n  start) printf '%s\\n' "$@" > '${started}' ;;\nesac\n`,
    { mode: 0o755 },
  );
  await promisify(execFile)("/bin/sh", [...shellArgs(cli)]);
  return readFileSync(started, "utf8").trimEnd().split("\n");
}

describe("which program `traycer` runs", () => {
  it.each([
    { nonce: "", rest: [] },
    { nonce: NONCE, rest: ["--adoption-nonce", NONCE] },
  ])(
    "runs the supervisor for what the service scripts start (nonce '$nonce')",
    async ({ nonce, rest }) => {
      const expected = ["host", "start", "--service-label", LABEL, ...rest];
      const unit = await argumentsOf(
        `unit${nonce}`,
        (cli) => ["-c", buildCompatibleHostStartScript(LABEL), cli],
        nonce,
      );
      const launcher = join(tempDir, "launcher.sh");
      writeFileSync(launcher, buildHostStartLauncherScript(LABEL));
      const agent = await argumentsOf(
        `agent${nonce}`,
        (cli) => [launcher, cli],
        nonce,
      );

      expect(unit).toEqual(expected);
      expect(agent).toEqual(expected);
      expect(startsSupervisor(expected)).toBe(true);
    },
  );

  it("runs the supervisor for the Windows launcher's retry", () => {
    expect(
      startsSupervisor([
        "host",
        "start",
        "--service-label",
        LABEL,
        "--launcher-retry",
      ]),
    ).toBe(true);
  });

  it.each([
    { args: [] },
    { args: ["host"] },
    { args: ["host", "start"] },
    { args: ["host", "stop", "--service-label", LABEL] },
    { args: ["host", "start", "--help"] },
    { args: ["host", "start", "--json", "--service-label", LABEL] },
    { args: ["--json", "host", "start", "--service-label", LABEL] },
    { args: ["host", "start", "--service-label"] },
    { args: ["host", "start", "--service-label", "--help"] },
    { args: ["host", "start", `--service-label=${LABEL}`] },
    { args: ["host", "start", "--service-label", LABEL, "--help"] },
    { args: ["host", "start", "--service-label", LABEL, "--cwd", "/tmp"] },
    {
      args: ["host", "start", "--service-label", LABEL, "--adoption-nonce"],
    },
    {
      args: [
        "host",
        "start",
        "--service-label",
        LABEL,
        "--transition-id",
        "t",
        "--probe-nonce",
        "n",
      ],
    },
  ])("runs the whole CLI for `traycer $args`", ({ args }) => {
    expect(startsSupervisor(args)).toBe(false);
  });
});
