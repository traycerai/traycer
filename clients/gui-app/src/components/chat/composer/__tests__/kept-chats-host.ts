import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { queryClient } from "@/lib/query-client";
import {
  harnessRow,
  providerRow,
  opencodeProviderRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { claudeState, model, profile } from "./profile-rate-limit-fixtures";

/**
 * The computer of `kept-chats-fixture.tsx`, reached by the app's own query
 * client. A module of its own, without the app's components: a test's stand-in
 * for the hook that finds the computer loads it while those load.
 */

export const KEPT_CHATS_HOST_ID = "kept-chats-host";

const ENTRY = {
  hostId: KEPT_CHATS_HOST_ID,
  label: "Kept chats host",
  kind: "local" as const,
  websocketUrl: "ws://127.0.0.1:0",
  version: "0.0.0-mock",
  transportDialability: "dialable" as const,
};

/** One request for a list: its method, and the folder or provider it names. */
export interface ListRead {
  readonly method: string;
  readonly names: string | null;
}

/** The account the chats run on. Its limit is one model family's alone. */
function ambientProfile(authenticated: boolean): ProviderProfile {
  const account = profile({
    profileId: "ambient",
    kind: "ambient",
    label: "Default",
    rateLimitStatus: "hard_limit",
    rateLimitLimitedScopes: [{ family: "Fable", severity: "hard_limit" }],
    authenticated,
  });
  return { ...account, usageUpdatedAt };
}

const METHODS = {
  "providers.list": { major: 10, minor: 24 },
  "providers.readModelRoutes": { major: 1, minor: 0 },
};

let reads: ListRead[] = [];
let signedIn = true;
let installingPi = false;
let lineOne: string | null = null;
let piVersion: string | null = null;
let holdProviders: Promise<void> | null = null;
let holdModels: Promise<void> | null = null;
let usageUpdatedAt: number | null = null;
let missingFolders: ReadonlyArray<string> = [];
let requestCounter = 0;

function read(method: string, names: string | null): void {
  reads.push({ method, names });
}

function engineRows() {
  if (!lineOne) return [];
  const engine = opencodeProviderRow(
    { status: "installed", version: "2.0.0" },
    {},
  );
  const version = lineOne;
  return [
    {
      ...engine,
      managedLines: engine.managedLines?.map((item) =>
        item.line === 1
          ? {
              ...item,
              managedInstallState: { status: "installed" as const, version },
            }
          : item,
      ),
    },
  ];
}

function piRows() {
  if (installingPi)
    return [providerRow("pi", { status: "downloading", percent: null })];
  return piVersion
    ? [providerRow("pi", { status: "installed", version: piVersion })]
    : [];
}
const messenger = new MockHostMessenger<HostRpcRegistry>({
  registry: hostRpcRegistry,
  requestId: () => `kept-chats-${String(++requestCounter)}`,
  handlers: {
    "agent.gui.listHarnesses": () => {
      read("agent.gui.listHarnesses", null);
      return {
        harnesses: [
          harnessRow("claude", {}),
          harnessRow("codex", {}),
          ...(lineOne ? [harnessRow("opencode", {})] : []),
          ...(installingPi || piVersion
            ? [harnessRow("pi", { available: !installingPi })]
            : []),
        ],
      };
    },
    "agent.gui.listModels": async ({
      harnessId,
      opencodeLine,
      workingDirectory,
    }) => {
      read(
        "agent.gui.listModels",
        workingDirectory === null
          ? harnessId
          : `${harnessId} ${workingDirectory}`,
      );
      if (harnessId === "opencode") {
        read("line", String(opencodeLine));
        if (opencodeLine === 1 && holdModels) await holdModels;
      }
      if (harnessId === "pi" && holdModels) await holdModels;
      return {
        harnessId,
        models: [
          {
            ...model("default", "Default"),
            harnessId,
            metadata: {
              resolvedModel:
                workingDirectory === "/first"
                  ? "claude-haiku-5-5"
                  : "claude-opus-5-6",
            },
          },
        ],
      };
    },
    "agent.gui.listCommands": ({ harnessId, workingDirectories }) => {
      read("agent.gui.listCommands", workingDirectories[0] ?? null);
      return { harnessId, commands: [] };
    },
    "agent.gui.listAgentSkills": ({ epicId, chat }) => {
      read(
        "agent.gui.listAgentSkills",
        chat.kind === "existing" ? `${epicId} ${chat.chatId}` : null,
      );
      return { skills: [] };
    },
    "providers.list": async () => {
      read("providers.list", null);
      if (holdProviders) await holdProviders;
      const state = claudeState([ambientProfile(signedIn)]);
      return {
        providers: [
          ...piRows(),
          ...engineRows(),
          signedIn
            ? state
            : { ...state, auth: { ...state.auth, status: "unauthenticated" } },
        ],
        native: null,
      };
    },
    "worktree.getBinding": () => {
      read("worktree.getBinding", null);
      return { binding: null, missingWorktreePaths: [...missingFolders] };
    },
    "providers.readModelRoutes": ({ profileIds, workingDirectory }) => {
      read("providers.readModelRoutes", workingDirectory);
      return {
        routes: profileIds.map((profileId) => ({
          profileId,
          resolvedModel: "claude-opus-5-6",
          validForMs: 600_000,
        })),
      };
    },
  },
});

const invalidator = createHostQueryInvalidator(queryClient);
function freshSpine() {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    // The app's own, or the model and command lists are refused their time limit.
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator,
    findHostById: (hostId) => (hostId === ENTRY.hostId ? ENTRY : null),
    messenger,
  });
  spine.setRequestContext(
    createRendererContextFixture({ bearerToken: "kept-chats" }),
  );

  return spine;
}
let spine = freshSpine();
export const keptChatsHost = {
  lineOne: (version: string) => {
    lineOne = version;
  },
  installedPi: (version: string) => {
    installingPi = false;
    piVersion = version;
  },
  holdLists: (
    providers: Promise<void> | null,
    models: Promise<void> | null,
  ) => {
    holdProviders = providers;
    holdModels = models;
  },
  recover: () =>
    spine.notifyHostAvailabilityRecovered(ENTRY.hostId, "reconnect"),
  installPi: () => {
    installingPi = true;
  },
  client: spine.createRequester(ENTRY),
  /** What a chat asked for since the last call, in order. */
  takeReads: (): ReadonlyArray<ListRead> => {
    const taken = reads;
    reads = [];
    return taken;
  },
  /** The computer also has the read of a chat's own skills, until `reset`. */
  offerAgentSkills: (): void => {
    recordNegotiatedHostManifest(ENTRY.hostId, {
      ...METHODS,
      "agent.gui.listAgentSkills": { major: 1, minor: 0 },
    });
  },
  /** What `providers.list` says from now on. */
  setSignedIn: (next: boolean): void => {
    signedIn = next;
  },
  /** The folders of a chat that are not on the disk. */
  setMissingFolders: (next: ReadonlyArray<string>): void => {
    missingFolders = next;
  },
  /** A turn of the account has ended: its usage was read at that time. */
  endTurn: (at: number): void => {
    usageUpdatedAt = at;
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryKey.includes("providers.list"),
    });
  },
  /** The computer is reachable again: every list being watched is read anew. */
  reconnect: (): void => {
    invalidator.invalidateHostScope(ENTRY.hostId, {
      refetchActive: true,
      recovery: "reconnect",
    });
  },
  reset: (): void => {
    // A reconnect sweep is coalesced for ten seconds per HostClient.
    spine = freshSpine();
    keptChatsHost.client = spine.createRequester(ENTRY);
    reads = [];
    missingFolders = [];
    signedIn = true;
    installingPi = false;
    lineOne = null;
    piVersion = null;
    holdProviders = null;
    holdModels = null;
    usageUpdatedAt = null;
    queryClient.clear();
    recordNegotiatedHostManifest(ENTRY.hostId, METHODS);
  },
};
