import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { writeManagedCliAuthMode } from "@traycer/protocol/config/managed-cli-auth";
import { defaultShellArgs } from "@traycer/protocol/config/store";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const h = vi.hoisted(() => ({
  home: "",
  isAgentSession: vi.fn(),
  runByDesktop: vi.fn(),
  resolveEndpoint: vi.fn(),
  actualResolveEndpoint: vi.fn(),
  callHostRpcAtResolvedEndpoint: vi.fn(),
  callHostRpc: vi.fn(),
  actualCallHostRpc: vi.fn(),
}));

vi.mock("node:os", async (importActual) => {
  const actual = await importActual<typeof import("node:os")>();
  return { ...actual, homedir: () => h.home };
});
// Directory order is the filesystem's; sort it so a pool's records are read in
// name order on every machine.
vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof import("node:fs/promises")>();
  const readdir = async (...args: unknown[]): Promise<unknown> => {
    const names: unknown = await Reflect.apply(actual.readdir, actual, args);
    return Array.isArray(names) ? names.toSorted() : names;
  };
  return { ...actual, readdir };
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
  h.actualResolveEndpoint.mockImplementation(actual.resolveEndpoint);
  h.actualCallHostRpc.mockImplementation(actual.callHostRpc);
  return {
    ...actual,
    resolveEndpoint: h.resolveEndpoint,
    callHostRpcAtResolvedEndpoint: h.callHostRpcAtResolvedEndpoint,
    callHostRpc: h.callHostRpc,
  };
});

import { cliConfigPath } from "@traycer/protocol/config/paths";
import { DEV_DESKTOP_SLOT_ENV } from "@traycer-clients/shared/platform/dev-desktop-slot";
import {
  hostDevIdentityEnrollmentRecordPath,
  hostDevIdentityPoolRoot,
  hostEnrollmentRecordPath,
  hostHomeDir,
  hostPidMetadataPath,
  cliCredentialsPath,
} from "../../store/paths";
import { config } from "../../config";
import {
  getEnvOverride,
  readCliConfig,
  setEnvOverride,
  setShell,
} from "../../store/config-store";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  CLI_ERROR_CODES,
  CliError,
  type CliErrorCode,
} from "../../runner/errors";
import { ownProcessStartIdentity } from "../../store/process-identity";
import { buildConfigEnvDeleteCommand } from "../config-env-delete";
import { buildConfigEnvGetCommand } from "../config-env-get";
import { buildConfigEnvListCommand } from "../config-env-list";
import { buildConfigEnvSetCommand } from "../config-env-set";
import { buildConfigEnvUnsetCommand } from "../config-env-unset";
import { buildConfigShellAddCommand } from "../config-shell-add";
import { buildConfigShellRemoveCommand } from "../config-shell-remove";
import { buildConfigShellRevertArgsCommand } from "../config-shell-revert-args";
import { configShellGetCommand } from "../config-shell-get";
import { configShellListCommand } from "../config-shell-list";
import { configShellResetCommand } from "../config-shell-reset";
import { buildConfigShellSetCommand } from "../config-shell-set";
import { signedOutCliError } from "../../internal/host-door-words";
import type { CommandFn } from "../../runner/runner";
import { makeCtx } from "./command-test-helpers";

interface FetchCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly expectedHostId: string | null;
  readonly listRead?: string;
}

function listReadHeader(init: RequestInit | undefined): string | undefined {
  return new Headers(init?.headers).get("x-traycer-list-read") ?? undefined;
}

const HOSTS_PATH =
  "/api/v3/hosts?include=binding,owner,remoteAccess,sandboxState";
const VARIABLE_ROWS_PATH =
  "/api/v3/environments/env-test-1/items?kind=variable";
const SHELL_ROWS_PATH = "/api/v3/environments/env-test-1/items?kind=shell";
const VARIABLE_ITEM_PATH = "/api/v3/environments/env-test-1/items/variable";
const SHELL_ITEM_PATH = "/api/v3/environments/env-test-1/items/shell";

let calls: FetchCall[];
let variableRows: readonly Record<string, unknown>[];
let shellRows: readonly Record<string, unknown>[];
let hostPlacements: readonly Record<string, unknown>[];
let responseOverrides: Map<string, Response>;
let responseSequences: Map<string, Response[]>;

const signedInCredentials = {
  token: "test-token",
  refreshToken: "test-refresh-token",
  savedAt: "2026-01-01T00:00:00.000Z",
  user: { id: "user-test-1", email: "test@example.invalid", name: "Test" },
};

const replacementCredentials = {
  token: "replacement-token",
  refreshToken: "replacement-refresh-token",
  savedAt: "2026-01-02T00:00:00.000Z",
  user: {
    id: "replacement-user",
    email: "replacement@example.invalid",
    name: "Replacement",
  },
};

beforeEach(async () => {
  h.home = await mkdtemp(join(tmpdir(), "traycer-cli-env-direct-"));
  h.isAgentSession.mockReset().mockReturnValue(false);
  h.runByDesktop.mockReset().mockReturnValue(false);
  hostNotRunning();
  h.callHostRpcAtResolvedEndpoint.mockReset();
  h.callHostRpc
    .mockReset()
    .mockImplementation((method: string, params: unknown) =>
      h.actualCallHostRpc(method, params),
    );
  calls = [];
  variableRows = [];
  shellRows = [];
  hostPlacements = [personsComputer("env-test-1")];
  responseOverrides = new Map();
  responseSequences = new Map();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({
        method,
        path: `${url.pathname}${url.search}`,
        body,
        expectedHostId: new Headers(init?.headers).get(
          "x-traycer-expected-host-id",
        ),
        ...(listReadHeader(init) === undefined
          ? {}
          : { listRead: listReadHeader(init) }),
      });
      const override = responseOverrides.get(
        `${method} ${url.pathname}${url.search}`,
      );
      if (override !== undefined) return override;
      const sequence = responseSequences.get(
        `${method} ${url.pathname}${url.search}`,
      );
      const sequenced = sequence?.shift();
      if (
        sequenced !== undefined &&
        !(method === "DELETE" && sequenced.status === 204)
      )
        return sequenced;
      if (method === "GET" && `${url.pathname}${url.search}` === HOSTS_PATH) {
        return Response.json({ hosts: hostPlacements });
      }
      if (method === "POST" && url.pathname === "/api/v3/auth/refresh") {
        return Response.json(
          { statusCode: 401, error: "invalid refresh token" },
          { status: 401 },
        );
      }
      if (
        method === "GET" &&
        (`${url.pathname}${url.search}` === VARIABLE_ROWS_PATH ||
          `${url.pathname}${url.search}` === SHELL_ROWS_PATH)
      ) {
        return Response.json({
          items:
            url.searchParams.get("kind") === "shell" ? shellRows : variableRows,
        });
      }
      if (
        method === "PUT" &&
        (url.pathname === VARIABLE_ITEM_PATH ||
          url.pathname === SHELL_ITEM_PATH)
      ) {
        if (typeof body !== "object" || body === null) {
          return Response.json({ error: "invalid item" }, { status: 400 });
        }
        const itemBody = body as Record<string, unknown>;
        const key = typeof itemBody.key === "string" ? itemBody.key : "";
        const kind = url.pathname.endsWith("/shell") ? "shell" : "variable";
        const rows = kind === "shell" ? shellRows : variableRows;
        const previousRevisions = rows
          .filter((row) => row.key === key)
          .map((row) => row.revision)
          .filter(
            (revision): revision is number => typeof revision === "number",
          );
        const revision = Math.max(0, ...previousRevisions) + 1;
        const item = {
          key,
          os: itemBody.os,
          value: itemBody.value,
          revision,
        };
        const nextRows = [
          ...rows.filter((row) => row.key !== key || row.os !== itemBody.os),
          item,
        ];
        if (kind === "shell") shellRows = nextRows;
        else variableRows = nextRows;
        return Response.json({ item, replayed: false, revision });
      }
      if (
        method === "DELETE" &&
        (url.pathname === VARIABLE_ITEM_PATH ||
          url.pathname === SHELL_ITEM_PATH)
      ) {
        if (typeof body === "object" && body !== null) {
          const deleteBody = body as Record<string, unknown>;
          const kind = url.pathname === SHELL_ITEM_PATH ? "shell" : "variable";
          const rows = kind === "shell" ? shellRows : variableRows;
          const nextRows = rows.filter(
            (row) =>
              row.key !== deleteBody.key ||
              (deleteBody.os === null
                ? row.os !== null && row.os !== "any"
                : row.os !== deleteBody.os),
          );
          if (kind === "shell") shellRows = nextRows;
          else variableRows = nextRows;
        }
        return new Response(null, { status: 204 });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    }),
  );
});

/** This computer's row in the host list, owned by the person signed in. */
function personsComputer(
  environmentId: string | null,
): Record<string, unknown> {
  return { hostId: "host-test-1", environmentId, owner: { kind: "user" } };
}

/** No host answers: asking for one fails as it does when none is running. */
function hostNotRunning(): void {
  h.resolveEndpoint.mockReset().mockRejectedValue(
    new CliError({
      code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
      message: "host not running",
      details: null,
      exitCode: 1,
    }),
  );
}

async function signIn(): Promise<void> {
  const credentialsPath = cliCredentialsPath(config.environment);
  await mkdir(dirname(credentialsPath), { recursive: true });
  await writeCredentialsFile(credentialsPath, signedInCredentials, 0);
}

async function writeEnrollmentRecord(
  path: string,
  contents: string,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
}

async function signInAndEnroll(): Promise<void> {
  await signIn();
  await writeEnrollmentRecord(
    hostEnrollmentRecordPath(config.environment),
    JSON.stringify({ hostId: "host-test-1" }),
  );
}

/** A host is running and answers each method with its entry in `answers`. */
function runHost(
  hostId: string,
  answers: Readonly<Record<string, unknown>>,
): void {
  h.resolveEndpoint.mockResolvedValue({
    hostId,
    websocketUrl: "ws://127.0.0.1:4321/rpc",
  });
  h.callHostRpcAtResolvedEndpoint.mockImplementation(async (method: string) => {
    const answer = answers[method];
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

/** A host failure of the kind `hostRpcToCliError` leaves as it is. */
function hostFailure(code: CliErrorCode): CliError {
  return new CliError({
    code,
    message: `host failure ${code}`,
    details: null,
    exitCode: 1,
  });
}

function hostRefusal(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_ROLE_FORBIDDEN",
    message: "E_ROLE_FORBIDDEN",
    requestId: "request-1",
    method,
    fatalDetails: null,
  });
}

/** A pid that ran and is gone. */
function deadPid(): number {
  const finished = spawnSync(process.execPath, ["-e", ""]);
  if (finished.pid === undefined) throw new Error("no child pid");
  return finished.pid;
}

/**
 * How much the pid record proves. "proven": it carries this test process's own
 * creation stamp, so the command reads the pid as the process that wrote it.
 * "unproven": the same pid with no stamp, which could be a recycled pid.
 * "different": a stamp that is not this process's.
 */
type PidProof = "proven" | "unproven" | "different";

function pidStamp(proof: PidProof): string | null {
  if (proof === "unproven") return null;
  const own = ownProcessStartIdentity();
  if (own === null) throw new Error("no own process start identity");
  return proof === "proven" ? own : `${own}0`;
}

/** The slot's real pid record, which the command reads as a host's evidence. */
async function writePidRecord(
  hostId: string,
  pid: number,
  stamp: string | null,
): Promise<void> {
  await writeEnrollmentRecord(
    hostPidMetadataPath(config.environment),
    JSON.stringify({
      pid,
      hostId,
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      ...(stamp === null ? {} : { processStartIdentity: stamp }),
    }),
  );
}

/**
 * A host serving the slot through its real pid record (this process's own
 * pid, which is alive), reached through the real `resolveEndpoint`. `answers`
 * is what it says to each method.
 */
async function serveHost(
  hostId: string,
  answers: Readonly<Record<string, unknown>>,
  proof: PidProof,
): Promise<void> {
  runHost(hostId, answers);
  h.resolveEndpoint.mockImplementation(() => h.actualResolveEndpoint());
  await writePidRecord(hostId, process.pid, pidStamp(proof));
}

function hostMethodsAsked(): string[] {
  return h.callHostRpcAtResolvedEndpoint.mock.calls.map((call: unknown[]) =>
    String(call[0]),
  );
}

function failFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("offline");
    }),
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

async function replaceStoredSignInOnHostsRead(
  response: Response,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = new URL(String(input));
      const path = `${url.pathname}${url.search}`;
      if (path === HOSTS_PATH) {
        calls.push({
          method: init?.method ?? "GET",
          path,
          body: null,
          expectedHostId: new Headers(init?.headers).get(
            "x-traycer-expected-host-id",
          ),
        });
        await writeCredentialsFile(
          cliCredentialsPath(config.environment),
          replacementCredentials,
          0,
        );
        return response;
      }
      return originalFetch(input, init);
    }),
  );
}

function lastCall(method: string, path: string): FetchCall | undefined {
  return calls.findLast((call) => call.method === method && call.path === path);
}

