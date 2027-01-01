import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";

import devDesktop from "../dev-desktop.js";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const CLI_ENTRY = path.join(
  REPO_ROOT,
  "clients",
  "traycer-cli",
  "src",
  "index.ts",
);

const DEV_CLI_ARGS = [
  "run",
  "--preload",
  path.join(REPO_ROOT, "scripts", "dev-desktop-cli-guard.cjs"),
  CLI_ENTRY,
];

describe("dev-desktop CLI argv construction", () => {
  it("`host install` runs from source with --release + --allow-self-invocation when no cached archive is used", () => {
    expect(devDesktop.buildHostInstallArgs({ release: "1.2.3" })).toEqual([
      ...DEV_CLI_ARGS,
      "host",
      "install",
      "--release",
      "1.2.3",
      "--allow-self-invocation",
    ]);
    expect(devDesktop.buildHostInstallArgs({})).toEqual([
      ...DEV_CLI_ARGS,
      "host",
      "install",
      "--allow-self-invocation",
    ]);
  });

  it("`host install --from` installs a local archive, bypassing the network", () => {
    expect(devDesktop.buildHostInstallFromArgs("/tmp/example.tgz")).toEqual([
      ...DEV_CLI_ARGS,
      "host",
      "install",
      "--from",
      "/tmp/example.tgz",
      "--allow-self-invocation",
    ]);
  });

  it.each([
    ["staging", 0],
    ["production", 1],
  ])(
    "checks the slot again when the CLI changes to %s before cleanup",
    async (stamp, completed) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-slot-"));
      onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
      // Use the real label resolver but replace the CLI entry with a recorder.
      const entry = path.join(dir, "index.ts");
      const label = path.join(path.dirname(CLI_ENTRY), "service", "label.ts");
      fs.mkdirSync(path.join(dir, "service"));
      fs.writeFileSync(
        path.join(dir, "service", "label.ts"),
        `export {serviceLabelFor} from ${JSON.stringify(label)};`,
      );
      fs.writeFileSync(
        entry,
        'console.log("ran", process.argv.slice(2).join(" "));',
      );
      const deploy = (environment) =>
        fs.writeFileSync(
          path.join(dir, "config.ts"),
          `export const config = {environment: ${JSON.stringify(environment)}};`,
        );
      const invoke = (args, env) => {
        expect(args[DEV_CLI_ARGS.length - 1]).toBe(CLI_ENTRY);
        return spawnSync(
          "bun",
          [
            ...args.slice(0, DEV_CLI_ARGS.length - 1),
            entry,
            ...args.slice(DEV_CLI_ARGS.length),
          ],
          {
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              HOME: dir, // home-use HOME child dev launcher CLI
              USERPROFILE: dir, // home-use USERPROFILE child dev launcher CLI
              ...env,
            },
          },
        );
      };
      deploy("dev");
      const slotEnv = { DEV_DESKTOP_SLOT: "target-slot" };
      const started = invoke(devDesktop.buildHostInstallArgs({}), slotEnv);
      expect(started.stdout, started.stderr).toContain("ran host install");
      const calls = [];
      const run = (args, env) => {
        if (calls.length === completed) deploy(stamp);
        const child = invoke(args, env);
        calls.push(child);
        return child.status;
      };
      expect(devDesktop.uninstallDevHost(slotEnv, run)).toContain("failed");
      expect(calls).toHaveLength(completed + 1);
      if (completed)
        expect(calls[0].stdout).toContain("ran host service uninstall");
      expect(calls[completed].stderr).toContain(
        'Refusing to run the CLI outside dev slot "target-slot"',
      );
      expect(calls[completed].stdout).toBe("");
      expect(calls[completed].status).toBe(1);
    },
  );

  it("stops the selected service before removing a starting or busy dev host", () => {
    const slotEnv = { DEV_DESKTOP_SLOT: "example-slot" };
    const run = vi.fn(() => 0);
    expect(devDesktop.uninstallDevHost(slotEnv, run)).toBeNull();
    expect(run.mock.calls).toEqual([
      [[...DEV_CLI_ARGS, "host", "service", "uninstall"], slotEnv],
      [
        [...DEV_CLI_ARGS, "host", "uninstall", "--all", "--require-stopped"],
        slotEnv,
      ],
    ]);
  });

  it.skipIf(process.platform === "win32").each([
    ["host service uninstall", 1],
    ["host uninstall --all --require-stopped", 1],
    ["host service uninstall", 75],
  ])("reports only scoped recovery for %s exiting %i", (step, status) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-cleanup-"));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(
      path.join(dir, "bun"),
      `#!/bin/sh
case "$*" in
  *"${step}"*)
    echo "try traycer host uninstall --all --force or traycer host update" >&2
    exit ${status} ;;
esac
exit 0
`,
      { mode: 0o755 },
    );
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `
      const dev = require("./dev-desktop.js");
      const teardown = dev.createTeardown(() => {
        const failure = dev.uninstallDevHost(dev.buildDevDesktopSlotEnv("test-slot"));
        if (failure) throw new Error(failure);
      });
      teardown().then(code => process.exitCode = code);
    `,
      ],
      {
        cwd: path.join(REPO_ROOT, "scripts"),
        env: {
          PATH: dir,
          HOME: dir, // home-use HOME child dev launcher teardown
        },
        encoding: "utf8",
      },
    );
    expect(child.status, child.stderr).toBe(1);
    expect(child.stderr).toContain(`Slot "test-slot": ${step} failed`);
    expect(child.stderr).not.toMatch(/--force|traycer host update/);
    if (status === 75) {
      expect(child.stderr).toContain("unfinished update or lock");
      expect(child.stderr).not.toContain("bun run");
    } else {
      expect(child.stderr).toContain(
        `DEV_DESKTOP_SLOT=test-slot bun run --preload ./scripts/dev-desktop-cli-guard.cjs ./clients/traycer-cli/src/index.ts ${step}`,
      );
      if (step.includes("--require-stopped")) {
        expect(child.stderr).toContain("Leave any replacement host alone");
        expect(child.stderr).not.toContain("host service uninstall");
      }
    }
  });

  it("keeps the install when stopping the service fails", () => {
    const run = vi.fn(() => 1);
    expect(
      devDesktop.uninstallDevHost({ DEV_DESKTOP_SLOT: "example-slot" }, run),
    ).toContain("host service uninstall failed (exit 1)");
    expect(run).toHaveBeenCalledOnce();
  });

  it("`--release <version>` parses; omitted argv resolves to null (latest)", () => {
    expect(
      devDesktop.parseReleaseArg(["bun", "script", "--release", "1.2.3"]),
    ).toBe("1.2.3");
    expect(devDesktop.parseReleaseArg(["bun", "script"])).toBeNull();
  });
});

