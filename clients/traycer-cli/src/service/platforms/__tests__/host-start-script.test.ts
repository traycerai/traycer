import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCompatibleHostStartScript,
  buildHostStartLauncherScript,
} from "../host-start-script";

const execFileAsync = promisify(execFile);

const SKIP_POSIX_SCRIPTS = process.platform === "win32";
const LEADING_ARG = "--entry=cli-entry.js";
const LABEL = "ai.traycer.host.compat";
const NONCE = "11111111-1111-4111-8111-111111111111";

type ScriptForm = "inline" | "launcher";

interface FakeCliOptions {
  readonly capabilities: readonly string[];
  readonly supportsCapabilitiesCommand: boolean;
  readonly adoptionNonce: string | null;
  readonly startExitCode: number;
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function createWorkDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "traycer-host-start-script-"));
  roots.push(root);
  return root;
}

async function writeRecordingFakeCli(
  work: string,
  callsFile: string,
  options: FakeCliOptions,
): Promise<string> {
  const cliPath = join(work, "fake-cli.sh");
  const capabilitiesBody = options.supportsCapabilitiesCommand
    ? [
        "  last=''",
        '  while [ "$#" -gt 0 ]; do',
        '    if [ "$1" = "--has" ] && [ "$#" -ge 2 ]; then',
        '      last="$2"',
        "      shift 2",
        "    else",
        "      shift",
        "    fi",
        "  done",
        options.capabilities.length === 0
          ? "  exit 1"
          : `  case "$last" in ${options.capabilities.map((cap) => JSON.stringify(cap)).join("|")}) exit 0 ;; *) exit 1 ;; esac`,
      ].join("\n")
    : "  echo \"error: unknown command 'capabilities'\" >&2\n  exit 1";
  const nonceBody =
    options.adoptionNonce === null
      ? "  exit 0"
      : `  printf '%s\\n' ${JSON.stringify(options.adoptionNonce)}\n  exit 0`;

  await writeFile(
    cliPath,
    `#!/bin/sh
{
  printf '===CALL===\\n'
  for arg in "$@"; do
    printf 'ARG:%s\\n' "$arg"
  done
} >> ${JSON.stringify(callsFile)}

if [ "$1" = ${JSON.stringify(LEADING_ARG)} ]; then shift; fi
if [ "$1" = "host" ] && [ "$2" = "capabilities" ]; then
  shift 2
${capabilitiesBody}
fi
if [ "$1" = "host" ] && [ "$2" = "adoption-nonce" ]; then
${nonceBody}
fi
exit ${String(options.startExitCode)}
`,
    "utf8",
  );
  await chmod(cliPath, 0o700);
  return cliPath;
}

function parseRecordedCalls(raw: string): string[][] {
  const calls: string[][] = [];
  for (const line of raw.split("\n")) {
    if (line === "===CALL===") {
      calls.push([]);
    } else if (line.startsWith("ARG:")) {
      const current = calls[calls.length - 1];
      if (current !== undefined) current.push(line.slice(4));
    }
  }
  return calls;
}

async function runHostStartScript(
  form: ScriptForm,
  label: string,
  options: FakeCliOptions,
): Promise<{
  readonly calls: string[][];
  readonly exitCode: number;
}> {
  const work = await createWorkDir();
  const callsFile = join(work, "calls.txt");
  const cli = await writeRecordingFakeCli(work, callsFile, options);

  let exitCode = 0;
  try {
    if (form === "inline") {
      const script = buildCompatibleHostStartScript(label);
      await execFileAsync("/bin/sh", ["-c", script, cli, LEADING_ARG]);
    } else {
      const launcherPath = join(work, "traycer-host-start");
      await writeFile(
        launcherPath,
        buildHostStartLauncherScript(label),
        "utf8",
      );
      await chmod(launcherPath, 0o755);
      await execFileAsync(launcherPath, [cli, LEADING_ARG]);
    }
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "number"
    ) {
      exitCode = error.code;
    } else {
      throw error;
    }
  }

  const calls = parseRecordedCalls(await readFile(callsFile, "utf8"));
  return { calls, exitCode };
}