describe("config env direct environment storage", () => {
  it("refuses unset when placement is unreadable even if a host answers", async () => {
    await signInAndEnroll();
    failFetch();
    runHost("host-test-1", {
      "config.env.set": { key: "SHARED", value: null },
    });
    const before = await configFileContents();
    const error = await buildConfigEnvUnsetCommand({ key: "SHARED" })(
      makeCtx(),
    ).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: CLI_ERROR_CODES.CLOUD_UNREACHABLE });
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await configFileContents()).toBe(before);
  });

  it("saves an unset over a shared value and reads it back over the local file", async () => {
    await signInAndEnroll();
    await setEnvOverride("SHARED", "local");
    variableRows = [
      { key: "SHARED", os: null, value: { value: "environment" }, revision: 1 },
    ];
    const before = await configFileContents();
    await buildConfigEnvUnsetCommand({ key: "SHARED" })(makeCtx());
    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toEqual({
      key: "SHARED",
      os: null,
      value: { value: null },
      revision: 1,
      upload: null,
    });
    expect(
      (await buildConfigEnvGetCommand({ key: "SHARED" })(makeCtx())).data,
    ).toEqual({ key: "SHARED", value: null });
    expect(await configFileContents()).toBe(before);
  });

  it("sets with a null or existing any-row revision without changing the shared file", async () => {
    await signInAndEnroll();
    const before = await configFileContents();
    await buildConfigEnvSetCommand({ key: "NEW_KEY", value: "new-value" })(
      makeCtx(),
    );
    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toEqual({
      key: "NEW_KEY",
      os: null,
      value: { value: "new-value" },
      revision: null,
      upload: null,
    });
    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.expectedHostId).toBe(
      "host-test-1",
    );
    expect(lastCall("GET", VARIABLE_ROWS_PATH)).toBeDefined();

    variableRows = [
      { key: "OLD_KEY", os: null, value: { value: "old" }, revision: 7 },
    ];
    await buildConfigEnvSetCommand({ key: "OLD_KEY", value: "updated" })(
      makeCtx(),
    );
    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toEqual({
      key: "OLD_KEY",
      os: null,
      value: { value: "updated" },
      revision: 7,
      upload: null,
    });
    expect(await configFileContents()).toBe(before);
  });

  it.each(["desktop", "agent"] as const)(
    "writes to the environment with a stored sign-in in a %s session",
    async (session) => {
      await signInAndEnroll();
      if (session === "desktop") h.runByDesktop.mockReturnValue(true);
      else h.isAgentSession.mockReturnValue(true);
      const before = await configFileContents();

      await buildConfigEnvSetCommand({ key: "SESSION_KEY", value: "value" })(
        makeCtx(),
      );

      expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toMatchObject({
        key: "SESSION_KEY",
        value: { value: "value" },
        revision: null,
      });
      expect(await configFileContents()).toBe(before);
      expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    },
  );

  it("deletes an own mask when the environment has no matching variable", async () => {
    await signInAndEnroll();
    await setEnvOverride("LOCAL_MASK", null);
    expect((await buildConfigEnvListCommand()(makeCtx())).data).toContainEqual({
      key: "LOCAL_MASK",
      value: null,
    });

    const result = await buildConfigEnvDeleteCommand({ key: "LOCAL_MASK" })(
      makeCtx(),
    );

    expect(result.data).toEqual({ key: "LOCAL_MASK", deleted: true });
    expect((await buildConfigEnvListCommand()(makeCtx())).data).toEqual([]);
  });

  it("deletes an environment row with its revision and reports missing rows without DELETE", async () => {
    await signInAndEnroll();
    variableRows = [
      { key: "REMOVE_ME", os: "any", value: { value: "secret" }, revision: 12 },
    ];
    const before = await configFileContents();
    await buildConfigEnvDeleteCommand({ key: "REMOVE_ME" })(makeCtx());
    expect(lastCall("DELETE", VARIABLE_ITEM_PATH)?.body).toEqual({
      key: "REMOVE_ME",
      os: null,
      revision: 12,
      upload: null,
    });
    expect(lastCall("DELETE", VARIABLE_ITEM_PATH)?.expectedHostId).toBe(
      "host-test-1",
    );
    expect(lastCall("GET", VARIABLE_ROWS_PATH)).toBeDefined();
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

  it("lists the environment's rows over the file's entries for the same names, when no host answers", async () => {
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
    await setEnvOverride("SHARED", "file-value");
    await setEnvOverride("FILE_ONLY", "file-only");
    const result = await buildConfigEnvListCommand()(makeCtx());
    expect(lastCall("GET", VARIABLE_ROWS_PATH)).toBeDefined();
    expect(hostMethodsAsked()).toEqual([]);
    expect(result.data).toEqual([
      { key: "ENV_ONLY", value: "environment-only" },
      { key: "FILE_ONLY", value: "file-only" },
      { key: "SHARED", value: "environment" },
    ]);
  });

  it("uses the shared file when authn confirms the host is Local", async () => {
    await signInAndEnroll();
    hostPlacements = [personsComputer(null)];
    await buildConfigEnvSetCommand({ key: "LOCAL_KEY", value: "local-value" })(
      makeCtx(),
    );
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
    expect(await getEnvOverride("LOCAL_KEY")).toBe("local-value");
  });

  it.each([
    {
      name: "omits this computer's row",
      placements: [{ hostId: "some-other-host", environmentId: "env-test-1" }],
    },
    {
      name: "gives this computer's row no environment binding",
      placements: [{ hostId: "host-test-1" }],
    },
  ])(
    "reads from the running host and refuses to save when authn $name",
    async ({ placements }) => {
      await signInAndEnroll();
      hostPlacements = placements;
      await setEnvOverride("FILE_VALUE", "file-value");
      const before = await configFileContents();
      runHost("host-test-1", {
        "config.env.list": {
          entries: [{ key: "HOST_ONLY", value: "host-value" }],
        },
      });

      const listed = await buildConfigEnvListCommand()(makeCtx());
      const got = await buildConfigEnvGetCommand({ key: "HOST_ONLY" })(
        makeCtx(),
      );
      expect(listed.data).toEqual([{ key: "HOST_ONLY", value: "host-value" }]);
      expect(got.data).toEqual({ key: "HOST_ONLY", value: "host-value" });
      expect(hostMethodsAsked()).toEqual([
        "config.env.list",
        "config.env.list",
      ]);

      h.callHostRpcAtResolvedEndpoint.mockClear();
      const error = await buildConfigEnvSetCommand({
        key: "OTHER_KEY",
        value: "other-value",
      })(makeCtx()).catch((value: unknown) => value);
      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: "This computer's ownership could not be confirmed. Try again.",
      });
      expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
      expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
      expect(await configFileContents()).toBe(before);
    },
  );

  it("refuses to save when the enrollment record is truncated", async () => {
    await signInAndEnroll();
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    await writeFile(
      hostEnrollmentRecordPath(config.environment),
      '{"hostId":',
      "utf8",
    );

    const error = await buildConfigEnvSetCommand({
      key: "UNPARSEABLE_KEY",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
    expect(
      calls.some(
        (call) =>
          call.path ===
          "/api/v3/hosts?include=binding,owner,remoteAccess,sandboxState",
      ),
    ).toBe(false);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await getEnvOverride("UNPARSEABLE_KEY")).toBeUndefined();
  });

  it.each([
    { environmentId: 42, label: "a number" },
    { environmentId: "", label: "an empty string" },
  ])(
    "does not use a host when the environment binding is $label",
    async ({ environmentId }) => {
      await signInAndEnroll();
      hostPlacements = [{ hostId: "host-test-1", environmentId }];
      h.resolveEndpoint.mockResolvedValue({
        hostId: "host-test-1",
        websocketUrl: "ws://127.0.0.1:4321/rpc",
      });

      const error = await buildConfigEnvSetCommand({
        key: "INVALID_BINDING",
        value: "value",
      })(makeCtx()).catch((value: unknown) => value);

      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: "This computer's ownership could not be confirmed. Try again.",
      });
      expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
      expect(await getEnvOverride("INVALID_BINDING")).toBeUndefined();
    },
  );

  it("does not hand a write to a host when the stored sign-in changes during placement lookup", async () => {
    await signInAndEnroll();
    await setEnvOverride("KEEP_FILE", "unchanged");
    const before = await configFileContents();
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    await replaceStoredSignInOnHostsRead(
      Response.json({ hosts: hostPlacements }),
    );

    const error = await buildConfigEnvSetCommand({
      key: "SIGN_IN_CHANGED",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(calls.some((call) => call.path === VARIABLE_ROWS_PATH)).toBe(false);
    expect(await configFileContents()).toBe(before);
  });

  it("does not use the host when the sign-in changes during an unavailable hosts read", async () => {
    await signInAndEnroll();
    await setEnvOverride("KEEP_FILE", "unchanged");
    const before = await configFileContents();
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    await replaceStoredSignInOnHostsRead(
      Response.json({ error: "unavailable" }, { status: 503 }),
    );

    const error = await buildConfigEnvSetCommand({
      key: "CHANGED_DURING_503",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(await configFileContents()).toBe(before);
  });

  it("does not save as Local or use the host when the sign-in changes during a Local hosts answer", async () => {
    await signInAndEnroll();
    await setEnvOverride("KEEP_FILE", "unchanged");
    const before = await configFileContents();
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    await replaceStoredSignInOnHostsRead(
      Response.json({
        hosts: [personsComputer(null)],
      }),
    );

    const error = await buildConfigEnvSetCommand({
      key: "CHANGED_DURING_LOCAL",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    expect(await configFileContents()).toBe(before);
  });

  it("pins an authn-unreachable fallback host write to the command sign-in", async () => {
    await signInAndEnroll();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    h.callHostRpcAtResolvedEndpoint.mockResolvedValue({
      key: "PINNED_FALLBACK",
      value: "host-value",
    });

    await buildConfigEnvSetCommand({
      key: "PINNED_FALLBACK",
      value: "requested",
    })(makeCtx());

    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
    expect(h.callHostRpcAtResolvedEndpoint.mock.calls[0]?.[0]).toBe(
      "config.env.set",
    );
    expect(h.callHostRpcAtResolvedEndpoint.mock.calls[0]?.[3]).toMatchObject({
      token: signedInCredentials.token,
      userId: signedInCredentials.user.id,
      authnBaseUrl: config.authnBaseUrl,
    });
  });

  it("pins a confirmed Local host write to the command sign-in", async () => {
    await signInAndEnroll();
    hostPlacements = [personsComputer(null)];
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    h.callHostRpcAtResolvedEndpoint.mockResolvedValue({
      key: "PINNED_LOCAL",
      value: "host-value",
    });

    await buildConfigEnvSetCommand({
      key: "PINNED_LOCAL",
      value: "requested",
    })(makeCtx());

    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
    expect(h.callHostRpcAtResolvedEndpoint.mock.calls[0]?.[0]).toBe(
      "config.env.set",
    );
    expect(h.callHostRpcAtResolvedEndpoint.mock.calls[0]?.[3]).toMatchObject({
      token: signedInCredentials.token,
      userId: signedInCredentials.user.id,
      authnBaseUrl: config.authnBaseUrl,
    });
  });

  it("writes environment env and shell settings to authn even when a host is running", async () => {
    await signInAndEnroll();
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    const before = await configFileContents();

    await buildConfigEnvSetCommand({
      key: "HOSTED_ENV_KEY",
      value: "environment",
    })(makeCtx());
    const shellPath = join(h.home, "bin", "environment-shell");
    await buildConfigShellSetCommand({ path: shellPath, args: null })(
      makeCtx(),
    );

    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toEqual({
      key: "HOSTED_ENV_KEY",
      os: null,
      value: { value: "environment" },
      revision: null,
      upload: null,
    });
    expect(lastCall("PUT", SHELL_ITEM_PATH)?.body).toEqual({
      key: "shell",
      os: null,
      value: { path: shellPath, args: [...defaultShellArgs(shellPath)] },
      revision: null,
      upload: null,
    });
    expect(h.resolveEndpoint).toHaveBeenCalledTimes(2);
    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledTimes(2);
    for (const call of h.callHostRpcAtResolvedEndpoint.mock.calls) {
      expect(call[0]).toBe("environment.readNow");
      expect(call[1]).toEqual({ environmentId: "env-test-1" });
    }
    expect(await configFileContents()).toBe(before);
  });

  it("waits for the accepted write before handing it to the host", async () => {
    await signInAndEnroll();
    runHost("host-test-1", { "environment.readNow": { applied: true } });
    const fetchBefore = globalThis.fetch;
    let releaseWrite: () => void = () => {};
    let writeStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const response = await fetchBefore(input, init);
        if (
          init?.method === "PUT" &&
          new URL(String(input)).pathname === VARIABLE_ITEM_PATH
        ) {
          writeStarted();
          await held;
        }
        return response;
      },
    );
    const command = buildConfigEnvSetCommand({ key: "ORDER", value: "v" })(
      makeCtx(),
    );
    await started;
    expect(hostMethodsAsked()).toEqual([]);
    releaseWrite();
    expect(await command).toMatchObject({ human: "ORDER=v", exitCode: 0 });
    expect(hostMethodsAsked()).toEqual(["environment.readNow"]);
  });

  it.each([
    ["refused", hostRefusal("environment.readNow")],
    ["timeout", hostFailure(CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN)],
    ["not applied", { applied: false }],
    ["no host", null],
  ])("preserves the save result when hand-over is %s", async (_, answer) => {
    await signInAndEnroll();
    if (answer !== null)
      runHost("host-test-1", { "environment.readNow": answer });
    const result = await buildConfigEnvSetCommand({ key: "SAVE", value: "v" })(
      makeCtx(),
    );
    expect(result).toEqual({
      data: { key: "SAVE", value: "v" },
      human: "SAVE=v",
      exitCode: 0,
    });
  });

  it.each(["agent", "desktop"] as const)(
    "hands the running host an environment save from the %s session, so the list a person asks the host for next has it",
    async (session) => {
      await signInAndEnroll();
      if (session === "desktop") h.runByDesktop.mockReturnValue(true);
      else {
        vi.stubEnv("TRAYCER_AGENT_ID", "agent-fixture");
        h.isAgentSession.mockReturnValue(true);
      }
      try {
        runHost("host-test-1", {});
        // A stand-in for the host's contract: `environment.readNow` re-reads
        // the environment into the copy `config.env.list` answers from. The
        // host's side of it is tested with the host.
        let hostCopy: readonly {
          readonly key: unknown;
          readonly value: unknown;
        }[] = [];
        h.callHostRpcAtResolvedEndpoint.mockImplementation(
          async (method: string) => {
            if (method === "environment.readNow") {
              hostCopy = variableRows.map((row) => ({
                key: row.key,
                value:
                  typeof row.value === "object" &&
                  row.value !== null &&
                  "value" in row.value
                    ? row.value.value
                    : null,
              }));
              return { applied: true };
            }
            if (method === "config.env.list") return { entries: hostCopy };
            throw new Error(`unexpected host method ${method}`);
          },
        );

        await buildConfigEnvSetCommand({
          key: "AGENT_SAVE",
          value: "from-agent",
        })(makeCtx());

        expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledExactlyOnceWith(
          "environment.readNow",
          { environmentId: "env-test-1" },
          { hostId: "host-test-1", websocketUrl: "ws://127.0.0.1:4321/rpc" },
          {
            token: signedInCredentials.token,
            authnBaseUrl: config.authnBaseUrl,
            userId: signedInCredentials.user.id,
          },
          expect.anything(),
        );

        // A person asks next, from their own terminal.
        h.runByDesktop.mockReturnValue(false);
        h.isAgentSession.mockReturnValue(false);
        vi.unstubAllEnvs();
        expect((await buildConfigEnvListCommand()(makeCtx())).data).toEqual([
          { key: "AGENT_SAVE", value: "from-agent" },
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("does not hand over a rejected authn write", async () => {
    await signInAndEnroll();
    runHost("host-test-1", { "environment.readNow": { applied: true } });
    responseOverrides.set(
      `PUT ${VARIABLE_ITEM_PATH}`,
      Response.json({ error: "denied" }, { status: 403 }),
    );
    await expect(
      buildConfigEnvSetCommand({ key: "DENIED", value: "v" })(makeCtx()),
    ).rejects.toBeDefined();
    expect(hostMethodsAsked()).toEqual([]);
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

  it("uses the running host when authn is unreachable for an environment write", async () => {
    await signInAndEnroll();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    h.callHostRpcAtResolvedEndpoint.mockResolvedValue({
      key: "HOST_FALLBACK_KEY",
      value: "host-value",
    });

    await buildConfigEnvSetCommand({
      key: "HOST_FALLBACK_KEY",
      value: "requested",
    })(makeCtx());

    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
    expect(h.callHostRpcAtResolvedEndpoint.mock.calls[0]?.[0]).toBe(
      "config.env.set",
    );
    expect(await getEnvOverride("HOST_FALLBACK_KEY")).toBeUndefined();
  });

  it("accepts the running host's shared-delete answer during an authn outage", async () => {
    await signInAndEnroll();
    responseOverrides.set(
      `GET ${HOSTS_PATH}`,
      new Response(null, { status: 503 }),
    );
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    // Replay the resolver's success response for a queued shared delete.
    h.callHostRpcAtResolvedEndpoint.mockResolvedValue({
      key: "INHERITED",
      deleted: true,
    });

    const result = await buildConfigEnvDeleteCommand({ key: "INHERITED" })(
      makeCtx(),
    );

    expect(result.data).toEqual({ key: "INHERITED", deleted: true });
    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledWith(
      "config.env.delete",
      { key: "INHERITED" },
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(await configFileContents()).toBeNull();
  });

  it("rereads placement and the new item's revision once after a binding refusal", async () => {
    await signInAndEnroll();
    responseSequences.set(`GET ${HOSTS_PATH}`, [
      Response.json({ hosts: hostPlacements }),
      Response.json({
        hosts: [personsComputer("env-test-2")],
      }),
    ]);
    responseOverrides.set(
      `PUT ${VARIABLE_ITEM_PATH}`,
      Response.json({ code: "host_not_bound" }, { status: 409 }),
    );
    const newRowsPath = "/api/v3/environments/env-test-2/items?kind=variable";
    const newWritePath = "/api/v3/environments/env-test-2/items/variable";
    responseOverrides.set(
      `GET ${newRowsPath}`,
      Response.json({
        items: [
          { key: "MOVED", os: "any", value: { value: "old" }, revision: 8 },
        ],
      }),
    );
    responseOverrides.set(
      `PUT ${newWritePath}`,
      Response.json({ revision: 9 }),
    );

    await buildConfigEnvSetCommand({ key: "MOVED", value: "example" })(
      makeCtx(),
    );

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${HOSTS_PATH}`,
      `GET ${VARIABLE_ROWS_PATH}`,
      `PUT ${VARIABLE_ITEM_PATH}`,
      `GET ${HOSTS_PATH}`,
      `GET ${newRowsPath}`,
      `PUT ${newWritePath}`,
    ]);
    expect(lastCall("PUT", newWritePath)?.body).toEqual({
      key: "MOVED",
      os: null,
      value: { value: "example" },
      revision: 8,
      upload: null,
    });
    expect(
      calls
        .filter(
          ({ method, path }) =>
            method === "PUT" && path.endsWith("/items/variable"),
        )
        .map(({ expectedHostId }) => expectedHostId),
    ).toEqual(["host-test-1", "host-test-1"]);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
  });

  it("does not reread placement after a revision conflict", async () => {
    await signInAndEnroll();
    variableRows = [
      { key: "CONFLICTED", os: "any", value: { value: "old" }, revision: 4 },
    ];
    responseOverrides.set(
      `PUT ${VARIABLE_ITEM_PATH}`,
      Response.json(
        {
          code: "revision_conflict",
          current: {
            key: "CONFLICTED",
            os: "any",
            value: { value: "newer" },
            revision: 5,
          },
        },
        { status: 409 },
      ),
    );

    await expect(
      buildConfigEnvSetCommand({ key: "CONFLICTED", value: "requested" })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "This setting was changed somewhere else just now.",
    });

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${HOSTS_PATH}`,
      `GET ${VARIABLE_ROWS_PATH}`,
      `PUT ${VARIABLE_ITEM_PATH}`,
    ]);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
  });

  it("stops after a repeated binding refusal with the same stale error", async () => {
    await signInAndEnroll();
    await setEnvOverride("LOCAL_ONLY", "preserve");
    const before = await configFileContents();
    variableRows = [
      { key: "STILL_MOVING", os: "any", value: { value: "old" }, revision: 4 },
    ];
    responseSequences.set(`GET ${HOSTS_PATH}`, [
      Response.json({ hosts: hostPlacements }),
      Response.json({
        hosts: [personsComputer("env-test-2")],
      }),
    ]);
    responseOverrides.set(
      `PUT ${VARIABLE_ITEM_PATH}`,
      Response.json({ code: "host_not_bound" }, { status: 409 }),
    );
    const newRowsPath = "/api/v3/environments/env-test-2/items?kind=variable";
    const newWritePath = "/api/v3/environments/env-test-2/items/variable";
    responseOverrides.set(
      `GET ${newRowsPath}`,
      Response.json({
        items: [
          {
            key: "STILL_MOVING",
            os: "any",
            value: { value: "old" },
            revision: 8,
          },
        ],
      }),
    );
    responseOverrides.set(
      `PUT ${newWritePath}`,
      Response.json({ code: "host_not_bound" }, { status: 409 }),
    );

    await expect(
      buildConfigEnvSetCommand({ key: "STILL_MOVING", value: "requested" })(
        makeCtx(),
      ),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.UNEXPECTED,
      message: "This setting was changed somewhere else just now.",
    });

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${HOSTS_PATH}`,
      `GET ${VARIABLE_ROWS_PATH}`,
      `PUT ${VARIABLE_ITEM_PATH}`,
      `GET ${HOSTS_PATH}`,
      `GET ${newRowsPath}`,
      `PUT ${newWritePath}`,
    ]);
    expect(
      calls
        .filter(
          ({ method, path }) =>
            method === "PUT" && path.endsWith("/items/variable"),
        )
        .map(({ expectedHostId }) => expectedHostId),
    ).toEqual(["host-test-1", "host-test-1"]);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await configFileContents()).toBe(before);
  });

  it("rereads placement and the deleted item's revision once after a binding refusal", async () => {
    await signInAndEnroll();
    variableRows = [
      { key: "MOVED_DELETE", os: "any", value: { value: "old" }, revision: 3 },
    ];
    responseSequences.set(`GET ${HOSTS_PATH}`, [
      Response.json({ hosts: hostPlacements }),
      Response.json({
        hosts: [personsComputer("env-test-2")],
      }),
    ]);
    responseOverrides.set(
      `DELETE ${VARIABLE_ITEM_PATH}`,
      Response.json({ code: "host_not_bound" }, { status: 409 }),
    );
    const newRowsPath = "/api/v3/environments/env-test-2/items?kind=variable";
    const newWritePath = "/api/v3/environments/env-test-2/items/variable";
    responseOverrides.set(
      `GET ${newRowsPath}`,
      Response.json({
        items: [
          {
            key: "MOVED_DELETE",
            os: "any",
            value: { value: "old" },
            revision: 8,
          },
        ],
      }),
    );
    responseOverrides.set(
      `DELETE ${newWritePath}`,
      new Response(null, { status: 204 }),
    );

    await buildConfigEnvDeleteCommand({ key: "MOVED_DELETE" })(makeCtx());

    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${HOSTS_PATH}`,
      `GET ${VARIABLE_ROWS_PATH}`,
      `DELETE ${VARIABLE_ITEM_PATH}`,
      `GET ${HOSTS_PATH}`,
      `GET ${newRowsPath}`,
      `DELETE ${newWritePath}`,
    ]);
    expect(lastCall("DELETE", newWritePath)?.body).toEqual({
      key: "MOVED_DELETE",
      os: null,
      revision: 8,
      upload: null,
    });
    expect(
      calls
        .filter(
          ({ method, path }) =>
            method === "DELETE" && path.endsWith("/items/variable"),
        )
        .map(({ expectedHostId }) => expectedHostId),
    ).toEqual(["host-test-1", "host-test-1"]);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
  });

  it("reports authn unreachable without asking the host when the items read fails", async () => {
    await signInAndEnroll();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        if (
          url.pathname === "/api/v3/environments/env-test-1/items" &&
          init?.method === "GET"
        ) {
          throw new Error("offline");
        }
        if (
          init?.method === "GET" &&
          `${url.pathname}${url.search}` === HOSTS_PATH
        ) {
          return Response.json({ hosts: hostPlacements });
        }
        if (
          init?.method === "GET" &&
          `${url.pathname}${url.search}` === VARIABLE_ROWS_PATH
        ) {
          return Response.json({ items: variableRows });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }),
    );
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    const error = await buildConfigEnvSetCommand({
      key: "ITEMS_READ_FALLBACK",
      value: "requested",
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({ code: CLI_ERROR_CODES.CLOUD_UNREACHABLE });
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await configFileContents()).toBeNull();
  });

  it.each(["desktop", "agent"] as const)(
    "asks the Local host to save when placement is unreachable from %s",
    async (session) => {
      await signInAndEnroll();
      if (session === "desktop") h.runByDesktop.mockReturnValue(true);
      else {
        vi.stubEnv("TRAYCER_AGENT_ID", "agent-fixture");
        h.isAgentSession.mockReturnValue(true);
      }
      try {
        failFetch();
        runHost("host-test-1", {
          "config.env.set": { key: "OFFLINE_KEY", value: "value" },
        });
        const result = await buildConfigEnvSetCommand({
          key: "OFFLINE_KEY",
          value: "value",
        })(makeCtx());
        expect(result.data).toMatchObject({
          key: "OFFLINE_KEY",
          value: "value",
        });
        expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledWith(
          "config.env.set",
          { key: "OFFLINE_KEY", value: "value", executableWriteGrant: null },
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(await configFileContents()).toBeNull();
      } finally {
        if (session === "agent") vi.unstubAllEnvs();
      }
    },
  );

  it("reports an unreachable placement when Desktop's host refuses the save", async () => {
    await signInAndEnroll();
    h.runByDesktop.mockReturnValue(true);
    failFetch();
    runHost("host-test-1", {
      "config.env.set": new HostRpcError({
        code: "RPC_ERROR",
        message: "Change this in the dashboard.",
        requestId: "request-1",
        method: "config.env.set",
        fatalDetails: null,
      }),
    });
    const error = await buildConfigEnvSetCommand({
      key: "OFFLINE_KEY",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: CLI_ERROR_CODES.CLOUD_UNREACHABLE });
    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
    expect(await configFileContents()).toBeNull();
  });

  it.each([
    "Change this in Settings ▸ Personal.",
    "Change this in Settings ▸ acme.",
    "Change this in Settings ▸ your team.",
    "Change this in Settings.",
  ])(
    "reports an unreachable placement when Desktop's host refuses the save with %j",
    async (message) => {
      await signInAndEnroll();
      h.runByDesktop.mockReturnValue(true);
      failFetch();
      runHost("host-test-1", {
        "config.env.set": new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "request-1",
          method: "config.env.set",
          fatalDetails: null,
        }),
      });
      const error = await buildConfigEnvSetCommand({
        key: "OFFLINE_KEY",
        value: "value",
      })(makeCtx()).catch((value: unknown) => value);
      expect(error).toMatchObject({ code: CLI_ERROR_CODES.CLOUD_UNREACHABLE });
      expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
      expect(await configFileContents()).toBeNull();
    },
  );

  it("saves to the shared file without asking the host when Desktop has Local placement", async () => {
    await signInAndEnroll();
    h.runByDesktop.mockReturnValue(true);
    hostPlacements = [personsComputer(null)];
    runHost("host-test-1", {
      "config.env.set": { key: "LOCAL_KEY", value: "host-value" },
    });
    await buildConfigEnvSetCommand({ key: "LOCAL_KEY", value: "file-value" })(
      makeCtx(),
    );
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await getEnvOverride("LOCAL_KEY")).toBe("file-value");
  });

  it("reports authn unreachable when placement fails and the host refuses the save", async () => {
    await signInAndEnroll();
    failFetch();
    runHost("host-test-1", {
      "config.env.set": new HostRpcError({
        code: "RPC_ERROR",
        message: "Change this in the dashboard.",
        requestId: "request-1",
        method: "config.env.set",
        fatalDetails: null,
      }),
    });
    const error = await buildConfigEnvSetCommand({
      key: "OFFLINE",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: CLI_ERROR_CODES.CLOUD_UNREACHABLE });
    expect(h.callHostRpcAtResolvedEndpoint).toHaveBeenCalledOnce();
    expect(await configFileContents()).toBeNull();
  });

  it("does not fall back to a running host when the authn PUT fails", async () => {
    await signInAndEnroll();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        if (
          url.pathname === "/api/v3/environments/env-test-1/items/variable" &&
          init?.method === "PUT"
        ) {
          throw new Error("offline");
        }
        if (
          init?.method === "GET" &&
          `${url.pathname}${url.search}` === HOSTS_PATH
        ) {
          return Response.json({ hosts: hostPlacements });
        }
        if (
          init?.method === "GET" &&
          `${url.pathname}${url.search}` === VARIABLE_ROWS_PATH
        ) {
          return Response.json({ items: variableRows });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }),
    );
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });

    const error = await buildConfigEnvSetCommand({
      key: "PUT_UNREACHABLE",
      value: "requested",
    })(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "Could not reach the authn service; check your network.",
    });
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await configFileContents()).toBeNull();
  });

  it("lists the running host's variables, not the file's, when authn is unreachable", async () => {
    await signInAndEnroll();
    await setEnvOverride("FILE_VALUE", "file-value");
    failFetch();
    runHost("host-test-1", {
      "config.env.list": {
        entries: [
          { key: "FILE_VALUE", value: "host-value" },
          { key: "HOST_ONLY", value: "host-only" },
        ],
      },
    });

    const result = await buildConfigEnvListCommand()(makeCtx());

    expect(result.data).toEqual([
      { key: "FILE_VALUE", value: "host-value" },
      { key: "HOST_ONLY", value: "host-only" },
    ]);
    expect(hostMethodsAsked()).toEqual(["config.env.list"]);
  });

  it("lists the running host's variables, not the file's, when the enrollment record cannot be parsed", async () => {
    await signInAndEnroll();
    await writeEnrollmentRecord(
      hostEnrollmentRecordPath(config.environment),
      '{"hostId":',
    );
    await setEnvOverride("FILE_VALUE", "file-value");
    runHost("host-test-1", {
      "config.env.list": {
        entries: [{ key: "FILE_VALUE", value: "host-value" }],
      },
    });

    const result = await buildConfigEnvListCommand()(makeCtx());

    expect(result.data).toEqual([{ key: "FILE_VALUE", value: "host-value" }]);
    expect(calls).toEqual([]);
  });

  it("lists the running host's variables when authn confirms the host is Local", async () => {
    await signInAndEnroll();
    hostPlacements = [personsComputer(null)];
    await setEnvOverride("FILE_VALUE", "file-value");
    runHost("host-test-1", {
      "config.env.list": {
        entries: [{ key: "FILE_VALUE", value: "host-value" }],
      },
    });

    const result = await buildConfigEnvListCommand()(makeCtx());

    expect(result.data).toEqual([{ key: "FILE_VALUE", value: "host-value" }]);
  });

  it("lists the file when no host is running and nobody is signed in or authn confirms Local", async () => {
    await setEnvOverride("FILE_VALUE", "file-value");
    const signedOut = await buildConfigEnvListCommand()(makeCtx());
    expect(signedOut.data).toEqual([
      { key: "FILE_VALUE", value: "file-value" },
    ]);
    expect(calls).toEqual([]);

    await signInAndEnroll();
    hostPlacements = [personsComputer(null)];
    const local = await buildConfigEnvListCommand()(makeCtx());
    expect(local.data).toEqual([{ key: "FILE_VALUE", value: "file-value" }]);
    expect(calls.map((call) => call.path)).toEqual([HOSTS_PATH]);
    expect(calls[0]?.listRead).toBe("cli-config:user-action");
  });

  it("fails to list when the enrollment record cannot be parsed and no host is running", async () => {
    await signInAndEnroll();
    await writeEnrollmentRecord(
      hostEnrollmentRecordPath(config.environment),
      '{"hostId":',
    );
    await setEnvOverride("FILE_VALUE", "file-value");

    const error = await buildConfigEnvListCommand()(makeCtx()).catch(
      (value: unknown) => value,
    );

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
  });

  it("fails to list file values when authn is unreachable and no host is running", async () => {
    await signInAndEnroll();
    await setEnvOverride("FILE_VALUE", "local-value");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    const error = await buildConfigEnvListCommand()(makeCtx()).catch(
      (value: unknown) => value,
    );

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "Could not reach the authn service; check your network.",
    });
  });

  it("does not fall back to a running host when authn rejects the stored sign-in", async () => {
    await signInAndEnroll();
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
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
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await configFileContents()).toBeNull();
  });

  it("reports unconfirmed ownership when a refused refresh is overtaken by another sign-in", async () => {
    await signInAndEnroll();
    responseOverrides.set(
      `PUT ${VARIABLE_ITEM_PATH}`,
      Response.json({ error: "unauthorized" }, { status: 401 }),
    );
    const fetchBefore = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        if (new URL(String(input)).pathname === "/api/v3/auth/refresh") {
          await writeCredentialsFile(
            cliCredentialsPath(config.environment),
            replacementCredentials,
            0,
          );
          return Response.json(
            { error: "invalid refresh token" },
            { status: 401 },
          );
        }
        return fetchBefore(input, init);
      }),
    );
    const error = await buildConfigEnvSetCommand({
      key: "CHANGED_SIGNIN",
      value: "value",
    })(makeCtx()).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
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

