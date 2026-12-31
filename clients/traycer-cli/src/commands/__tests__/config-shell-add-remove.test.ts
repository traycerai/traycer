import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// Redirect `~/.traycer/cli/config.json` to a per-test temp home by mocking
// `os.homedir()` (the protocol config paths derive from it). Everything else
// (fs probes of real temp files) stays real, so the executable gate is
// exercised honestly.
const h = vi.hoisted(() => ({
  home: "",
  isAgentSession: vi.fn(),
  runByDesktop: vi.fn(),
  resolveEndpoint: vi.fn(),
  callHostRpcAtResolvedEndpoint: vi.fn(),
}));
vi.mock("node:os", async (importActual) => {
  const actual = await importActual<typeof import("node:os")>();
  return { ...actual, homedir: () => h.home };
});
vi.mock("../../agent-worktree-create", async (importActual) => {
  const actual =
    await importActual<typeof import("../../agent-worktree-create")>();
  return { ...actual, isAgentSession: h.isAgentSession };
});
vi.mock("../../host/update-contender", async (importActual) => {
  const actual =
    await importActual<typeof import("../../host/update-contender")>();
  return { ...actual, runByDesktop: h.runByDesktop };
});
vi.mock("../../internal/host-rpc", async (importActual) => {
  const actual = await importActual<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: h.resolveEndpoint,
    callHostRpcAtResolvedEndpoint: h.callHostRpcAtResolvedEndpoint,
  };
});

import { buildConfigShellAddCommand } from "../config-shell-add";
import { buildConfigShellRemoveCommand } from "../config-shell-remove";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { readCliConfig, setShell } from "../../store/config-store";
import { seedStoredSignIn } from "../../__tests__/support/stored-sign-in";
import { makeCtx } from "./command-test-helpers";

// `fs.access(X_OK)` collapses to a plain existence check on Windows, so a
// non-executable fixture reads as executable there. Only the case that hinges on
// that distinction is skipped; the rest (path validation, remove semantics) is
// platform-independent and stays enabled everywhere.
const skipOnWindows = process.platform === "win32";

let workdir = "";

beforeEach(async () => {
  h.home = await mkdtemp(join(tmpdir(), "traycer-cli-shell-home-"));
  workdir = await mkdtemp(join(tmpdir(), "traycer-cli-shell-bin-"));
  h.isAgentSession.mockReset();
  h.isAgentSession.mockReturnValue(false);
  h.runByDesktop.mockReset();
  h.runByDesktop.mockReturnValue(false);
  h.resolveEndpoint.mockReset();
  h.resolveEndpoint.mockRejectedValue(
    cliError({
      code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
      message: "host not running",
      details: null,
      exitCode: 1,
    }),
  );
  h.callHostRpcAtResolvedEndpoint.mockReset();
  await seedStoredSignIn("test-host-token", "user-1");
});

async function makeExecutable(name: string): Promise<string> {
  const path = join(workdir, name);
  await writeFile(path, "#!/bin/sh\n", "utf8");
  await chmod(path, 0o755);
  return path;
}

async function makeNonExecutable(name: string): Promise<string> {
  const path = join(workdir, name);
  await writeFile(path, "not a program", "utf8");
  await chmod(path, 0o644);
  return path;
}

describe("config shell add", () => {
  it("rejects a relative path", async () => {
    await expect(
      buildConfigShellAddCommand({ path: "relative/sh" })(makeCtx()),
    ).rejects.toMatchObject({ code: "E_CONFIG_INVALID_VALUE" });
  });

  it("rejects a path that does not exist", async () => {
    await expect(
      buildConfigShellAddCommand({ path: join(workdir, "missing") })(makeCtx()),
    ).rejects.toMatchObject({ code: "E_CONFIG_INVALID_VALUE" });
  });

  it.skipIf(skipOnWindows)(
    "rejects a path that exists but is not executable",
    async () => {
      const path = await makeNonExecutable("notexec");
      await expect(
        buildConfigShellAddCommand({ path })(makeCtx()),
      ).rejects.toMatchObject({ code: "E_CONFIG_INVALID_VALUE" });
    },
  );

  it("remembers and selects an executable path in the config file when no host is running", async () => {
    const path = await makeExecutable("myshell");
    const result = await buildConfigShellAddCommand({ path })(makeCtx());
    // A freshly-added program runs its factory flags, so its entry has no
    // deviation (args canonicalised to null).
    expect(result.data).toEqual({ path, entries: [{ path, args: null }] });
    expect(result.human).toBe(`shell added and selected (path=${path})`);
    expect(h.resolveEndpoint).toHaveBeenCalledTimes(1);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    const cfg = await readCliConfig();
    expect(cfg.shell.path).toBe(path);
    expect(cfg.shell.entries).toEqual([{ path, args: null }]);
  });
});

describe("config shell remove", () => {
  it("drops an added shell and falls back to default when it was selected", async () => {
    const path = await makeExecutable("myshell");
    await buildConfigShellAddCommand({ path })(makeCtx());
    const result = await buildConfigShellRemoveCommand({ path })(makeCtx());
    expect(result.data).toEqual({ removed: true, path: null });
    const cfg = await readCliConfig();
    expect(cfg.shell.entries).toEqual([]);
    expect(cfg.shell.path).toBeNull();
  });

  it("keeps the current selection when removing a non-selected added shell", async () => {
    const path = await makeExecutable("myshell");
    await buildConfigShellAddCommand({ path })(makeCtx());
    await setShell("/bin/bash", null);
    const result = await buildConfigShellRemoveCommand({ path })(makeCtx());
    expect(result.data).toEqual({ removed: true, path: "/bin/bash" });
  });

  it("is a no-op success when the path was never added", async () => {
    const result = await buildConfigShellRemoveCommand({
      path: "/opt/never/added",
    })(makeCtx());
    expect(result.data).toEqual({ removed: false, path: null });
  });

  it("rejects a relative path", async () => {
    await expect(
      buildConfigShellRemoveCommand({ path: "relative/sh" })(makeCtx()),
    ).rejects.toMatchObject({ code: "E_CONFIG_INVALID_VALUE" });
  });
});
