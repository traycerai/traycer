import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ownExecutablesToSave } from "@/lib/environment/move-own-executables";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  EnvironmentMoveAcceptance,
  EnvironmentMoveResult,
} from "@traycer-clients/shared/environment/environment-move-flow";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  EnvironmentMoveExecutable,
  EnvironmentMoveStageResponse,
} from "@traycer/protocol/host/environment/move-contracts";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useEnvironmentMoveStartMutation,
  type MoveStartRequest,
} from "@/hooks/environment/use-environment-move-start-mutation";
import { useRemoteAccessTurnOnMutation } from "@/hooks/environment/use-remote-access-turn-on-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { environmentMutationKeys } from "@/lib/query-keys";
import { useHostAccessPromptsStore } from "@/stores/hosts/host-access-prompts-store";

interface PressTestAuth {
  getIdentityGeneration(): number;
  isIdentityCurrent(generation: number): boolean;
  environmentCloud(): EnvironmentCloud;
}

interface PressTestDirectory {
  findById(hostId: string): HostDirectoryEntry | null;
  onChange(): { dispose(): void };
}

interface PressTestBinding {
  readonly auth: PressTestAuth;
  readonly directory: PressTestDirectory;
  readonly hostId: string | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}

const binding = vi.hoisted((): { current: PressTestBinding | null } => ({
  current: null,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => binding.current,
}));

const HOST_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_HOST_ID = "44444444-4444-4444-8444-444444444444";
const ENVIRONMENT_ID = "environment-press-test";
const ATTEMPT_ID = "22222222-2222-4222-8222-222222222222";
const ACCEPTANCE_ID = "33333333-3333-4333-8333-333333333333";
const HASH = "a".repeat(64);

let generation: { value: number } = { value: 1 };
let stageRequests: unknown[] = [];
let startRequests: unknown[] = [];
let environmentRequests: string[] = [];

afterEach(() => {
  cleanup();
  toast.dismiss();
  binding.current = null;
  generation = { value: 1 };
  stageRequests = [];
  startRequests = [];
  environmentRequests = [];
  useAuthStore.setState({ status: "signed-out" });
  useHostAccessPromptsStore.setState({
    remoteAccessAnswered: {},
    movedNoticeDismissed: {},
  });
});

function authForCurrentGeneration(): PressTestAuth {
  return {
    getIdentityGeneration: () => generation.value,
    isIdentityCurrent: (pressedAt) => pressedAt === generation.value,
    environmentCloud: () => {
      const pressedAt = generation.value;
      return {
        authnBaseUrl: "https://authn.example.test/",
        bearer: { kind: "cloud", getBearerToken: () => "synthetic-token" },
        transport: (request) => {
          environmentRequests.push(new URL(request.url).pathname);
          return Promise.resolve({
            status: 200,
            text: JSON.stringify(
              new URL(request.url).pathname.endsWith("move-acceptances")
                ? { acceptanceId: ACCEPTANCE_ID }
                : { remoteAccess: { enabled: true, epoch: 1 } },
            ),
          });
        },
        onOriginSignIn: () => pressedAt === generation.value,
      };
    },
  };
}

