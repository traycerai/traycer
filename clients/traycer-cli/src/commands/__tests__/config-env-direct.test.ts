import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { defaultShellArgs } from "@traycer/protocol/config/store";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  home: "",
  isAgentSession: vi.fn(),
  runByDesktop: vi.fn(),
  resolveHostAuth: vi.fn(),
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
vi.mock("../../internal/host-auth", async (importActual) => {
  const actual =
    await importActual<typeof import("../../internal/host-auth")>();
  return { ...actual, resolveHostAuth: h.resolveHostAuth };
});
vi.mock("../../internal/host-rpc", async (importActual) => {
  const actual = await importActual<typeof import("../../internal/host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: h.resolveEndpoint,
    callHostRpcAtResolvedEndpoint: h.callHostRpcAtResolvedEndpoint,
  };
});

import { cliConfigPath } from "@traycer/protocol/config/paths";
import {
  hostEnrollmentRecordPath,
  cliCredentialsPath,
} from "../../store/paths";
import { config } from "../../config";
import {
  getEnvOverride,
  readCliConfig,
  setEnvOverride,
  setShell,
} from "../../store/config-store";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { buildConfigEnvDeleteCommand } from "../config-env-delete";
import { buildConfigEnvListCommand } from "../config-env-list";
import { buildConfigEnvSetCommand } from "../config-env-set";
import { configShellGetCommand } from "../config-shell-get";
import { configShellResetCommand } from "../config-shell-reset";
import { buildConfigShellSetCommand } from "../config-shell-set";
import { makeCtx } from "./hook-test-helpers";

interface FetchCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

let calls: FetchCall[];
let variableRows: readonly Record<string, unknown>[];
let shellRows: readonly Record<string, unknown>[];
let hostPlacements: readonly Record<string, unknown>[];
let responseOverrides: Map<string, Response>;

const signedInCredentials = {
  token: "test-token",
  refreshToken: "test-refresh-token",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "user-test-1", email: "test@example.invalid", name: "Test" },
};

beforeEach(async () => {
  h.home = await mkdtemp(join(tmpdir(), "traycer-cli-env-direct-"));
  h.isAgentSession.mockReset().mockReturnValue(false);
  h.runByDesktop.mockReset().mockReturnValue(false);
  h.resolveHostAuth.mockReset().mockResolvedValue(null);
  h.resolveEndpoint.mockReset().mockRejectedValue(
    new CliError({
      code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
      message: "host not running",
      details: null,
      exitCode: 1,
    }),
  );
  h.callHostRpcAtResolvedEndpoint.mockReset();
  calls = [];
  variableRows = [];
  shellRows = [];
  hostPlacements = [{ hostId: "host-test-1", environmentId: "env-test-1" }];
  responseOverrides = new Map();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ method, path: `${url.pathname}${url.search}`, body });
      const override = responseOverrides.get(
        `${method} ${url.pathname}${url.search}`,
      );
      if (override !== undefined) return override;
      if (url.pathname === "/api/v3/hosts") {
        return Response.json({ hosts: hostPlacements });
      }
      if (url.pathname === "/api/v3/auth/refresh") {
        return Response.json(
          { statusCode: 401, error: "invalid refresh token" },
          { status: 401 },
        );
      }
      if (url.pathname.endsWith("/items") && method === "GET") {
        return Response.json({
          items:
            url.searchParams.get("kind") === "shell" ? shellRows : variableRows,
        });
      }
      return Response.json({ ok: true });
    }),
  );
});

async function signInAndEnroll(): Promise<void> {
  const credentialsPath = cliCredentialsPath(config.environment);
  await mkdir(dirname(credentialsPath), { recursive: true });
  await writeCredentialsFile(credentialsPath, signedInCredentials, 0);
  const enrollmentPath = hostEnrollmentRecordPath(config.environment);
  await mkdir(dirname(enrollmentPath), { recursive: true });
  await writeFile(
    enrollmentPath,
    JSON.stringify({ hostId: "host-test-1" }),
    "utf8",
  );
}