describe("config env get and shell get read what is in force", () => {
  const HOST_SHELL = {
    path: "/host/shell",
    args: ["--host"],
    synthesised: false,
  };
  const HOST_ANSWERS = {
    "config.env.list": {
      entries: [
        { key: "FILE_VALUE", value: "host-value" },
        { key: "UNSET_KEY", value: null },
      ],
    },
    "config.shell.get": HOST_SHELL,
  };
  const FILE_SHELL = { path: "/file/shell", args: ["--file"] };

  async function writeFileValues(): Promise<void> {
    await setEnvOverride("FILE_VALUE", "file-value");
    await setEnvOverride("FILE_ONLY", "file-only");
    await setShell(FILE_SHELL.path, FILE_SHELL.args);
  }

  function getEnv(key: string): Promise<unknown> {
    return buildConfigEnvGetCommand({ key })(makeCtx()).then(
      (result) => result.data,
    );
  }

  const unreadablePlacements: readonly {
    readonly name: string;
    readonly arrange: () => Promise<void>;
  }[] = [
    { name: "authn is unreachable", arrange: async () => failFetch() },
    {
      name: "the enrollment record cannot be parsed",
      arrange: () =>
        writeEnrollmentRecord(
          hostEnrollmentRecordPath(config.environment),
          '{"hostId":',
        ),
    },
    {
      name: "authn confirms the host is Local",
      arrange: async () => {
        hostPlacements = [personsComputer(null)];
      },
    },
  ];

  it("gets the environment's value for a name it holds and the file's for a name only the file has, when no host answers", async () => {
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
    await setEnvOverride("SHARED", "file-value");
    await setEnvOverride("FILE_ONLY", "file-only");

    expect(await getEnv("ENV_ONLY")).toEqual({
      key: "ENV_ONLY",
      value: "environment-only",
    });
    expect(
      (await buildConfigEnvGetCommand({ key: "SHARED" })(makeCtx())).data,
    ).toEqual({
      key: "SHARED",
      value: "environment",
    });
    expect(await getEnv("FILE_ONLY")).toEqual({
      key: "FILE_ONLY",
      value: "file-only",
    });
    await expect(getEnv("FILE_VALUE")).rejects.toMatchObject({
      code: CLI_ERROR_CODES.CONFIG_MISSING_KEY,
    });
    expect(hostMethodsAsked()).toEqual([]);
  });

  it("gets the file's shell where the environment has no shell row, when no host answers", async () => {
    await signInAndEnroll();
    await writeFileValues();

    const result = await configShellGetCommand(makeCtx());

    expect(result.data).toMatchObject(FILE_SHELL);
    expect(lastCall("GET", SHELL_ROWS_PATH)).toBeDefined();
    expect(hostMethodsAsked()).toEqual([]);
  });

  it("asks the running host first in an environment, whatever the environment holds", async () => {
    await signInAndEnroll();
    await writeFileValues();
    variableRows = [
      {
        key: "FILE_VALUE",
        os: "any",
        value: { value: "environment" },
        revision: 1,
      },
    ];
    shellRows = [
      {
        key: "shell",
        os: "any",
        value: { path: "/env/any-shell", args: ["--any"] },
        revision: 1,
      },
    ];
    runHost("host-test-1", HOST_ANSWERS);

    expect(await getEnv("FILE_VALUE")).toEqual({
      key: "FILE_VALUE",
      value: "host-value",
    });
    expect((await buildConfigEnvListCommand()(makeCtx())).data).toEqual([
      { key: "FILE_VALUE", value: "host-value" },
      { key: "UNSET_KEY", value: null },
    ]);
    expect((await configShellGetCommand(makeCtx())).data).toEqual(HOST_SHELL);
    expect(hostMethodsAsked()).toEqual([
      "config.env.list",
      "config.env.list",
      "config.shell.get",
    ]);
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
  });

  type FileEntry = "none" | "file-value" | "mask";

  // Each row mirrors the host's spawn layering in
  // traycer-host/src/domain/environment/__tests__/spawn-layer.test.ts: "uses
  // the environment's value for a name it holds, never the shared file's
  // entry for it" and "layers received values, in-force saves and shared-file
  // entries, while honoring claims and masks".
  it.each<{
    readonly environment: "holds" | "nothing";
    readonly file: FileEntry;
    readonly shown: string | null | undefined;
  }>([
    { environment: "holds", file: "none", shown: "environment-value" },
    { environment: "holds", file: "file-value", shown: "environment-value" },
    { environment: "holds", file: "mask", shown: "environment-value" },
    { environment: "nothing", file: "file-value", shown: "file-value" },
    { environment: "nothing", file: "mask", shown: null },
    { environment: "nothing", file: "none", shown: undefined },
  ])(
    "shows $shown for a name the environment $environment with file entry $file, when no host answers",
    async ({ environment, file, shown }) => {
      await signInAndEnroll();
      const name = "TABLE_NAME";
      if (environment === "holds") {
        variableRows = [
          {
            key: name,
            os: "any",
            value: { value: "environment-value" },
            revision: 1,
          },
        ];
      }
      if (file === "file-value") await setEnvOverride(name, "file-value");
      if (file === "mask") await setEnvOverride(name, null);

      const listed = (await buildConfigEnvListCommand()(makeCtx())).data;
      expect(listed).toEqual(
        shown === undefined ? [] : [{ key: name, value: shown }],
      );
      if (shown === undefined) {
        await expect(getEnv(name)).rejects.toMatchObject({
          code: CLI_ERROR_CODES.CONFIG_MISSING_KEY,
        });
      } else {
        expect(await getEnv(name)).toEqual({ key: name, value: shown });
      }
      expect(hostMethodsAsked()).toEqual([]);
    },
  );

  it.each(unreadablePlacements)(
    "returns exactly the running host's answer, not the file's, when $name",
    async ({ arrange }) => {
      await signInAndEnroll();
      await writeFileValues();
      await arrange();
      runHost("host-test-1", HOST_ANSWERS);

      expect(await getEnv("FILE_VALUE")).toEqual({
        key: "FILE_VALUE",
        value: "host-value",
      });
      expect(await getEnv("UNSET_KEY")).toEqual({
        key: "UNSET_KEY",
        value: null,
      });
      await expect(getEnv("FILE_ONLY")).rejects.toMatchObject({
        code: CLI_ERROR_CODES.CONFIG_MISSING_KEY,
        message: "(no override for FILE_ONLY)",
      });
      const shell = await configShellGetCommand(makeCtx());

      expect(shell.data).toEqual(HOST_SHELL);
      expect(hostMethodsAsked()).toEqual([
        "config.env.list",
        "config.env.list",
        "config.env.list",
        "config.shell.get",
      ]);
    },
  );

  it("gets the file's values when no host is running and nobody is signed in or authn confirms Local", async () => {
    await writeFileValues();
    expect(await getEnv("FILE_VALUE")).toEqual({
      key: "FILE_VALUE",
      value: "file-value",
    });
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject(
      FILE_SHELL,
    );
    expect(calls).toEqual([]);

    await signInAndEnroll();
    hostPlacements = [personsComputer(null)];
    expect(await getEnv("FILE_VALUE")).toEqual({
      key: "FILE_VALUE",
      value: "file-value",
    });
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject(
      FILE_SHELL,
    );
  });

  it("fails both gets when the enrollment record cannot be parsed and no host is running", async () => {
    await signInAndEnroll();
    await writeEnrollmentRecord(
      hostEnrollmentRecordPath(config.environment),
      '{"hostId":',
    );
    await writeFileValues();

    const expected = {
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    };
    await expect(getEnv("FILE_VALUE")).rejects.toMatchObject(expected);
    await expect(configShellGetCommand(makeCtx())).rejects.toMatchObject(
      expected,
    );
  });

  it("fails both gets when authn is unreachable and no host is running", async () => {
    await signInAndEnroll();
    await writeFileValues();
    failFetch();

    const expected = {
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "Could not reach the authn service; check your network.",
    };
    await expect(getEnv("FILE_VALUE")).rejects.toMatchObject(expected);
    await expect(configShellGetCommand(makeCtx())).rejects.toMatchObject(
      expected,
    );
  });
});

