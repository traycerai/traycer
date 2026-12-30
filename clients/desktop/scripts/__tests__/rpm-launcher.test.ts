// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, Platform } from "electron-builder";
import { expect, it } from "vitest";

it.runIf(process.platform === "linux")(
  "registers the launcher after the outgoing RPM runs and removes it only on final erase",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "rpm-launcher-"));
    try {
      const app = join(root, "unpacked");
      mkdirSync(join(app, "resources"), { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          name: "traycer-staging",
          version: "1.0.0",
          description: "Desktop",
          author: "Traycer <support@traycer.ai>",
          homepage: "https://traycer.ai",
        }),
      );
      const calls: string[] = [];
      await build({
        projectDir: root,
        prepackaged: app,
        targets: Platform.LINUX.createTarget("rpm"),
        publish: "never",
        config: {
          productName: "Traycer Staging",
          electronVersion: "45.8.2",
          linux: { executableName: "traycer-staging" },
        },
        // Stop just before FPM. Exercise the rendered scripts with no system
        // utilities on PATH and a stand-in for the alternatives database.
        effectiveOptionComputed: async ([args]: [string[]]) => {
          for (const [flag, count] of [
            ["--after-remove", 1],
            ["--after-remove", 2],
            ["--rpm-posttrans", 2],
            ["--after-remove", 0],
          ] as const) {
            const index = args.indexOf(flag);
            expect(index, flag).toBeGreaterThanOrEqual(0);
            const script = readFileSync(args[index + 1], "utf8");
            calls.push(
              execFileSync(
                "/bin/bash",
                [
                  "-c",
                  `update-alternatives() { printf '%s\\n' "$@"; }\n${script}`,
                  "scriptlet",
                  String(count),
                ],
                {
                  env: { PATH: root },
                  cwd: root,
                  encoding: "utf8",
                  stdio: ["ignore", "pipe", "ignore"],
                },
              ).trim(),
            );
          }
          return true;
        },
      });
      expect(calls).toEqual([
        "",
        "",
        "--install\n/usr/bin/traycer-staging\ntraycer-staging\n/opt/Traycer Staging/traycer-staging\n100",
        "--remove\ntraycer-staging\n/opt/Traycer Staging/traycer-staging",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