async function configFileContents(): Promise<string | null> {
  try {
    return await readFile(cliConfigPath(), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function lastCall(method: string, suffix: string): FetchCall | undefined {
  return calls.findLast(
    (call) => call.method === method && call.path.endsWith(suffix),
  );
}

describe("config env direct environment storage", () => {
  it("sets with a null or existing any-row revision without changing the shared file", async () => {
    await signInAndEnroll();
    const before = await configFileContents();
    await buildConfigEnvSetCommand({ key: "NEW_KEY", value: "new-value" })(
      makeCtx(),
    );
    expect(lastCall("PUT", "/items/variable")?.body).toEqual({
      key: "NEW_KEY",
      os: null,
      value: { value: "new-value" },
      revision: null,
      upload: null,
    });

    variableRows = [
      { key: "OLD_KEY", os: null, value: { value: "old" }, revision: 7 },
    ];
    await buildConfigEnvSetCommand({ key: "OLD_KEY", value: "updated" })(
      makeCtx(),
    );
    expect(lastCall("PUT", "/items/variable")?.body).toEqual({
      key: "OLD_KEY",
      os: null,
      value: { value: "updated" },
      revision: 7,
      upload: null,
    });
    expect(await configFileContents()).toBe(before);
  });

  it("deletes an environment row with its revision and reports missing rows without DELETE", async () => {
    await signInAndEnroll();
    variableRows = [
      { key: "REMOVE_ME", os: "any", value: { value: "secret" }, revision: 12 },
    ];
    const before = await configFileContents();
    await buildConfigEnvDeleteCommand({ key: "REMOVE_ME" })(makeCtx());
    expect(lastCall("DELETE", "/items/variable")?.body).toEqual({
      key: "REMOVE_ME",
      os: null,
      revision: 12,
      upload: null,
    });
    expect(await configFileContents()).toBe(before);

    calls = [];
    variableRows = [];
    const error = await buildConfigEnvDeleteCommand({ key: "ABSENT" })(
      makeCtx(),
    ).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CONFIG_MISSING_KEY,
      message: "(no override for ABSENT)",
    });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("lists environment rows with file values overriding matching keys", async () => {
    await signInAndEnroll();
    variableRows = [
      {
        key: "SHARED",
        os: "any",
        value: { value: "environment" },
        revision: 1,
      },
      {
        key: "ENV_ONLY",
        os: null,
        value: { value: "environment-only" },
        revision: 2,
      },
    ];
    await setEnvOverride("SHARED", "file-wins");
    await setEnvOverride("FILE_ONLY", "file-only");
    const result = await buildConfigEnvListCommand()(makeCtx());
    expect(result.data).toEqual([
      { key: "ENV_ONLY", value: "environment-only" },
      { key: "FILE_ONLY", value: "file-only" },
      { key: "SHARED", value: "file-wins" },
    ]);
  });

  it("uses the shared file when placement is Local or does not include this host", async () => {
    await signInAndEnroll();
    hostPlacements = [{ hostId: "host-test-1", environmentId: null }];
    await buildConfigEnvSetCommand({ key: "LOCAL_KEY", value: "local-value" })(
      makeCtx(),
    );
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);

    hostPlacements = [
      { hostId: "some-other-host", environmentId: "env-test-1" },
    ];
    await buildConfigEnvSetCommand({ key: "OTHER_KEY", value: "other-value" })(
      makeCtx(),
    );
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
    expect(await getEnvOverride("LOCAL_KEY")).toBe("local-value");
    expect(await getEnvOverride("OTHER_KEY")).toBe("other-value");
  });

  it("writes the file without fetching when credentials are absent", async () => {
    await buildConfigEnvSetCommand({
      key: "SIGNED_OUT_KEY",
      value: "file-value",
    })(makeCtx());
    expect(calls).toEqual([]);
    expect(await getEnvOverride("SIGNED_OUT_KEY")).toBe("file-value");
  });

  it("uses a responding host without contacting authn", async () => {
    h.resolveHostAuth.mockResolvedValue({
      token: "host-token",
      authnBaseUrl: "https://authn.test.invalid",
      userId: "user-test-1",
    });
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    h.callHostRpcAtResolvedEndpoint.mockResolvedValue({
      key: "HOST_KEY",
      value: "host-value",
    });
    await buildConfigEnvSetCommand({ key: "HOST_KEY", value: "requested" })(
      makeCtx(),
    );
    expect(calls).toEqual([]);
    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
    expect(await configFileContents()).toBeNull();
  });

  it("maps an unreachable authn fetch to CLOUD_UNREACHABLE without writing", async () => {
    await signInAndEnroll();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const error = await buildConfigEnvSetCommand({
      key: "NETWORK_KEY",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "Could not reach the authn service; check your network.",
    });
    expect(await configFileContents()).toBeNull();
  });

  it("reports refused sign-in after authn rejects the refresh and saves nothing", async () => {
    await signInAndEnroll();
    responseOverrides.set(
      "GET /api/v3/hosts?include=binding,owner,remoteAccess,sandboxState",
      Response.json(
        { statusCode: 401, error: "unauthorized" },
        { status: 401 },
      ),
    );
    const error = await buildConfigEnvSetCommand({
      key: "REJECTED_KEY",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
      message:
        "The stored credential was rejected. Run `traycer login` to re-authenticate.",
    });
    expect(calls.map((call) => call.path)).toContain("/api/v3/auth/refresh");
    expect(await configFileContents()).toBeNull();
  });

  it("maps refused PUT responses to stale and environment-rejected messages", async () => {
    await signInAndEnroll();
    for (const [status, message] of [
      [409, "This setting was changed somewhere else just now."],
      [400, "Your environment did not accept this change."],
    ] as const) {
      responseOverrides.set(
        "PUT /api/v3/environments/env-test-1/items/variable",
        Response.json({}, { status }),
      );
      const error = await buildConfigEnvSetCommand({
        key: `REFUSED_${status}`,
        value: "value",
      })(makeCtx()).catch((value: unknown) => value);
      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.UNEXPECTED,
        message,
      });
      responseOverrides.delete(
        "PUT /api/v3/environments/env-test-1/items/variable",
      );
    }
    expect(await configFileContents()).toBeNull();
  });
});