describe("config reads when a running host gives no answer or none can be asked", () => {
  const FILE_SHELL = { path: "/file/shell", args: ["--file"] };
  const HOST_SHELL = {
    path: "/host/shell",
    args: ["--host"],
    synthesised: false,
  };

  async function writeFileValues(): Promise<void> {
    await setEnvOverride("FILE_VALUE", "file-value");
    await setShell(FILE_SHELL.path, FILE_SHELL.args);
  }

  it("reads the file and never asks the host when nobody is signed in", async () => {
    await writeFileValues();
    runHost("host-test-1", {
      "config.env.list": {
        entries: [{ key: "FILE_VALUE", value: "host-value" }],
      },
      "config.shell.get": HOST_SHELL,
    });

    const listed = await buildConfigEnvListCommand()(makeCtx());
    const got = await buildConfigEnvGetCommand({ key: "FILE_VALUE" })(
      makeCtx(),
    );
    const shell = await configShellGetCommand(makeCtx());

    expect(listed.data).toEqual([{ key: "FILE_VALUE", value: "file-value" }]);
    expect(got.data).toEqual({ key: "FILE_VALUE", value: "file-value" });
    expect(shell.data).toMatchObject(FILE_SHELL);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  describe("with Local placement and a populated shared file", () => {
    beforeEach(async () => {
      await signInAndEnroll();
      hostPlacements = [personsComputer(null)];
      await writeFileValues();
    });

    it.each([
      { name: "cannot be reached", code: CLI_ERROR_CODES.HOST_UNREACHABLE },
      {
        name: "loses the answer",
        code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      },
    ])(
      "lists and gets the file's entries when the host $name",
      async ({ code }) => {
        runHost("host-test-1", { "config.env.list": hostFailure(code) });

        const listed = await buildConfigEnvListCommand()(makeCtx());
        const got = await buildConfigEnvGetCommand({ key: "FILE_VALUE" })(
          makeCtx(),
        );

        expect(listed.data).toEqual([
          { key: "FILE_VALUE", value: "file-value" },
        ]);
        expect(got.data).toEqual({ key: "FILE_VALUE", value: "file-value" });
        expect(hostMethodsAsked()).toEqual([
          "config.env.list",
          "config.env.list",
        ]);
      },
    );

    it("fails to list with the host's refusal instead of reading the file", async () => {
      runHost("host-test-1", {
        "config.env.list": hostRefusal("config.env.list"),
      });

      await expect(
        buildConfigEnvListCommand()(makeCtx()),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.ROLE_FORBIDDEN,
        message: "traycer: E_ROLE_FORBIDDEN",
      });
      expect(hostMethodsAsked()).toEqual(["config.env.list"]);
    });

    it("gets the shell from the host, and from the file when the host gives no answer", async () => {
      runHost("host-test-1", { "config.shell.get": HOST_SHELL });
      expect((await configShellGetCommand(makeCtx())).data).toEqual(HOST_SHELL);

      runHost("host-test-1", {
        "config.shell.get": hostFailure(CLI_ERROR_CODES.HOST_UNREACHABLE),
      });
      expect((await configShellGetCommand(makeCtx())).data).toMatchObject(
        FILE_SHELL,
      );
    });
  });
});

describe("config env on a dev slot whose host runs under a pooled identity", () => {
  const POOL_IDENTITY = "pool-identity-a";
  const HOST_ANSWERS = {
    "config.env.list": {
      entries: [{ key: "HOST_ONLY", value: "host-value" }],
    },
    "config.env.set": { key: "SLOT_KEY", value: "requested" },
    "config.env.delete": { key: "SLOT_KEY", deleted: true },
  };
  const ENV_ONLY_ROWS = [
    {
      key: "ENV_ONLY",
      os: null,
      value: { value: "environment" },
      revision: 1,
    },
  ];

  beforeEach(() => {
    vi.stubEnv(DEV_DESKTOP_SLOT_ENV, "slot-a");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function enrollPooledIdentity(hostId: string): Promise<void> {
    await writeEnrollmentRecord(
      hostDevIdentityEnrollmentRecordPath(POOL_IDENTITY),
      JSON.stringify({ hostId }),
    );
  }

  async function enrollOwnSlot(hostId: string): Promise<void> {
    await writeEnrollmentRecord(
      hostEnrollmentRecordPath(config.environment),
      JSON.stringify({ hostId }),
    );
  }

  it("reaches authn for set and delete, and for list when no host answers, as an installed build does", async () => {
    await signIn();
    await enrollPooledIdentity("host-test-1");
    await serveHost("host-test-1", HOST_ANSWERS, "proven");
    variableRows = [
      { key: "SLOT_KEY", os: "any", value: { value: "old" }, revision: 3 },
    ];

    await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
      makeCtx(),
    );
    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toMatchObject({
      key: "SLOT_KEY",
      value: { value: "requested" },
      revision: 3,
    });

    variableRows = [
      { key: "SLOT_KEY", os: "any", value: { value: "old" }, revision: 4 },
    ];
    await buildConfigEnvDeleteCommand({ key: "SLOT_KEY" })(makeCtx());
    expect(lastCall("DELETE", VARIABLE_ITEM_PATH)?.body).toMatchObject({
      key: "SLOT_KEY",
    });

    variableRows = ENV_ONLY_ROWS;
    hostNotRunning();
    const listed = await buildConfigEnvListCommand()(makeCtx());
    expect(listed.data).toEqual([{ key: "ENV_ONLY", value: "environment" }]);

    expect(hostMethodsAsked()).toEqual([
      "environment.readNow",
      "environment.readNow",
    ]);
    expect(await configFileContents()).toBeNull();
  });

  it("gets env and shell from authn when the pooled record names the serving host and no host answers", async () => {
    await signIn();
    await enrollPooledIdentity("host-test-1");
    await serveHost("host-test-1", HOST_ANSWERS, "proven");
    hostNotRunning();
    variableRows = ENV_ONLY_ROWS;
    shellRows = [
      {
        key: "shell",
        os: "any",
        value: { path: "/env/any-shell", args: ["--any"] },
        revision: 1,
      },
    ];

    const env = await buildConfigEnvGetCommand({ key: "ENV_ONLY" })(makeCtx());
    const shell = await configShellGetCommand(makeCtx());

    expect(env.data).toEqual({ key: "ENV_ONLY", value: "environment" });
    expect(shell.data).toEqual({
      path: "/env/any-shell",
      args: ["--any"],
      synthesised: false,
    });
    expect(hostMethodsAsked()).toEqual([]);
  });

  it("reaches authn for set and for a read no host answers when another pooled record is unparseable", async () => {
    await signIn();
    await writeEnrollmentRecord(
      hostDevIdentityEnrollmentRecordPath("pool-identity-a-broken"),
      '{"hostId":',
    );
    await writeEnrollmentRecord(
      hostDevIdentityEnrollmentRecordPath("pool-identity-b-valid"),
      JSON.stringify({ hostId: "host-test-1" }),
    );
    await serveHost("host-test-1", HOST_ANSWERS, "proven");
    variableRows = ENV_ONLY_ROWS;

    await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
      makeCtx(),
    );
    hostNotRunning();
    const listed = await buildConfigEnvListCommand()(makeCtx());

    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toMatchObject({
      key: "SLOT_KEY",
      value: { value: "requested" },
    });
    expect(listed.data).toEqual([
      { key: "ENV_ONLY", value: "environment" },
      { key: "SLOT_KEY", value: "requested" },
    ]);
    expect(hostMethodsAsked()).toEqual(["environment.readNow"]);
  });

  it("refuses set and lists from the host when the only pooled record is unparseable", async () => {
    await signIn();
    await writeEnrollmentRecord(
      hostDevIdentityEnrollmentRecordPath(POOL_IDENTITY),
      '{"hostId":',
    );
    await serveHost("host-test-1", HOST_ANSWERS, "proven");

    const error = await buildConfigEnvSetCommand({
      key: "SLOT_KEY",
      value: "requested",
    })(makeCtx()).catch((value: unknown) => value);
    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      message: "This computer's ownership could not be confirmed. Try again.",
    });
    expect(hostMethodsAsked()).toEqual([]);
    expect(await configFileContents()).toBeNull();

    const listed = await buildConfigEnvListCommand()(makeCtx());
    expect(listed.data).toEqual([{ key: "HOST_ONLY", value: "host-value" }]);
    expect(hostMethodsAsked()).toEqual(["config.env.list"]);
  });

  it("goes to the host when no record names the host serving the slot", async () => {
    await signIn();
    await enrollPooledIdentity("another-host");
    await enrollOwnSlot("yet-another-host");
    await serveHost("host-test-1", HOST_ANSWERS, "proven");

    await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
      makeCtx(),
    );
    await buildConfigEnvDeleteCommand({ key: "SLOT_KEY" })(makeCtx());
    const listed = await buildConfigEnvListCommand()(makeCtx());

    expect(hostMethodsAsked()).toEqual([
      "config.env.set",
      "config.env.delete",
      "config.env.list",
    ]);
    expect(listed.data).toEqual([{ key: "HOST_ONLY", value: "host-value" }]);
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
    expect(await configFileContents()).toBeNull();
  });

  it("saves and reads the environment of the host serving the slot, not the one an old own record names", async () => {
    await signIn();
    await enrollOwnSlot("host-old");
    await enrollPooledIdentity("host-new");
    hostPlacements = [
      { hostId: "host-old", environmentId: "env-old", owner: { kind: "user" } },
      {
        hostId: "host-new",
        environmentId: "env-test-1",
        owner: { kind: "user" },
      },
    ];
    await serveHost("host-new", HOST_ANSWERS, "proven");
    variableRows = ENV_ONLY_ROWS;

    await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
      makeCtx(),
    );
    hostNotRunning();
    const listed = await buildConfigEnvListCommand()(makeCtx());

    expect(lastCall("PUT", VARIABLE_ITEM_PATH)).toMatchObject({
      expectedHostId: "host-new",
      body: { key: "SLOT_KEY", value: { value: "requested" } },
    });
    expect(listed.data).toEqual([
      { key: "ENV_ONLY", value: "environment" },
      { key: "SLOT_KEY", value: "requested" },
    ]);
    expect(calls.some((call) => call.path.includes("env-old"))).toBe(false);
    expect(hostMethodsAsked()).toEqual(["environment.readNow"]);
    expect(await configFileContents()).toBeNull();
  });

  describe("a pid record that is not proof of a host", () => {
    async function expectSavesNothing(): Promise<void> {
      const error = await buildConfigEnvSetCommand({
        key: "SLOT_KEY",
        value: "requested",
      })(makeCtx()).catch((value: unknown) => value);
      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: "This computer's ownership could not be confirmed. Try again.",
      });
      expect(hostMethodsAsked()).toEqual([]);
      expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
      expect(await configFileContents()).toBeNull();
    }

    it("refuses set when the pid record is torn, and lists fail with that refusal, not the file", async () => {
      await signIn();
      await enrollOwnSlot("host-test-1");
      await serveHost("host-test-1", HOST_ANSWERS, "proven");
      await writeEnrollmentRecord(
        hostPidMetadataPath(config.environment),
        '{"pid":',
      );
      await setEnvOverride("FILE_VALUE", "file-value");
      const before = await configFileContents();

      const error = await buildConfigEnvSetCommand({
        key: "SLOT_KEY",
        value: "requested",
      })(makeCtx()).catch((value: unknown) => value);
      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: "This computer's ownership could not be confirmed. Try again.",
      });
      const listError = await buildConfigEnvListCommand()(makeCtx()).catch(
        (value: unknown) => value,
      );
      expect(listError).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
        message: "This computer's ownership could not be confirmed. Try again.",
      });
      expect(hostMethodsAsked()).toEqual([]);
      expect(calls).toEqual([]);
      expect(await configFileContents()).toBe(before);
    });

    it("refuses set and delete, and lists from the host, when a live pid record has no stamp and its host has a pooled record", async () => {
      await signIn();
      await enrollPooledIdentity("host-b");
      hostPlacements = [
        {
          hostId: "host-b",
          environmentId: "env-test-1",
          owner: { kind: "user" },
        },
      ];
      await serveHost("host-b", HOST_ANSWERS, "unproven");

      await expectSavesNothing();
      const deleted = await buildConfigEnvDeleteCommand({ key: "SLOT_KEY" })(
        makeCtx(),
      ).catch((value: unknown) => value);
      expect(deleted).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      });
      expect(calls.filter((call) => call.method !== "GET")).toEqual([]);

      const listed = await buildConfigEnvListCommand()(makeCtx());
      expect(listed.data).toEqual([{ key: "HOST_ONLY", value: "host-value" }]);
      expect(hostMethodsAsked()).toEqual(["config.env.list"]);
    });

    it("refuses set and delete, and touches nothing of the own record's environment, when an unstamped live pid names another host", async () => {
      await signIn();
      await enrollOwnSlot("host-a");
      await enrollPooledIdentity("host-b");
      hostPlacements = [
        { hostId: "host-a", environmentId: "env-a", owner: { kind: "user" } },
        {
          hostId: "host-b",
          environmentId: "env-test-1",
          owner: { kind: "user" },
        },
      ];
      await serveHost("host-b", HOST_ANSWERS, "unproven");

      await expectSavesNothing();
      const deleted = await buildConfigEnvDeleteCommand({ key: "SLOT_KEY" })(
        makeCtx(),
      ).catch((value: unknown) => value);
      expect(deleted).toMatchObject({
        code: CLI_ERROR_CODES.CLOUD_UNREACHABLE,
      });
      expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
      expect(calls.some((call) => call.path.includes("env-a"))).toBe(false);
      expect(hostMethodsAsked()).toEqual([]);
    });

    it("goes to the pooled host's environment, never the own record's, when a proven pid names another host", async () => {
      await signIn();
      await enrollOwnSlot("host-a");
      await enrollPooledIdentity("host-b");
      hostPlacements = [
        { hostId: "host-a", environmentId: "env-a", owner: { kind: "user" } },
        {
          hostId: "host-b",
          environmentId: "env-test-1",
          owner: { kind: "user" },
        },
      ];
      await serveHost("host-b", HOST_ANSWERS, "proven");
      variableRows = [
        { key: "SLOT_KEY", os: "any", value: { value: "old" }, revision: 3 },
      ];

      await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
        makeCtx(),
      );
      expect(lastCall("PUT", VARIABLE_ITEM_PATH)).toMatchObject({
        expectedHostId: "host-b",
        body: { key: "SLOT_KEY", value: { value: "requested" }, revision: 3 },
      });

      variableRows = [
        { key: "SLOT_KEY", os: "any", value: { value: "old" }, revision: 4 },
      ];
      await buildConfigEnvDeleteCommand({ key: "SLOT_KEY" })(makeCtx());
      expect(lastCall("DELETE", VARIABLE_ITEM_PATH)).toMatchObject({
        expectedHostId: "host-b",
        body: { key: "SLOT_KEY" },
      });
      expect(calls.some((call) => call.path.includes("env-a"))).toBe(false);
      expect(hostMethodsAsked()).toEqual([
        "environment.readNow",
        "environment.readNow",
      ]);
    });

    it.each(["proven", "unproven"] as const)(
      "writes to the serving host's environment from the own record when the pool directory is unreadable and the pid is %s",
      async (proof) => {
        await signIn();
        await enrollOwnSlot("host-test-1");
        await writeEnrollmentRecord(hostDevIdentityPoolRoot(), "not a folder");
        await serveHost("host-test-1", HOST_ANSWERS, proof);

        await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
          makeCtx(),
        );

        expect(lastCall("PUT", VARIABLE_ITEM_PATH)).toMatchObject({
          expectedHostId: "host-test-1",
          body: { key: "SLOT_KEY", value: { value: "requested" } },
        });
        expect(hostMethodsAsked()).toEqual(["environment.readNow"]);
        expect(await configFileContents()).toBeNull();
      },
    );

    it("refuses set when the pool directory is unreadable and the own record does not name the proven host", async () => {
      await signIn();
      await enrollOwnSlot("host-a");
      await writeEnrollmentRecord(hostDevIdentityPoolRoot(), "not a folder");
      await serveHost("host-b", HOST_ANSWERS, "proven");

      await expectSavesNothing();
    });

    it("keeps the slot's own record when the pid's stamp is another process's", async () => {
      await signIn();
      await enrollOwnSlot("host-test-1");
      await serveHost("host-b", HOST_ANSWERS, "different");

      await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
        makeCtx(),
      );

      expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.expectedHostId).toBe(
        "host-test-1",
      );
      expect(hostMethodsAsked()).toEqual([]);
      expect(await configFileContents()).toBeNull();
    });

    it("treats a pid that is not running as no host", async () => {
      await signIn();
      await enrollOwnSlot("host-test-1");
      await serveHost("host-test-1", HOST_ANSWERS, "proven");
      await writePidRecord("host-gone", deadPid(), null);

      await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
        makeCtx(),
      );

      expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.expectedHostId).toBe(
        "host-test-1",
      );
      expect(hostMethodsAsked()).toEqual([]);
      expect(await configFileContents()).toBeNull();
    });
  });

  it("reads and writes the file when no host is running", async () => {
    await signIn();
    await enrollPooledIdentity("host-test-1");

    await buildConfigEnvSetCommand({ key: "SLOT_KEY", value: "requested" })(
      makeCtx(),
    );
    const listed = await buildConfigEnvListCommand()(makeCtx());

    expect(await getEnvOverride("SLOT_KEY")).toBe("requested");
    expect(listed.data).toEqual([{ key: "SLOT_KEY", value: "requested" }]);
    expect(calls.some((call) => call.path.includes("/items"))).toBe(false);
  });
});