function wrapper(
  queryClient: QueryClient,
): (props: { readonly children: ReactNode }) => ReactNode {
  return (props) => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function bindPressHosts(hostIds: readonly string[]): void {
  const entries = new Map<string, HostDirectoryEntry>();
  for (const hostId of hostIds) {
    entries.set(hostId, hostEntryFixture(hostId));
  }
  binding.current = {
    auth: authForCurrentGeneration(),
    hostId: null,
    hostClient: null,
    directory: {
      findById: (hostId) => entries.get(hostId) ?? null,
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

function heldMutationStart(
  queryClient: QueryClient,
  mutationKey: ReadonlyArray<unknown>,
): { readonly started: Promise<void>; release(): void } {
  let announceStarted: () => void = () => undefined;
  let releaseGate: () => void = () => undefined;
  let holdNext = true;
  const started = new Promise<void>((resolve) => {
    announceStarted = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  queryClient.setMutationDefaults(mutationKey, {
    onMutate: async () => {
      if (!holdNext) return;
      holdNext = false;
      announceStarted();
      await gate;
    },
  });
  return { started, release: () => releaseGate() };
}

const ACCEPTANCE: EnvironmentMoveAcceptance = {
  hostId: HOST_ID,
  target: { kind: "personal", environmentId: ENVIRONMENT_ID },
  planHash: HASH,
  keyChoices: [],
  personal: null,
  savesExecutables: true,
};

function stagedResponse(
  hostId: string,
  request: {
    readonly target: EnvironmentMoveAcceptance["target"];
    readonly keyChoices: EnvironmentMoveAcceptance["keyChoices"];
  },
  executables: readonly EnvironmentMoveExecutable[] = [],
): EnvironmentMoveStageResponse {
  return {
    evidence: {
      attemptId: ATTEMPT_ID,
      planHash: HASH,
      planRevision: 1,
      hostVersion: "1.0.0",
      itemCount: 0,
      keyChoices: [...request.keyChoices],
      sourceHostId: hostId,
      sharingGeneration: 1,
      targetKind: "personal",
      environmentId: request.target.environmentId,
      disclosureVersion: 1,
    },
    authorization: { manifestHash: HASH },
    executables: [...executables],
  };
}

interface MoveClientLog {
  readonly client: HostClient<HostRpcRegistry>;
  readonly stageRequests: unknown[];
  readonly startRequests: unknown[];
}

function moveClientLog(hostId: string): MoveClientLog {
  const stageRequests: unknown[] = [];
  const startRequests: unknown[] = [];
  const fixture = buildEnvironmentClient({
    hostId,
    handlers: {
      "environment.move.stage": (request) => {
        stageRequests.push(request);
        return stagedResponse(hostId, request);
      },
      "environment.move.start": (request) => {
        startRequests.push(request);
        return {
          state: "running",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
        };
      },
    },
  });
  return { client: fixture.client, stageRequests, startRequests };
}

interface RefreshClientLog {
  readonly client: HostClient<HostRpcRegistry>;
  readonly refreshRequests: unknown[];
}

function refreshClientLog(hostId: string): RefreshClientLog {
  const refreshRequests: unknown[] = [];
  const fixture = buildEnvironmentClient({
    hostId,
    handlers: {
      "host.status.refresh": (request) => {
        refreshRequests.push(request);
        return {};
      },
    },
  });
  return { client: fixture.client, refreshRequests };
}

function acceptanceFor(hostId: string): EnvironmentMoveAcceptance {
  return { ...ACCEPTANCE, hostId };
}

const NO_CONTENT: EnvironmentTransportAnswer = { status: 204, text: null };

/** A 409 on a setup script whose live row in Personal is `text`, or none. */
function setupConflict(
  current: { readonly text: string; readonly revision: number } | null,
): EnvironmentTransportAnswer {
  return {
    status: 409,
    text: JSON.stringify({
      code: "revision_conflict",
      current:
        current === null
          ? null
          : {
              kind: "setup_script",
              key: "setup",
              os: "macos",
              value: { text: current.text },
              revision: current.revision,
              updatedAt: 1,
              writtenBy: { source: "test", hostId: null, hostName: null },
            },
    }),
  };
}

function startFailedToastShown(): boolean {
  return toast
    .getToasts()
    .some(
      (item) => "title" in item && item.title === "Couldn't start the move.",
    );
}

interface MoveSavesFixture {
  /** Answers the n-th save (1-based). */
  readonly answerPut: (count: number) => Promise<EnvironmentTransportAnswer>;
  readonly setupScripts: readonly {
    readonly os: "macos" | "linux";
    readonly text: string;
    readonly revision: number;
  }[];
  /** What the stage answers as the moving executables. */
  readonly executables: readonly EnvironmentMoveExecutable[];
  /** MCP server names Personal already holds. */
  readonly personalMcpServers: readonly string[];
  readonly stageUnreachable: boolean;
  readonly endSignInAtHandover: boolean;
}

interface MoveSavesRun {
  /** `stage`, `put:<kind>`, `handover`, `acceptance` and `start`, in order. */
  readonly events: readonly string[];
  readonly puts: readonly unknown[];
  readonly readsInvalidated: () => readonly (boolean | undefined)[];
  readonly press: (request: MoveStartRequest) => Promise<unknown>;
  /** What the computer's `environment.move.stage` was asked. */
  readonly stageRequests: () => readonly unknown[];
}

/** A Move into Personal on `HOST_ID` whose saves and stage answer as `fixture` says. */
function moveWithSaves(fixture: MoveSavesFixture): MoveSavesRun {
  useAuthStore.setState({ status: "signed-in" });
  bindPressHosts([HOST_ID]);
  const current = binding.current;
  if (current === null) throw new Error("missing host binding");
  const events: string[] = [];
  const puts: unknown[] = [];
  const stagedAsked: unknown[] = [];
  const originalAuth = current.auth;
  const auth: PressTestAuth = {
    ...originalAuth,
    environmentCloud: () => {
      const cloud = originalAuth.environmentCloud();
      return {
        ...cloud,
        transport: (request) => {
          const path = new URL(request.url).pathname;
          if (request.method === "GET" && path.endsWith("/items")) {
            return Promise.resolve({
              status: 200,
              text: JSON.stringify({
                items: fixture.personalMcpServers.map((name) => ({
                  kind: "mcp_server",
                  key: name,
                  os: null,
                  value: { mcpServerId: `server-${name}`, toolToggles: {} },
                  revision: 1,
                  updatedAt: 1,
                  writtenBy: { source: "test", hostId: null, hostName: null },
                })),
              }),
            });
          }
          if (request.method === "POST" && path.endsWith("/mcp-servers")) {
            const body = request.body as { readonly name: string };
            events.push("post:mcp_server");
            puts.push(request.body);
            return Promise.resolve({
              status: 201,
              text: JSON.stringify({
                server: {
                  id: "server-new",
                  name: body.name,
                  transport: "stdio",
                  url: null,
                  command: "npx",
                  args: [],
                  env: [],
                  toolToggles: {},
                  credentials: {
                    pat: { present: false, secretId: null },
                    customHeaders: { present: false, secretId: null },
                    oauth: { present: false },
                  },
                },
              }),
            });
          }
          if (request.method === "PUT") {
            puts.push(request.body);
            events.push(`put:${path.split("/").at(-1)}`);
            return fixture.answerPut(puts.length);
          }
          if (path.endsWith("move-acceptances")) {
            events.push("acceptance");
            return Promise.resolve({
              status: 200,
              text: JSON.stringify({ acceptanceId: ACCEPTANCE_ID }),
            });
          }
          return Promise.resolve({ status: 500, text: "{}" });
        },
      };
    },
  };
  const client = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.setup.get": () => ({ scripts: [...fixture.setupScripts] }),
      "environment.readNow": () => {
        events.push("handover");
        if (fixture.endSignInAtHandover) generation.value += 1;
        return { applied: true };
      },
      "environment.move.stage": (request) => {
        events.push("stage");
        stagedAsked.push(request);
        if (fixture.stageUnreachable)
          throw new HostRpcError({
            code: "E_CLOUD_UNREACHABLE",
            message: "unreachable",
            requestId: "test",
            method: "environment.move.stage",
            fatalDetails: null,
          });
        return stagedResponse(HOST_ID, request, fixture.executables);
      },
      "environment.move.start": () => {
        events.push("start");
        return {
          state: "running",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
        };
      },
    },
  }).client;
  binding.current = { ...current, auth, hostId: HOST_ID, hostClient: client };
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  const readKeys = [
    ["host", HOST_ID, "environment.status", {}],
    ["host", HOST_ID, "environment.move.plan", {}],
    ["host", HOST_ID, "environment.list", {}],
  ];
  for (const key of readKeys) queryClient.setQueryData(key, {});
  const { result } = renderHook(
    () =>
      useEnvironmentMoveStartMutation(client, () => "Couldn't start the move."),
    { wrapper: wrapper(queryClient) },
  );
  return {
    events,
    puts,
    readsInvalidated: () =>
      readKeys.map((key) => queryClient.getQueryState(key)?.isInvalidated),
    press: (request) => result.current.mutateAsync(request),
    stageRequests: () => stagedAsked,
  };
}

const SCRIPTS: Pick<
  MoveSavesFixture,
  "setupScripts" | "executables" | "personalMcpServers"
> = {
  setupScripts: [
    { os: "macos", text: "echo own setup", revision: 1 },
    { os: "linux", text: "echo linux setup", revision: 2 },
  ],
  executables: [],
  personalMcpServers: [],
};

const MOVE_WITH_SAVES: MoveStartRequest = {
  ...ACCEPTANCE,
  ownExecutables: ownExecutablesToSave([
    {
      kind: "setup_script",
      key: "setup",
      os: "macos",
      label: "Setup",
      detail: "macOS",
    },
    {
      kind: "setup_script",
      key: "setup",
      os: "linux",
      label: "Setup",
      detail: "Linux",
    },
    {
      kind: "agent_memory",
      key: "memory",
      os: null,
      label: "Memory",
      detail: null,
    },
  ]),
};

describe("saving own executables before a Move", () => {
  it("saves setup scripts, never memory or anything else the sheet lists", () => {
    expect(MOVE_WITH_SAVES.ownExecutables).toEqual([
      { kind: "setup_script", key: "setup", os: "macos" },
      { kind: "setup_script", key: "setup", os: "linux" },
    ]);
  });

  it.each([
    {
      answers: "saved",
      answerPut: () => Promise.resolve(NO_CONTENT),
    },
    {
      answers: "a conflict with Personal's own text",
      answerPut: (count: number) =>
        Promise.resolve(
          count === 1
            ? setupConflict({ text: "personal text", revision: 3 })
            : NO_CONTENT,
        ),
    },
  ])(
    "starts the Move when the first save answers $answers, and refreshes placement and plan reads",
    async ({ answerPut }) => {
      const run = moveWithSaves({
        ...SCRIPTS,
        answerPut,
        stageUnreachable: false,
        endSignInAtHandover: false,
      });
      await act(async () => {
        await expect(run.press(MOVE_WITH_SAVES)).resolves.toMatchObject({
          kind: "started",
        });
      });
      expect(run.readsInvalidated()).toEqual([true, true, true]);
      expect(run.events).toEqual([
        "stage",
        "put:setup_script",
        "put:setup_script",
        "handover",
        "acceptance",
        "start",
      ]);
      expect(run.puts).toEqual([
        {
          key: "setup",
          os: "macos",
          value: { text: "echo own setup" },
          revision: null,
          upload: null,
        },
        {
          key: "setup",
          os: "linux",
          value: { text: "echo linux setup" },
          revision: null,
          upload: null,
        },
      ]);
    },
  );

  it.each([
    {
      answers: "no answer",
      answerPut: () => Promise.reject(new Error("synthetic failure")),
    },
    {
      answers: "forbidden",
      answerPut: () => Promise.resolve({ status: 403, text: "{}" }),
    },
  ])(
    "posts no acceptance when the first save answers $answers, and refreshes placement and plan reads",
    async ({ answerPut }) => {
      const run = moveWithSaves({
        ...SCRIPTS,
        answerPut,
        stageUnreachable: false,
        endSignInAtHandover: false,
      });
      await act(async () => {
        await expect(run.press(MOVE_WITH_SAVES)).rejects.toBeDefined();
      });
      expect(run.readsInvalidated()).toEqual([true, true, true]);
      expect(run.events).toEqual(["stage", "put:setup_script"]);
      expect(startFailedToastShown()).toBe(true);
    },
  );
});

const ONE_SCRIPT: MoveStartRequest = {
  ...ACCEPTANCE,
  ownExecutables: [{ kind: "setup_script", key: "setup", os: "macos" }],
};

const BOUNDARY: MoveSavesFixture = {
  answerPut: () => Promise.resolve(NO_CONTENT),
  setupScripts: [{ os: "macos", text: "own setup", revision: 1 }],
  executables: [],
  personalMcpServers: [],
  stageUnreachable: false,
  endSignInAtHandover: false,
};

describe("Move save failure boundaries", () => {
  it("saves nothing and posts nothing when the stage cannot reach Traycer", async () => {
    const run = moveWithSaves({ ...BOUNDARY, stageUnreachable: true });
    await act(async () => {
      await expect(run.press(ONE_SCRIPT)).rejects.toBeDefined();
    });
    expect(run.events).toEqual(["stage"]);
  });

  it("posts nothing and says nothing when the sign-in ends during the saves", async () => {
    const run = moveWithSaves({ ...BOUNDARY, endSignInAtHandover: true });
    await act(async () => {
      await expect(run.press(ONE_SCRIPT)).resolves.toEqual({
        kind: "sign_in_changed",
      });
    });
    expect(run.events).toEqual([
      "stage",
      "put:setup_script",
      "handover",
    ]);
    expect(toast.getToasts()).toEqual([]);
  });

  it("saves nothing when a moving script is no longer on the computer", async () => {
    const run = moveWithSaves({ ...BOUNDARY, setupScripts: [] });
    await act(async () => {
      await expect(run.press(ONE_SCRIPT)).rejects.toBeDefined();
    });
    expect(run.events).toEqual(["stage"]);
    expect(run.puts).toEqual([]);
    expect(startFailedToastShown()).toBe(true);
  });

  it("posts no acceptance and shows the start failure for a conflict with no current row", async () => {
    const run = moveWithSaves({
      ...BOUNDARY,
      answerPut: () => Promise.resolve(setupConflict(null)),
    });
    await act(async () => {
      await expect(run.press(ONE_SCRIPT)).rejects.toBeDefined();
    });
    expect(run.events).toEqual(["stage", "put:setup_script"]);
    expect(startFailedToastShown()).toBe(true);
  });

  it("posts no acceptance when a save fails, and a second press goes through", async () => {
    const run = moveWithSaves({
      ...BOUNDARY,
      answerPut: (count) => {
        if (count === 1) return Promise.reject(new Error("synthetic failure"));
        if (count === 2)
          return Promise.resolve(
            setupConflict({ text: "own setup", revision: 1 }),
          );
        return Promise.resolve(NO_CONTENT);
      },
    });
    await act(async () => {
      await expect(run.press(ONE_SCRIPT)).rejects.toBeDefined();
    });
    expect(run.events).not.toContain("acceptance");
    expect(startFailedToastShown()).toBe(true);
    await act(async () => {
      await expect(run.press(ONE_SCRIPT)).resolves.toMatchObject(
        { kind: "started" },
      );
    });
    expect(run.events).toEqual([
      "stage",
      "put:setup_script",
      "stage",
      "put:setup_script",
      "handover",
      "acceptance",
      "start",
    ]);
  });
});

const NO_SCRIPTS: MoveStartRequest = { ...ACCEPTANCE, ownExecutables: [] };

const MOVING: readonly EnvironmentMoveExecutable[] = [
  {
    kind: "mcp_server",
    name: "docs",
    server: { transport: "stdio", command: "npx", args: ["-y", "docs-server"] },
  },
  { kind: "shell", key: "shell", value: { path: "/bin/zsh", args: ["-l"] } },
  { kind: "variable", key: "PATH", value: { value: "/opt/bin" } },
  {
    kind: "env_override",
    key: "claude-code:NODE_OPTIONS",
    value: { value: "--max-old-space-size=4096" },
  },
];

describe("saving the executables the stage answers before a Move", () => {
  it("asks the stage to move them, saves each server through the servers route and each shell, variable and override as an item, then posts the acceptance", async () => {
    const run = moveWithSaves({
      ...BOUNDARY,
      setupScripts: [],
      executables: MOVING,
    });

    await act(async () => {
      await expect(run.press(NO_SCRIPTS)).resolves.toMatchObject({
        kind: "started",
      });
    });

    expect(run.stageRequests()).toEqual([
      expect.objectContaining({ savesExecutables: true }),
    ]);
    expect(run.events).toEqual([
      "stage",
      "post:mcp_server",
      "put:mcp_server",
      "put:shell",
      "put:variable",
      "put:env_override",
      "handover",
      "acceptance",
      "start",
    ]);
    expect(run.puts.slice(1)).toEqual([
      {
        key: "docs",
        os: null,
        value: { mcpServerId: "server-new", toolToggles: {} },
        revision: null,
        upload: null,
      },
      {
        key: "shell",
        os: "any",
        value: { path: "/bin/zsh", args: ["-l"] },
        revision: null,
        upload: null,
      },
      {
        key: "PATH",
        os: "any",
        value: { value: "/opt/bin" },
        revision: null,
        upload: null,
      },
      {
        key: "claude-code:NODE_OPTIONS",
        os: "any",
        value: { value: "--max-old-space-size=4096" },
        revision: null,
        upload: null,
      },
    ]);
  });

  it("lets Personal's server of the same name stand: a name_taken refusal is no failure and nothing is posted for it", async () => {
    const run = moveWithSaves({
      ...BOUNDARY,
      setupScripts: [],
      executables: [MOVING[0], MOVING[2]],
      personalMcpServers: ["docs"],
    });

    await act(async () => {
      await expect(run.press(NO_SCRIPTS)).resolves.toMatchObject({
        kind: "started",
      });
    });

    expect(run.events).toEqual([
      "stage",
      "put:variable",
      "handover",
      "acceptance",
      "start",
    ]);
  });

  it("lets a current row in Personal stand for a shell or variable, and throws, posting no acceptance, when a save is refused", async () => {
    const standing = moveWithSaves({
      ...BOUNDARY,
      setupScripts: [],
      executables: [MOVING[2]],
      answerPut: () =>
        Promise.resolve({
          status: 409,
          text: JSON.stringify({
            code: "revision_conflict",
            current: {
              kind: "variable",
              key: "PATH",
              os: "any",
              value: { value: "/usr/bin" },
              revision: 3,
              updatedAt: 1,
              writtenBy: { source: "test", hostId: null, hostName: null },
            },
          }),
        }),
    });
    await act(async () => {
      await expect(standing.press(NO_SCRIPTS)).resolves.toMatchObject({
        kind: "started",
      });
    });

    const refused = moveWithSaves({
      ...BOUNDARY,
      setupScripts: [],
      executables: [MOVING[1]],
      answerPut: () => Promise.resolve({ status: 403, text: "{}" }),
    });
    await act(async () => {
      await expect(refused.press(NO_SCRIPTS)).rejects.toBeDefined();
    });
    expect(refused.events).toEqual(["stage", "put:shell"]);
    expect(refused.events).not.toContain("acceptance");
  });
});

describe("the press-captured environment mutations", () => {
  it("does not stage a move after its pressed sign-in ends", async () => {
    useAuthStore.setState({ status: "signed-in" });
    bindPressHosts([HOST_ID]);
    const fixture = buildEnvironmentClient({
      hostId: HOST_ID,
      handlers: {
        "environment.move.stage": (request) => {
          stageRequests.push(request);
          return stagedResponse(HOST_ID, request);
        },
        "environment.move.start": (request) => {
          startRequests.push(request);
          return {
            state: "running",
            attemptId: ATTEMPT_ID,
            acceptanceId: ACCEPTANCE_ID,
          };
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    const { result } = renderHook(
      () => useEnvironmentMoveStartMutation(fixture.client, null),
      { wrapper: wrapper(queryClient) },
    );

    await act(async () => {
      await expect(
        result.current.mutateAsync({ ...ACCEPTANCE, ownExecutables: [] }),
      ).resolves.toMatchObject({
        kind: "started",
      });
    });
    expect(stageRequests).toHaveLength(1);
    expect(startRequests).toHaveLength(1);
    expect(environmentRequests).toHaveLength(1);

    await act(async () => {
      const pending = result.current.mutateAsync({
        ...ACCEPTANCE,
        ownExecutables: [],
      });
      generation.value += 1;
      await expect(pending).resolves.toEqual({ kind: "sign_in_changed" });
    });
    expect(stageRequests).toHaveLength(1);
    expect(startRequests).toHaveLength(1);
    expect(environmentRequests).toHaveLength(1);
  });

  it("does not send Remote access after its pressed sign-in ends", async () => {
    useAuthStore.setState({ status: "signed-in" });
    bindPressHosts([HOST_ID]);
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    const { result } = renderHook(
      () => useRemoteAccessTurnOnMutation(null, HOST_ID),
      { wrapper: wrapper(queryClient) },
    );

    await act(async () => {
      await expect(result.current.mutateAsync()).resolves.toBeUndefined();
    });
    expect(environmentRequests).toEqual([
      `/api/v3/hosts/${HOST_ID}/remote-access`,
    ]);

    await act(async () => {
      const pending = result.current.mutateAsync();
      generation.value += 1;
      await expect(pending).resolves.toBeUndefined();
    });
    expect(environmentRequests).toEqual([
      `/api/v3/hosts/${HOST_ID}/remote-access`,
    ]);
  });

  it("keeps Move on its pressed client across a held onMutate and host rerender", async () => {
    useAuthStore.setState({ status: "signed-in" });
    bindPressHosts([HOST_ID, OTHER_HOST_ID]);
    const pressedHost = moveClientLog(HOST_ID);
    const currentHost = moveClientLog(OTHER_HOST_ID);
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    const held = heldMutationStart(
      queryClient,
      environmentMutationKeys.moveStart(),
    );
    const { result, rerender } = renderHook(
      ({ client }) => useEnvironmentMoveStartMutation(client, null),
      {
        initialProps: { client: pressedHost.client },
        wrapper: wrapper(queryClient),
      },
    );

    let pressedRun: Promise<EnvironmentMoveResult> | null = null;
    await act(async () => {
      pressedRun = result.current.mutateAsync({
        ...ACCEPTANCE,
        ownExecutables: [],
      });
      await held.started;
    });
    rerender({ client: currentHost.client });
    await act(async () => {
      held.release();
      if (pressedRun === null) throw new Error("Move press did not start");
      await expect(pressedRun).resolves.toMatchObject({ kind: "started" });
    });

    expect(pressedHost.stageRequests).toHaveLength(1);
    expect(pressedHost.startRequests).toHaveLength(1);
    expect(currentHost.stageRequests).toEqual([]);
    expect(currentHost.startRequests).toEqual([]);

    await act(async () => {
      await expect(
        result.current.mutateAsync({
          ...acceptanceFor(OTHER_HOST_ID),
          ownExecutables: [],
        }),
      ).resolves.toMatchObject({ kind: "started" });
    });
    expect(currentHost.stageRequests).toHaveLength(1);
    expect(currentHost.startRequests).toHaveLength(1);
  });

  it("keeps Remote access and its refresh on the pressed host across a rerender", async () => {
    useAuthStore.setState({ status: "signed-in" });
    bindPressHosts([HOST_ID, OTHER_HOST_ID]);
    const pressedHost = refreshClientLog(HOST_ID);
    const currentHost = refreshClientLog(OTHER_HOST_ID);
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    const held = heldMutationStart(
      queryClient,
      environmentMutationKeys.remoteAccessTurnOn(),
    );
    const { result, rerender } = renderHook(
      ({ client, hostId }) => useRemoteAccessTurnOnMutation(client, hostId),
      {
        initialProps: { client: pressedHost.client, hostId: HOST_ID },
        wrapper: wrapper(queryClient),
      },
    );

    let pressedRun: Promise<void> | null = null;
    await act(async () => {
      pressedRun = result.current.mutateAsync();
      await held.started;
    });
    rerender({ client: currentHost.client, hostId: OTHER_HOST_ID });
    await act(async () => {
      held.release();
      if (pressedRun === null)
        throw new Error("Remote access press did not start");
      await expect(pressedRun).resolves.toBeUndefined();
    });

    expect(environmentRequests).toEqual([
      `/api/v3/hosts/${HOST_ID}/remote-access`,
    ]);
    expect(pressedHost.refreshRequests).toEqual([{}]);
    expect(currentHost.refreshRequests).toEqual([]);
    expect(useHostAccessPromptsStore.getState().remoteAccessAnswered).toEqual({
      [HOST_ID]: true,
    });

    await act(async () => {
      await expect(result.current.mutateAsync()).resolves.toBeUndefined();
    });
    expect(environmentRequests).toEqual([
      `/api/v3/hosts/${HOST_ID}/remote-access`,
      `/api/v3/hosts/${OTHER_HOST_ID}/remote-access`,
    ]);
    expect(currentHost.refreshRequests).toEqual([{}]);
    expect(useHostAccessPromptsStore.getState().remoteAccessAnswered).toEqual({
      [HOST_ID]: true,
      [OTHER_HOST_ID]: true,
    });
  });
});
