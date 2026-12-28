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
let usageUpdatedAt: number | null = null;
let missingFolders: ReadonlyArray<string> = [];
let requestCounter = 0;

function read(method: string, names: string | null): void {
  reads.push({ method, names });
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
          ...(installingPi ? [harnessRow("pi", { available: false })] : []),
        ],
      };
    },
    "agent.gui.listModels": ({ harnessId }) => {
      read("agent.gui.listModels", harnessId);
      return { harnessId, models: [model("default", "Default")] };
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
    "providers.list": () => {
      read("providers.list", null);
      const state = claudeState([ambientProfile(signedIn)]);
      return {
        providers: [
          ...(installingPi
            ? [providerRow("pi", { status: "downloading", percent: null })]
            : []),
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

export const keptChatsHost = {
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
    reads = [];
    missingFolders = [];
    signedIn = true;
    installingPi = false;
    usageUpdatedAt = null;
    queryClient.clear();
    recordNegotiatedHostManifest(ENTRY.hostId, METHODS);
  },
};