describe("config shell direct environment storage", () => {
  it.each(["remove", "revertArgs"] as const)(
    "%s reports a change to a shell selected only in the environment",
    async (operation) => {
      await signInAndEnroll();
      const path = "/environment/shell";
      shellRows = [
        {
          key: "shell",
          os: null,
          value: { path, args: ["--custom"] },
          revision: 9,
        },
      ];
      const result =
        operation === "remove"
          ? await buildConfigShellRemoveCommand({ path })(makeCtx())
          : await buildConfigShellRevertArgsCommand({ path })(makeCtx());

      expect(result.data).toMatchObject(
        operation === "remove" ? { removed: true } : { reverted: true },
      );
      expect(
        lastCall(operation === "remove" ? "DELETE" : "PUT", SHELL_ITEM_PATH)
          ?.body,
      ).toMatchObject({ revision: 9 });
    },
  );

  it("reports the local selection after removing the environment shell", async () => {
    await signInAndEnroll();
    await setShell("/file/shell", ["--file"]);
    shellRows = [
      {
        key: "shell",
        os: null,
        value: { path: "/environment/shell", args: [] },
        revision: 1,
      },
    ];
    const result = await buildConfigShellRemoveCommand({
      path: "/environment/shell",
    })(makeCtx());
    expect(result.data).toEqual({ removed: true, path: "/file/shell" });
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject({
      path: "/file/shell",
    });
  });

  it("removes only rows naming the requested shell and reports the fallback", async () => {
    await signInAndEnroll();
    const os = hostOsOfPlatform(process.platform);
    if (os === null) throw new Error("test platform has no environment OS");
    shellRows = [
      { key: "shell", os, value: { path: "/shell/a", args: [] }, revision: 1 },
      {
        key: "shell",
        os: "any",
        value: { path: "/shell/b", args: [] },
        revision: 2,
      },
    ];
    const result = await buildConfigShellRemoveCommand({ path: "/shell/a" })(
      makeCtx(),
    );
    expect(result.data).toEqual({ removed: true, path: "/shell/b" });
    expect(shellRows).toMatchObject([
      { os: "any", value: { path: "/shell/b" } },
    ]);
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject({
      path: "/shell/b",
    });
  });

  it("forgets the local selection while an environment shell remains in force", async () => {
    await signInAndEnroll();
    const path = "/file/shell";
    await setShell(path, ["--file"]);
    shellRows = [
      {
        key: "shell",
        os: null,
        value: { path: "/environment/shell", args: [] },
        revision: 1,
      },
    ];

    const result = await buildConfigShellRemoveCommand({ path })(makeCtx());

    expect(result.data).toMatchObject({
      removed: true,
      path: "/environment/shell",
    });
    const shell = (await readCliConfig()).shell;
    expect(shell.path).toBeNull();
    expect(shell.args).toBeNull();
    expect(shell.entries.some((entry) => entry.path === path)).toBe(false);
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject({
      path: "/environment/shell",
    });
  });

  it("adds a shell in the environment while keeping the file selection", async () => {
    await signInAndEnroll();
    await setShell("/file/shell", ["--file"]);
    const before = (await readCliConfig()).shell;
    await buildConfigShellAddCommand({ path: process.execPath })(makeCtx());
    expect(lastCall("PUT", SHELL_ITEM_PATH)?.body).toMatchObject({
      value: {
        path: process.execPath,
        args: [...defaultShellArgs(process.execPath)],
      },
      revision: null,
    });
    const after = (await readCliConfig()).shell;
    expect({ path: after.path, args: after.args }).toEqual({
      path: before.path,
      args: before.args,
    });
    expect(after.entries).toContainEqual({
      path: process.execPath,
      args: null,
    });
  });

  it.each(["remove", "revertArgs"] as const)(
    "%s updates the environment shell and only the file entries",
    async (operation) => {
      await signInAndEnroll();
      const path = "/environment/shell";
      await setShell(path, ["--custom"]);
      await setShell("/file/shell", ["--file"]);
      const before = (await readCliConfig()).shell;
      shellRows = [
        {
          key: "shell",
          os: null,
          value: { path, args: ["--custom"] },
          revision: 9,
        },
      ];
      if (operation === "remove")
        await buildConfigShellRemoveCommand({ path })(makeCtx());
      else await buildConfigShellRevertArgsCommand({ path })(makeCtx());
      expect(
        lastCall(operation === "remove" ? "DELETE" : "PUT", SHELL_ITEM_PATH)
          ?.body,
      ).toMatchObject({ revision: 9 });
      const after = (await readCliConfig()).shell;
      expect({ path: after.path, args: after.args }).toEqual({
        path: before.path,
        args: before.args,
      });
      if (operation === "remove")
        expect(after.entries.some((entry) => entry.path === path)).toBe(false);
      else expect(after.entries).toContainEqual({ path, args: null });
    },
  );

  it("sets an environment shell with family defaults and preserves the file selection", async () => {
    await signInAndEnroll();
    const filePath = join(h.home, "bin", "file-shell");
    const selectedPath = join(h.home, "bin", "zsh");
    await setShell(filePath, ["--file-arg"]);
    const before = (await readCliConfig()).shell;

    await buildConfigShellSetCommand({ path: selectedPath, args: null })(
      makeCtx(),
    );

    expect(lastCall("PUT", SHELL_ITEM_PATH)?.body).toEqual({
      key: "shell",
      os: null,
      value: { path: selectedPath, args: [...defaultShellArgs(selectedPath)] },
      revision: null,
      upload: null,
    });
    expect((await readCliConfig()).shell).toEqual(before);
  });

  it("writes an explicit environment shell selection that matches the file", async () => {
    await signInAndEnroll();
    const path = "/bin/zsh";
    await setShell(path, [...defaultShellArgs(path)]);

    await buildConfigShellSetCommand({ path, args: null })(makeCtx());

    expect(calls.filter((call) => call.method === "PUT")).toEqual([
      {
        method: "PUT",
        path: SHELL_ITEM_PATH,
        body: {
          key: "shell",
          os: null,
          value: { path, args: [...defaultShellArgs(path)] },
          revision: null,
          upload: null,
        },
        expectedHostId: "host-test-1",
      },
    ]);
    expect(lastCall("GET", SHELL_ROWS_PATH)).toBeDefined();
  });

  it("sets args on the environment shell while remembering its entry and preserving the file shell", async () => {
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

    expect(lastCall("PUT", SHELL_ITEM_PATH)?.body).toEqual({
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
      path: environmentPath,
      args: ["--requested-arg"],
    });
    expect(after.entries).toContainEqual({
      path: filePath,
      args: ["--file-arg"],
    });
  });

  it("resets the local shell when the environment has no selection", async () => {
    await signInAndEnroll();
    await setShell("/file/shell", ["--file"]);

    await configShellResetCommand(makeCtx());

    expect((await readCliConfig()).shell.path).toBeNull();
    expect((await readCliConfig()).shell.args).toBeNull();
  });

  it("reports the local fallback after resetting the environment shell", async () => {
    await signInAndEnroll();
    await setShell("/file/shell", ["--file"]);
    shellRows = [
      {
        key: "shell",
        os: null,
        value: { path: "/environment/shell", args: [] },
        revision: 1,
      },
    ];

    const result = await configShellResetCommand(makeCtx());

    expect(result.human).toContain("/file/shell");
    expect((await readCliConfig()).shell.path).toBe("/file/shell");
    expect(lastCall("DELETE", SHELL_ITEM_PATH)).toBeDefined();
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

    expect(lastCall("DELETE", SHELL_ITEM_PATH)?.body).toEqual({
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
    expect(lastCall("GET", SHELL_ROWS_PATH)).toBeDefined();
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
    hostPlacements = [personsComputer(null)];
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

  it("resets an OS-specific shell row when no any row exists", async () => {
    await signInAndEnroll();
    const ownOs = hostOsOfPlatform(process.platform);
    if (ownOs === null) throw new Error("test platform has no environment OS");
    shellRows = [
      {
        key: "shell",
        os: ownOs,
        value: { path: "/env/os-shell", args: ["--os"] },
        revision: 41,
      },
    ];

    await configShellResetCommand(makeCtx());

    expect(
      calls.filter((call) => call.method === "DELETE").map((call) => call.body),
    ).toEqual([{ key: "shell", os: ownOs, revision: 41, upload: null }]);
  });

  it.each([409, 503])(
    "reports a partial environment delete after HTTP %s and finishes on retry",
    async (status) => {
      await signInAndEnroll();
      const ownOs = hostOsOfPlatform(process.platform);
      if (ownOs === null)
        throw new Error("test platform has no environment OS");
      await setEnvOverride("KEEP_FILE", "unchanged");
      const before = await configFileContents();
      variableRows = [
        {
          key: "PARTIAL_DELETE",
          os: ownOs,
          value: { value: "os" },
          revision: 5,
        },
        {
          key: "PARTIAL_DELETE",
          os: "any",
          value: { value: "any" },
          revision: 6,
        },
      ];
      responseSequences.set(`DELETE ${VARIABLE_ITEM_PATH}`, [
        new Response(null, { status: 204 }),
        Response.json({}, { status }),
      ]);
      h.resolveEndpoint.mockResolvedValue({
        hostId: "host-test-1",
        websocketUrl: "ws://127.0.0.1:4321/rpc",
      });

      const error = await buildConfigEnvDeleteCommand({
        key: "PARTIAL_DELETE",
      })(makeCtx()).catch((value: unknown) => value);

      expect(error).toMatchObject({
        message: expect.stringContaining(
          `Deleted variable PARTIAL_DELETE for ${ownOs};`,
        ),
        exitCode: 1,
      });
      if (!(error instanceof CliError)) throw error;
      expect(error.message).toContain(
        status === 409
          ? "all operating systems was not deleted"
          : "all operating systems could not be confirmed deleted",
      );
      expect(error.message).toContain(
        status === 409 ? "Run the command again" : "Check the environment",
      );
      expect(hostMethodsAsked()).toEqual(["environment.readNow"]);
      expect(variableRows).toMatchObject([{ os: "any" }]);
      expect(
        calls
          .filter((call) => call.method === "DELETE")
          .map((call) => ({ path: call.path, body: call.body })),
      ).toEqual([
        {
          path: VARIABLE_ITEM_PATH,
          body: { key: "PARTIAL_DELETE", os: ownOs, revision: 5, upload: null },
        },
        {
          path: VARIABLE_ITEM_PATH,
          body: { key: "PARTIAL_DELETE", os: null, revision: 6, upload: null },
        },
      ]);
      expect(await configFileContents()).toBe(before);
      await buildConfigEnvDeleteCommand({ key: "PARTIAL_DELETE" })(makeCtx());
      expect(variableRows).toEqual([]);
    },
  );

  it("does not advise repeating a partial delete after the computer moves environments", async () => {
    await signInAndEnroll();
    const os = hostOsOfPlatform(process.platform);
    if (os === null) throw new Error("test platform has no environment OS");
    variableRows = [
      { key: "MOVED", os, value: { value: "os" }, revision: 1 },
      { key: "MOVED", os: "any", value: { value: "any" }, revision: 2 },
    ];
    responseSequences.set(`DELETE ${VARIABLE_ITEM_PATH}`, [
      new Response(null, { status: 204 }),
      Response.json({ code: "host_not_bound" }, { status: 409 }),
    ]);
    const realFetch = globalThis.fetch;
    let deletes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        if (init?.method === "DELETE" && ++deletes === 2)
          hostPlacements = [personsComputer("env-test-2")];
        return realFetch(input, init);
      }),
    );
    const error = await buildConfigEnvDeleteCommand({ key: "MOVED" })(
      makeCtx(),
    ).catch((value: unknown) => value);
    expect(error).toMatchObject({
      exitCode: 1,
      message: expect.stringContaining("Check the original environment"),
    });
    expect(variableRows).toMatchObject([{ os: "any" }]);
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(2);
  });

  it.each(["variable", "shell"] as const)(
    "does not direct a blind retry when the last %s delete commits without a reply",
    async (kind) => {
      await signInAndEnroll();
      const os = hostOsOfPlatform(process.platform);
      if (os === null) throw new Error("test platform has no environment OS");
      await setEnvOverride("LOST_REPLY", "local");
      await setShell("/file/shell", ["--file"]);
      if (kind === "variable")
        variableRows = [
          { key: "LOST_REPLY", os, value: { value: "os" }, revision: 1 },
          {
            key: "LOST_REPLY",
            os: "any",
            value: { value: "any" },
            revision: 2,
          },
        ];
      else
        shellRows = [
          {
            key: "shell",
            os,
            value: { path: "/env/shell", args: [] },
            revision: 1,
          },
          {
            key: "shell",
            os: "any",
            value: { path: "/env/shell", args: [] },
            revision: 2,
          },
        ];
      const realFetch = globalThis.fetch;
      let deletes = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async (input: RequestInfo | URL, init: RequestInit | undefined) => {
            const result = await realFetch(input, init);
            if (init?.method === "DELETE" && ++deletes === 2)
              throw new Error("response lost");
            return result;
          },
        ),
      );
      const error = await (
        kind === "variable"
          ? buildConfigEnvDeleteCommand({ key: "LOST_REPLY" })(makeCtx())
          : configShellResetCommand(makeCtx())
      ).catch((value: unknown) => value);
      expect(error).toMatchObject({
        exitCode: 1,
        message: expect.stringContaining("Check the environment"),
      });
      expect(kind === "variable" ? variableRows : shellRows).toEqual([]);
      expect(await getEnvOverride("LOST_REPLY")).toBe("local");
      expect((await readCliConfig()).shell.path).toBe("/file/shell");
    },
  );

  it.each(["reset", "remove"] as const)(
    "reports and completes a partial shell %s",
    async (operation) => {
      await signInAndEnroll();
      const ownOs = hostOsOfPlatform(process.platform);
      if (ownOs === null)
        throw new Error("test platform has no environment OS");
      const path = "/environment/shell";
      shellRows = [
        { key: "shell", os: ownOs, value: { path, args: [] }, revision: 1 },
        { key: "shell", os: "any", value: { path, args: [] }, revision: 2 },
      ];
      responseSequences.set(`DELETE ${SHELL_ITEM_PATH}`, [
        new Response(null, { status: 204 }),
        Response.json({}, { status: 409 }),
      ]);
      const run = () =>
        operation === "reset"
          ? configShellResetCommand(makeCtx())
          : buildConfigShellRemoveCommand({ path })(makeCtx());
      const error = await run().catch((value: unknown) => value);
      expect(error).toMatchObject({
        exitCode: 1,
        message: expect.stringContaining(`Deleted shell shell for ${ownOs};`),
      });
      if (!(error instanceof CliError)) throw error;
      expect(error.message).toContain("all operating systems was not deleted");
      expect(shellRows).toMatchObject([{ os: "any" }]);
      await run();
      expect(shellRows).toEqual([]);
    },
  );
});