describe.skipIf(SKIP_POSIX_SCRIPTS).each(["inline", "launcher"] as const)(
  "host start script (%s form)",
  (form) => {
    it("A. current CLI: makes two calls in order — question then host start --service-label <label> --find-adoption-nonce", async () => {
      const { calls, exitCode } = await runHostStartScript(form, LABEL, {
        capabilities: [
          "service-label",
          "host-start-adoption-v2",
          "host-start-finds-adoption",
        ],
        supportsCapabilitiesCommand: true,
        adoptionNonce: NONCE,
        startExitCode: 0,
      });

      expect(exitCode).toBe(0);
      expect(calls).toEqual([
        [
          LEADING_ARG,
          "host",
          "capabilities",
          "--has",
          "service-label",
          "--has",
          "host-start-finds-adoption",
        ],
        [
          LEADING_ARG,
          "host",
          "start",
          "--service-label",
          LABEL,
          "--find-adoption-nonce",
        ],
      ]);
    });

    it("B. older CLI with a nonce waiting: passes --adoption-nonce <nonce> and never --find-adoption-nonce", async () => {
      const { calls, exitCode } = await runHostStartScript(form, LABEL, {
        capabilities: ["service-label", "host-start-adoption-v2"],
        supportsCapabilitiesCommand: true,
        adoptionNonce: NONCE,
        startExitCode: 0,
      });

      expect(exitCode).toBe(0);
      expect(calls).toEqual([
        [
          LEADING_ARG,
          "host",
          "capabilities",
          "--has",
          "service-label",
          "--has",
          "host-start-finds-adoption",
        ],
        [LEADING_ARG, "host", "capabilities", "--has", "service-label"],
        [
          LEADING_ARG,
          "host",
          "capabilities",
          "--has",
          "host-start-adoption-v2",
        ],
        [LEADING_ARG, "host", "adoption-nonce", "--service-label", LABEL],
        [
          LEADING_ARG,
          "host",
          "start",
          "--service-label",
          LABEL,
          "--adoption-nonce",
          NONCE,
        ],
      ]);
      expect(calls[calls.length - 1]).not.toContain("--find-adoption-nonce");
    });

    it("C. older CLI without a nonce: starts with host start --service-label <label>", async () => {
      const { calls, exitCode } = await runHostStartScript(form, LABEL, {
        capabilities: ["service-label", "host-start-adoption-v2"],
        supportsCapabilitiesCommand: true,
        adoptionNonce: null,
        startExitCode: 0,
      });

      expect(exitCode).toBe(0);
      expect(calls[calls.length - 1]).toEqual([
        LEADING_ARG,
        "host",
        "start",
        "--service-label",
        LABEL,
      ]);
    });

    it("D. CLI without host capabilities: falls back to plain host start", async () => {
      const { calls, exitCode } = await runHostStartScript(form, LABEL, {
        capabilities: [],
        supportsCapabilitiesCommand: false,
        adoptionNonce: NONCE,
        startExitCode: 0,
      });

      expect(exitCode).toBe(0);
      expect(calls[calls.length - 1]).toEqual([LEADING_ARG, "host", "start"]);
    });

    it.each([87, 1])(
      "E. current CLI whose start fails (exit %i): ends with that code and starts nothing a second time",
      async (startExitCode) => {
        const { calls, exitCode } = await runHostStartScript(form, LABEL, {
          capabilities: [
            "service-label",
            "host-start-adoption-v2",
            "host-start-finds-adoption",
          ],
          supportsCapabilitiesCommand: true,
          adoptionNonce: null,
          startExitCode,
        });

        expect(exitCode).toBe(startExitCode);
        expect(calls).toEqual([
          [
            LEADING_ARG,
            "host",
            "capabilities",
            "--has",
            "service-label",
            "--has",
            "host-start-finds-adoption",
          ],
          [
            LEADING_ARG,
            "host",
            "start",
            "--service-label",
            LABEL,
            "--find-adoption-nonce",
          ],
        ]);
      },
    );

    it("F. label with a single quote arrives as one argument", async () => {
      const quotedLabel = "ai.traycer.host.ab'cd";
      const { calls, exitCode } = await runHostStartScript(form, quotedLabel, {
        capabilities: [
          "service-label",
          "host-start-adoption-v2",
          "host-start-finds-adoption",
        ],
        supportsCapabilitiesCommand: true,
        adoptionNonce: null,
        startExitCode: 0,
      });

      expect(exitCode).toBe(0);
      expect(calls[1]).toEqual([
        LEADING_ARG,
        "host",
        "start",
        "--service-label",
        quotedLabel,
        "--find-adoption-nonce",
      ]);
    });
  },
);