describe("dev-desktop slot resolution", () => {
  it("`--slot <name>` parses; omitted argv resolves to null", () => {
    expect(devDesktop.parseSlotArg(["bun", "script", "--slot", "foo"])).toBe(
      "foo",
    );
    expect(devDesktop.parseSlotArg(["bun", "script"])).toBeNull();
  });

  it("derives a deterministic sanitized slot from the repo root when no override is given", async () => {
    const slotA = await devDesktop.resolveDevDesktopSlot(["bun", "script"], {});
    const slotB = await devDesktop.resolveDevDesktopSlot(["bun", "script"], {});
    expect(slotA).toBe(slotB);
    expect(slotA).toMatch(/^[a-z0-9-]+-[a-f0-9]{8}$/);
  });

  it("uses the CLI slot when truncation leaves a trailing dash", async () => {
    const prefix = "x".repeat(63);
    const requested = prefix + "-suffix";
    const slot = await devDesktop.resolveDevDesktopSlot(
      ["bun", "script", "--slot", requested],
      {},
    );
    expect(slot).toBe(prefix);
  });

  it("prefers an explicit --slot over DEV_DESKTOP_SLOT, and sanitizes either", async () => {
    expect(
      await devDesktop.resolveDevDesktopSlot(
        ["bun", "script", "--slot", "My Custom Slot!!"],
        { DEV_DESKTOP_SLOT: "env-slot" },
      ),
    ).toBe("my-custom-slot");
    expect(
      await devDesktop.resolveDevDesktopSlot(["bun", "script"], {
        DEV_DESKTOP_SLOT: "Env Slot",
      }),
    ).toBe("env-slot");
  });
});

describe("dev-desktop port allocation", () => {
  it("preferredPortForSlot is deterministic per slot and differs across slots", () => {
    const a1 = devDesktop.preferredPortForSlot("slot-a");
    const a2 = devDesktop.preferredPortForSlot("slot-a");
    const b = devDesktop.preferredPortForSlot("slot-b");
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b);
    expect(a1).toBeGreaterThanOrEqual(19000);
    expect(a1).toBeLessThan(23000);
  });
});