describe("environment item writes for this computer's OS", () => {
  it("sets the OS row and deletes the OS row before the any row", async () => {
    await signInAndEnroll();
    const ownOs = hostOsOfPlatform(process.platform);
    if (ownOs === null) throw new Error("test platform has no environment OS");
    variableRows = [
      {
        key: "BOTH_ROWS",
        os: ownOs,
        value: { value: "os-value" },
        revision: 5,
      },
      {
        key: "BOTH_ROWS",
        os: "any",
        value: { value: "any-value" },
        revision: 6,
      },
    ];

    await buildConfigEnvSetCommand({ key: "BOTH_ROWS", value: "updated" })(
      makeCtx(),
    );

    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toEqual({
      key: "BOTH_ROWS",
      os: ownOs,
      value: { value: "updated" },
      revision: 5,
      upload: null,
    });

    await buildConfigEnvDeleteCommand({ key: "BOTH_ROWS" })(makeCtx());

    expect(
      calls.filter((call) => call.method === "DELETE").map((call) => call.body),
    ).toEqual([
      { key: "BOTH_ROWS", os: ownOs, revision: 7, upload: null },
      { key: "BOTH_ROWS", os: null, revision: 6, upload: null },
    ]);
  });
});

const SAVE_COMMANDS: ReadonlyArray<{
  readonly name: string;
  readonly command: CommandFn;
}> = [
  {
    name: "env set",
    command: buildConfigEnvSetCommand({ key: "SAVE_KEY", value: "new" }),
  },
  { name: "env unset", command: buildConfigEnvUnsetCommand({ key: "KEPT" }) },
  { name: "env delete", command: buildConfigEnvDeleteCommand({ key: "KEPT" }) },
  {
    name: "shell set",
    command: buildConfigShellSetCommand({ path: process.execPath, args: null }),
  },
  {
    name: "shell add",
    command: buildConfigShellAddCommand({ path: process.execPath }),
  },
  {
    name: "shell remove",
    command: buildConfigShellRemoveCommand({ path: "/file/shell" }),
  },
  { name: "shell reset", command: configShellResetCommand },
  {
    name: "shell revert-args",
    command: buildConfigShellRevertArgsCommand({ path: "/file/shell" }),
  },
];