describe("config shell direct environment storage", () => {
  it("sets an environment shell with family defaults and preserves the file selection", async () => {
    await signInAndEnroll();
    const filePath = join(h.home, "bin", "file-shell");
    const selectedPath = join(h.home, "bin", "zsh");
    await setShell(filePath, ["--file-arg"]);
    const before = (await readCliConfig()).shell;

    await buildConfigShellSetCommand({ path: selectedPath, args: null })(
      makeCtx(),
    );

    expect(lastCall("PUT", "/items/shell")?.body).toEqual({
      key: "shell",
      os: null,
      value: { path: selectedPath, args: [...defaultShellArgs(selectedPath)] },
      revision: null,
      upload: null,
    });
    expect((await readCliConfig()).shell).toEqual(before);
  });

  it("sets args on the environment shell and keeps the file selection while remembering the local entry", async () => {
    await signInAndEnroll();
    const filePath = join(h.home, "bin", "file-shell");
    const environmentPath = join(h.home, "bin", "environment-shell");
    await setShell(filePath, ["--file-arg"]);
    const before = (await readCliConfig()).shell;
    shellRows = [
      {
        key: "shell",
        os: null,
        value: { path: environmentPath, args: ["--environment-arg"] },
        revision: 23,
      },
    ];

    await buildConfigShellSetCommand({ path: null, args: ["--requested-arg"] })(
      makeCtx(),
    );

    expect(lastCall("PUT", "/items/shell")?.body).toEqual({
      key: "shell",
      os: null,
      value: { path: environmentPath, args: ["--requested-arg"] },
      revision: 23,
      upload: null,
    });
    const after = (await readCliConfig()).shell;
    expect(after.path).toBe(before.path);
    expect(after.args).toEqual(before.args);
    expect(after.entries).toContainEqual({
      path: filePath,
      args: ["--requested-arg"],
    });
  });

  it("resets the environment shell with its revision and preserves the file selection", async () => {
    await signInAndEnroll();
    const filePath = join(h.home, "bin", "file-shell");
    await setShell(filePath, ["--file-arg"]);
    const before = (await readCliConfig()).shell;
    shellRows = [
      {
        key: "shell",
        os: null,
        value: { path: "/env/shell", args: ["--environment-arg"] },
        revision: 31,
      },
    ];

    await configShellResetCommand(makeCtx());

    expect(lastCall("DELETE", "/items/shell")?.body).toEqual({
      key: "shell",
      os: null,
      revision: 31,
      upload: null,
    });
    expect((await readCliConfig()).shell).toEqual(before);
  });

  it("gets the environment shell with this computer's OS row taking precedence", async () => {
    await signInAndEnroll();
    const ownOs = hostOsOfPlatform(process.platform);
    if (ownOs === null) throw new Error("test platform has no environment OS");
    shellRows = [
      {
        key: "shell",
        os: "any",
        value: { path: "/env/any-shell", args: ["--any"] },
        revision: 1,
      },
      {
        key: "shell",
        os: ownOs,
        value: { path: "/env/os-shell", args: ["--os"] },
        revision: 2,
      },
    ];
    const result = await configShellGetCommand(makeCtx());

    expect(result.data).toEqual({
      path: "/env/os-shell",
      args: ["--os"],
      synthesised: false,
    });
    expect(lastCall("GET", "/items?kind=shell")).toBeDefined();
  });

  it("leaves the config bytes untouched when authn rejects a shell update as stale", async () => {
    await signInAndEnroll();
    const filePath = join(h.home, "bin", "file-shell");
    await setShell(filePath, ["--remembered"]);
    const before = await configFileContents();
    responseOverrides.set(
      "PUT /api/v3/environments/env-test-1/items/shell",
      Response.json({}, { status: 409 }),
    );

    const error = await buildConfigShellSetCommand({
      path: "/env/new-shell",
      args: null,
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "This setting was changed somewhere else just now.",
    });
    expect(await configFileContents()).toBe(before);
  });

  it("uses the shared file selection for Local placement without an item request", async () => {
    await signInAndEnroll();
    hostPlacements = [{ hostId: "host-test-1", environmentId: null }];
    const selectedPath = join(h.home, "bin", "local-shell");

    await buildConfigShellSetCommand({ path: selectedPath, args: null })(
      makeCtx(),
    );

    expect((await readCliConfig()).shell.path).toBe(selectedPath);
    expect((await readCliConfig()).shell.args).toEqual([
      ...defaultShellArgs(selectedPath),
    ]);
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
  });
});