describe("dev-desktop concurrent stack entries", () => {
  it("passes the dev slot + renderer port to Desktop and tails the run-specific host log", () => {
    const entries = devDesktop.buildDevDesktopEntries(
      "/tmp/traycer/example-slot/host.log",
      "example-slot",
      19123,
    );
    const electronEntry = entries.find((e) => e.name === "electron");
    const hostEntry = entries.find((e) => e.name === "host");
    expect(electronEntry?.command).toBe(
      "DEV_DESKTOP_SLOT='example-slot' PORT='19123' bun run --cwd clients/desktop dev",
    );
    expect(hostEntry?.command).toContain("/tmp/traycer/example-slot/host.log");
  });

  it("reports a failed cleanup even if the child exited cleanly", async () => {
    const teardown = devDesktop.createTeardown(() => {
      throw new Error("cleanup refused");
    });
    await expect(teardown()).resolves.toBe(1);
  });

  it("makes concurrent shutdown triggers await the same teardown", async () => {
    let finishTeardown;
    const onTeardown = vi.fn(
      () =>
        new Promise((resolve) => {
          finishTeardown = resolve;
        }),
    );
    const teardown = devDesktop.createTeardown(onTeardown);

    const first = teardown();
    const second = teardown();

    expect(onTeardown).toHaveBeenCalledOnce();
    expect(second).toBe(first);

    finishTeardown();
    await expect(Promise.all([first, second])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("dev-desktop slot env for CLI subprocess calls", () => {
  it("carries DEV_DESKTOP_SLOT alongside the rest of process.env", () => {
    const env = devDesktop.buildDevDesktopSlotEnv("example-slot");
    expect(env.DEV_DESKTOP_SLOT).toBe("example-slot");
    expect(env.PATH).toBe(process.env.PATH);
  });
});

describe("dev-desktop host archive cache", () => {
  it("findCachedArchive returns null when no cache dir exists for the version", () => {
    expect(devDesktop.findCachedArchive("0.0.0-does-not-exist")).toBeNull();
  });
});

describe("dev-desktop host registry client", () => {
  // traycerai/traycer#1571: the call omitted `onProgress`, so the registry
  // client's first manifest heartbeat called `undefined` and the archive cache
  // was never used ("onProgress is not a function").
  it("passes the registry client an explicit null onProgress, never undefined", async () => {
    const createDefaultRegistryClient = vi.fn(async () => ({}));
    await devDesktop.createHostRegistryClient(
      { createDefaultRegistryClient },
      "dev",
    );
    expect(createDefaultRegistryClient).toHaveBeenCalledTimes(1);
    expect(createDefaultRegistryClient.mock.calls[0]).toEqual(["dev", null]);
  });
});

describe("dev-desktop same-slot live guard", () => {
  it("isProcessAlive is true for the current process and false for a bogus pid", () => {
    expect(devDesktop.isProcessAlive(process.pid)).toBe(true);
    expect(devDesktop.isProcessAlive(2147483647)).toBe(false);
    expect(devDesktop.isProcessAlive(0)).toBe(false);
    expect(devDesktop.isProcessAlive(-1)).toBe(false);
  });

  it("readHostPidMetadata returns null for a missing or malformed pid.json", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-desktop-hosthome-"));
    try {
      expect(devDesktop.readHostPidMetadata(dir)).toBeNull();
      fs.writeFileSync(path.join(dir, "pid.json"), "not json");
      expect(devDesktop.readHostPidMetadata(dir)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("readHostPidMetadata returns the parsed pid when present and well-formed", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-desktop-hosthome-"));
    try {
      fs.writeFileSync(
        path.join(dir, "pid.json"),
        JSON.stringify({ pid: process.pid }),
      );
      expect(devDesktop.readHostPidMetadata(dir)).toEqual({
        pid: process.pid,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("assertSlotNotActive is a no-op when no pid.json exists", () => {
    expect(() =>
      devDesktop.assertSlotNotActive("my-slot", "/nonexistent/host/home"),
    ).not.toThrow();
  });

  it("assertSlotNotActive is a no-op when pid.json references a dead pid", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-desktop-hosthome-"));
    try {
      fs.writeFileSync(
        path.join(dir, "pid.json"),
        JSON.stringify({ pid: 2147483647 }),
      );
      expect(() =>
        devDesktop.assertSlotNotActive("my-slot", dir),
      ).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("assertSlotNotActive throws a clear, actionable error when the slot's host is live", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-desktop-hosthome-"));
    try {
      fs.writeFileSync(
        path.join(dir, "pid.json"),
        JSON.stringify({ pid: process.pid }),
      );
      expect(() => devDesktop.assertSlotNotActive("my-slot", dir)).toThrow(
        /already active for slot "my-slot".*--slot/s,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