const TEAM_COMPUTER_LINE =
  "This computer belongs to a team. Change this in Settings \u25B8 your team.";

/** A host credential as the host stores it; only its claims are read. */
async function writeHostCredential(
  filename: "device-credentials.json" | "team-credential.json",
  claims: Readonly<Record<string, unknown>>,
): Promise<void> {
  const segment = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${segment({ alg: "none" })}.${segment({
    aud: "host",
    hostId: "host-test-1",
    ...claims,
  })}.signature`;
  await writeEnrollmentRecord(
    join(hostHomeDir(config.environment), "identity", filename),
    JSON.stringify({ token, refreshToken: null }),
  );
}

const TEAM_CLAIMS = {
  principal: "team",
  teamId: "team-test-1",
  environmentId: "env-test-1",
};

async function makeManagedSandbox(): Promise<void> {
  await mkdir(hostHomeDir(config.environment), { recursive: true });
  await writeManagedCliAuthMode(hostHomeDir(config.environment));
}

function teamsComputer(name: string): Record<string, unknown> {
  return {
    hostId: "host-test-1",
    environmentId: "env-test-1",
    owner: { kind: "team", name },
  };
}

/** A shared file and an environment that every save command could change. */
async function seedSomethingToChange(): Promise<void> {
  await setEnvOverride("KEPT", "file-value");
  await setShell("/file/shell", ["--file"]);
  variableRows = [
    { key: "KEPT", os: "any", value: { value: "env-value" }, revision: 1 },
  ];
  shellRows = [
    {
      key: "shell",
      os: "any",
      value: { path: "/env/shell", args: ["--env"] },
      revision: 1,
    },
  ];
}

/** The command is refused with `message`, and no store was written. */
async function expectRefusedWithoutWriting(
  command: CommandFn,
  code: CliErrorCode,
  message: string,
): Promise<void> {
  const before = await configFileContents();

  const error = await command(makeCtx()).catch((value: unknown) => value);

  expect(error).toMatchObject({ code, message, exitCode: 1 });
  expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
  expect(h.callHostRpc).not.toHaveBeenCalled();
  expect(await configFileContents()).toBe(before);
}

describe("config saves on a team's computer or sandbox", () => {
  const setOne = buildConfigEnvSetCommand({ key: "SAVE_KEY", value: "new" });

  it.each(SAVE_COMMANDS)(
    "refuses $name on a team's computer, naming the team, and writes nothing",
    async ({ command }) => {
      await signInAndEnroll();
      await seedSomethingToChange();
      hostPlacements = [teamsComputer("Acme")];
      runHost("host-test-1", {});

      await expectRefusedWithoutWriting(
        command,
        CLI_ERROR_CODES.CONFIG_TEAM_HOST,
        "This computer belongs to Acme. Change this in Settings \u25B8 Acme.",
      );
    },
  );

  it.each(SAVE_COMMANDS)(
    "refuses $name on a team's sandbox and writes nothing",
    async ({ command }) => {
      await makeManagedSandbox();
      await writeHostCredential("device-credentials.json", TEAM_CLAIMS);
      await seedSomethingToChange();
      h.callHostRpc.mockResolvedValue({});

      await expectRefusedWithoutWriting(
        command,
        CLI_ERROR_CODES.CONFIG_TEAM_HOST,
        "This sandbox belongs to a team. Change this in Settings \u25B8 your team.",
      );
      expect(calls).toEqual([]);
    },
  );

  it.each([
    {
      name: "authn's answer",
      arrange: () => {
        hostPlacements = [{ ...teamsComputer("Acme"), kind: "sandbox" }];
      },
      message:
        "This sandbox belongs to Acme. Change this in Settings \u25B8 Acme.",
    },
    {
      name: "the host's credential while authn is out of reach",
      arrange: failFetch,
      message:
        "This sandbox belongs to a team. Change this in Settings \u25B8 your team.",
    },
  ])(
    "calls a team's sandbox with a sign-in a sandbox, from $name",
    async ({ arrange, message }) => {
      await signInAndEnroll();
      await writeHostCredential("device-credentials.json", TEAM_CLAIMS);
      await seedSomethingToChange();
      runHost("host-test-1", {});
      arrange();

      await expectRefusedWithoutWriting(
        setOne,
        CLI_ERROR_CODES.CONFIG_TEAM_HOST,
        message,
      );
    },
  );

  it("still answers the four reads on a team's computer", async () => {
    await signInAndEnroll();
    await seedSomethingToChange();
    hostPlacements = [teamsComputer("Acme")];

    expect(
      (await buildConfigEnvGetCommand({ key: "KEPT" })(makeCtx())).data,
    ).toEqual({ key: "KEPT", value: "env-value" });
    expect((await buildConfigEnvListCommand()(makeCtx())).data).toEqual([
      { key: "KEPT", value: "env-value" },
    ]);
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject({
      path: "/env/shell",
      args: ["--env"],
    });
    await expect(configShellListCommand(makeCtx())).resolves.toMatchObject({
      exitCode: 0,
    });
  });

  it("still answers the four reads on a team's sandbox", async () => {
    await makeManagedSandbox();
    await writeHostCredential("device-credentials.json", TEAM_CLAIMS);
    await seedSomethingToChange();
    h.callHostRpc.mockRejectedValue(
      hostFailure(CLI_ERROR_CODES.HOST_NOT_RUNNING),
    );

    expect(
      (await buildConfigEnvGetCommand({ key: "KEPT" })(makeCtx())).data,
    ).toEqual({ key: "KEPT", value: "file-value" });
    expect((await buildConfigEnvListCommand()(makeCtx())).data).toEqual([
      { key: "KEPT", value: "file-value" },
    ]);
    expect((await configShellGetCommand(makeCtx())).data).toMatchObject({
      path: "/file/shell",
      args: ["--file"],
    });
    await expect(configShellListCommand(makeCtx())).resolves.toMatchObject({
      exitCode: 0,
    });
  });

  it.each([
    {
      name: "an authn row without an owner",
      arrange: async () => {
        await signInAndEnroll();
        hostPlacements = [
          { hostId: "host-test-1", environmentId: "env-test-1" },
        ];
      },
    },
    {
      name: "the team file with nobody signed in",
      arrange: () => writeHostCredential("team-credential.json", TEAM_CLAIMS),
    },
    {
      name: "the team file with authn unreachable",
      arrange: async () => {
        await signInAndEnroll();
        await writeHostCredential("team-credential.json", TEAM_CLAIMS);
        failFetch();
      },
    },
    {
      name: "the team file when the person's list omits this computer",
      arrange: async () => {
        await signInAndEnroll();
        await writeHostCredential("team-credential.json", TEAM_CLAIMS);
        hostPlacements = [];
      },
    },
    {
      name: "an expired team file",
      arrange: () =>
        writeHostCredential("team-credential.json", {
          ...TEAM_CLAIMS,
          exp: 1,
        }),
    },
    {
      name: "a team file holding rubbish",
      arrange: () =>
        writeEnrollmentRecord(
          join(
            hostHomeDir(config.environment),
            "identity",
            "team-credential.json",
          ),
          "rubbish",
        ),
    },
    {
      name: "the team file beside a leftover personal device credential",
      arrange: async () => {
        await writeHostCredential("device-credentials.json", {
          id: "user-test-1",
        });
        await writeHostCredential("team-credential.json", TEAM_CLAIMS);
      },
    },
  ])("knows the team from $name", async ({ arrange }) => {
    await seedSomethingToChange();
    runHost("host-test-1", {});
    await arrange();

    await expectRefusedWithoutWriting(
      setOne,
      CLI_ERROR_CODES.CONFIG_TEAM_HOST,
      TEAM_COMPUTER_LINE,
    );
  });

  it("saves when authn says the computer is a person's, despite a leftover team file", async () => {
    await signInAndEnroll();
    await writeHostCredential("team-credential.json", TEAM_CLAIMS);

    await setOne(makeCtx());

    expect(lastCall("PUT", VARIABLE_ITEM_PATH)?.body).toMatchObject({
      key: "SAVE_KEY",
      value: { value: "new" },
    });
  });

  /**
   * The team file, its credential issued at `TEAM_ISSUED_AT`, beside the
   * host's mark that the team's time here has ended.
   */
  const TEAM_ISSUED_AT = 1_700_000_000;
  async function writeEndedTeamFile(mark: string): Promise<void> {
    await writeHostCredential("team-credential.json", {
      ...TEAM_CLAIMS,
      iat: TEAM_ISSUED_AT,
    });
    await writeEnrollmentRecord(
      join(
        hostHomeDir(config.environment),
        "identity",
        "team-credential.json.ended",
      ),
      mark,
    );
  }

  it.each([
    { label: "the credential's own second", mark: String(TEAM_ISSUED_AT) },
    { label: "nothing yet", mark: "" },
  ])(
    "asks for a sign-in when the team's ended mark holds $label",
    async ({ mark }) => {
      await writeEndedTeamFile(mark);
      await seedSomethingToChange();
      runHost("host-test-1", {});

      await expectRefusedWithoutWriting(
        setOne,
        CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
        signedOutCliError().message,
      );
    },
  );

  it("saves through the running host during an authn outage once the team's time has ended", async () => {
    await signInAndEnroll();
    await writeEndedTeamFile(String(TEAM_ISSUED_AT));
    failFetch();
    runHost("host-test-1", {
      "config.env.set": { key: "SAVE_KEY", value: "new" },
    });

    await setOne(makeCtx());

    expect(hostMethodsAsked()).toEqual(["config.env.set"]);
  });

  it("still knows the team from a credential issued after the ended mark", async () => {
    await writeEndedTeamFile(String(TEAM_ISSUED_AT - 1));
    await seedSomethingToChange();
    runHost("host-test-1", {});

    await expectRefusedWithoutWriting(
      setOne,
      CLI_ERROR_CODES.CONFIG_TEAM_HOST,
      TEAM_COMPUTER_LINE,
    );
  });

  it("refuses a save whose computer was given to a team before the write", async () => {
    await signInAndEnroll();
    await seedSomethingToChange();
    responseSequences.set(`GET ${HOSTS_PATH}`, [
      Response.json({ hosts: [personsComputer("env-test-1")] }),
      Response.json({ hosts: [teamsComputer("Acme")] }),
    ]);
    responseOverrides.set(
      `PUT ${VARIABLE_ITEM_PATH}`,
      Response.json({ code: "host_not_bound" }, { status: 409 }),
    );
    const before = await configFileContents();

    const error = await setOne(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({
      code: CLI_ERROR_CODES.CONFIG_TEAM_HOST,
      message:
        "This computer belongs to Acme. Change this in Settings \u25B8 Acme.",
    });
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${HOSTS_PATH}`,
      `GET ${VARIABLE_ROWS_PATH}`,
      `PUT ${VARIABLE_ITEM_PATH}`,
      `GET ${HOSTS_PATH}`,
    ]);
    expect(h.callHostRpcAtResolvedEndpoint).not.toHaveBeenCalled();
    expect(await configFileContents()).toBe(before);
  });

  it.each([
    {
      label: "line breaks and control characters",
      name: "Ac\nme\u001b\u2028Co",
      message:
        "This computer belongs to Ac me  Co. Change this in Settings \u25B8 Ac me  Co.",
    },
    { label: "nothing", name: "", message: TEAM_COMPUTER_LINE },
  ])("prints a team name holding $label on one line", async (row) => {
    await signInAndEnroll();
    hostPlacements = [teamsComputer(row.name)];

    await expectRefusedWithoutWriting(
      setOne,
      CLI_ERROR_CODES.CONFIG_TEAM_HOST,
      row.message,
    );
  });
});

describe("config saves with nobody signed in", () => {
  const SIGN_IN_LINE = signedOutCliError().message;

  it.each(SAVE_COMMANDS)(
    "asks for a sign-in for $name on an enrolled computer and writes nothing",
    async ({ command }) => {
      await writeEnrollmentRecord(
        hostEnrollmentRecordPath(config.environment),
        JSON.stringify({ hostId: "host-test-1" }),
      );
      await seedSomethingToChange();
      runHost("host-test-1", {});

      await expectRefusedWithoutWriting(
        command,
        CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
        SIGN_IN_LINE,
      );
      expect(calls).toEqual([]);
    },
  );

  it("asks for a sign-in on a computer that was never enrolled", async () => {
    await seedSomethingToChange();
    runHost("host-test-1", {});

    await expectRefusedWithoutWriting(
      buildConfigEnvSetCommand({ key: "SAVE_KEY", value: "new" }),
      CLI_ERROR_CODES.AUTH_NO_CREDENTIALS,
      SIGN_IN_LINE,
    );
    expect(calls).toEqual([]);
  });
});

describe("config saves on a managed or unreadable sign-in", () => {
  const setOne = buildConfigEnvSetCommand({ key: "SAVE_KEY", value: "new" });

  it("saves on a person's sandbox through its running host", async () => {
    await makeManagedSandbox();
    await writeHostCredential("device-credentials.json", {
      id: "user-test-1",
    });
    h.resolveEndpoint.mockResolvedValue({
      hostId: "host-test-1",
      websocketUrl: "ws://127.0.0.1:4321/rpc",
    });
    h.callHostRpc.mockResolvedValue({ key: "SAVE_KEY", value: "new" });

    await setOne(makeCtx());

    expect(h.callHostRpc.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "config.env.set",
    ]);
    expect(calls).toEqual([]);
    expect(await configFileContents()).toBeNull();
  });

  it("refuses an unreadable sign-in mode as before, also with a team file", async () => {
    await mkdir(join(hostHomeDir(config.environment), "cli-auth-mode"), {
      recursive: true,
    });
    await writeHostCredential("team-credential.json", TEAM_CLAIMS);

    const error = await setOne(makeCtx()).catch((value: unknown) => value);

    expect(error).toMatchObject({ exitCode: 1 });
    expect(error).not.toMatchObject({
      code: CLI_ERROR_CODES.CONFIG_TEAM_HOST,
    });
    expect(calls).toEqual([]);
    expect(await configFileContents()).toBeNull();
  });
});
