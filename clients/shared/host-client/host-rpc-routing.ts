import type {
  HostRpcRegistry,
  HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type {
  RpcErrorCode,
  SchemaVersion,
} from "@traycer/protocol/framework/index";
import {
  isPoolHostDirectoryEntry,
  POOL_HOST_ID,
  type HostDirectoryEntry,
  type PoolHostDirectoryEntry,
} from "./host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
  type RemoteHostSandboxFacts,
} from "./remote-fetcher";
import { getNegotiatedStreamMethodVersion } from "../host-transport/negotiated-stream-version-registry";

/**
 * Which peer serves each RPC method: the routing rule as code.
 *
 * The rule (the user's ruling of 2026-10-20, amending "prefer the originating
 * host", and the connection order of 25 Nov 2026): prefer the host that runs
 * the target for host-local work, execution and genuinely host-cached
 * principal-scoped reads; the account-wide families go to the computer that
 * serves the app when it negotiated the method and may answer it for this
 * caller, and to the server pool otherwise.
 *
 * - `target-host` - the host that runs the target: the chat's host, the
 *   workspace's host, the terminal's host. Whatever host the caller's
 *   requester names. `agent.list` and every exact task or chat resolve are
 *   here: they answer by key on the host the caller is on, never through
 *   History or a pool list.
 * - `sender-host` - `agent.sendMessage`: the host that runs the SENDING
 *   agent's chat. The send contract authorizes only a local sender, and
 *   cross-host delivery happens from there; the pool refuses it.
 * - `selected-host` - Input-device RPCs (`speech.*`) go to the effective
 *   host regardless of the caller's target. The pool cannot serve input
 *   devices.
 * - `account-wide` - methods a computer could answer:
 *   History (`epic.listTasks`), the title a reference to a chat is drawn with
 *   (`epic.getChatTitle`), the titles of artifacts in any task
 *   (`epic.getArtifactTitles`), a task's deleted chats (`epic.readDeletedChats`),
 *   the notification cloud feed
 *   (`host.notifications.cloudFeed.subscribe`), `environment.list` and
 *   `environment.binding.read`, `organization.*`, `autoPolicy.*`, a
 *   dashboard's layout in a person's other tasks
 *   (`host.factory.dashboard.copyLayout`, `.layoutDefault`), which a team's
 *   computer may not write, a configuration's own cloud state (its records,
 *   secrets, members, host list, history, plans and skills: what its Settings
 *   pages read and edit, so they work with no host running it; a member's
 *   running work, which only the computer running it can count, is
 *   the one members read that stays `target-host`). In a build with a pool,
 *   the serving computer answers one when its negotiated manifest has it and
 *   its authority covers the call ({@link accountWideAnswerer}), the pool
 *   otherwise; before that computer's first handshake, the pool. A refusal
 *   is the caller's error and is never replayed on the other peer.
 * - `account-wide-stream` - unary operations on a stream-owned projection.
 *   These follow the compatible `<namespace>.subscribe` stream's peer, so
 *   a command and the view reporting its result share an authority.
 * - `pool-only` - what no host serves: the environment arm
 *   (`environment.chats.subscribe`, `.plainTerminals.subscribe`,
 *   `.communicationGraph.subscribe` with its pages,
 *   `environment.communicationGraph.readPage` and `.readPairPage`, and the
 *   text and origin of their rows, `.readDetails`) and the chat serving witness
 *   (`chat.serving.subscribe`), the server's published fact. Also a team's
 *   agent guide (`environment.configuration.guide.*`), a person's drafts
 *   for a team's computer (`drafts.*ForHost`, `drafts.subscribeChanges`) and
 *   the files of their cloud drafts (`drafts.readFile`), so all of them work
 *   with no computer of the team running. Always the pool in a build with one.
 * - `addressed-peer` - requests go to the named peer. A computer negotiates
 *   method support on its connection. An addressed pool needs to advertise
 *   the method, except for the session-floor method `host.status`.
 *   Cloud-feed mutations use this route to follow the peer selected for their
 *   stream. The usage reads too: `host.usage.summary`, and the sandbox
 *   charges and resource charts (`host.usage.sandboxSummary`,
 *   `host.usage.sandboxResources`). Settings addresses them to the peer
 *   serving the app, the pool included. A computer-bound or sandbox-bound
 *   requester continues to ask that computer or sandbox.
 *   A task's dashboard follows the task's session the same way
 *   (`host.factory.metrics` and `.custom`, `host.factory.dashboard.get` and
 *   its changes, `host.work.agents`, `host.work.items.list` and `.read`): the
 *   computer that holds the task, or the pool for a task the pool serves. A
 *   task kept on one computer is asked for nowhere else.
 *   And the task records the cloud holds, which a computer relays and the
 *   pool answers itself: a task's browser tabs (`browser.catalog.read`), its
 *   titles and contexts (`epic.getTaskContexts`), its host list
 *   (`epic.listTaskHosts`), its simulator catalog (`simulator.catalog.read`),
 *   the change hints for both catalogs (`host.catalog.subscribe`),
 *   its agent graph feed (`host.communicationGraph.subscribe`) and that feed's
 *   pages (`host.communicationGraph.readPage`) with the text and origin of
 *   their rows (`.readDetails`), the agent a reference names
 *   (`agent.resolveReference`), a canvas with its board edits
 *   (`canvas.subscribe`, `epic.editArtboard`), and an artifact's share
 *   (`epic.getArtifactShare`, `epic.updateArtifactShare`).
 * - `target-host-live-pool-at-rest` - a chat's transcript: its host serves
 *   it while it runs and has the chat, the pool otherwise. Which one is the
 *   caller's choice; both are allowed here. The
 *   whole-download pair (`epic.resolveCloudChatHead`,
 *   `epic.readCloudChatPart`) too: the pool serves it for a chat at rest that
 *   its index cannot open. And a chat's image and file reads
 *   (`epic.readChatAttachment`, `epic.readChatFile`), which follow the peer
 *   serving the chat's transcript.
 *
 * A `target-host` or `sender-host` method is never sent to the pool:
 * dispatching one on a pool requester is refused before anything leaves.
 *
 * THE "NO POOL" BRANCH IS A BUILD-CONFIGURATION FACT, NOT A FALLBACK. A build
 * carries a pool address or it does not (production until the pool's
 * production address is published, and every dev build without one). That is
 * read once, when the process builds its {@link HostRpcTierPlan}, and frozen:
 * a build with no pool serves the account-wide and pool-only families from
 * the caller's host, as before this table existed, for the whole process
 * life. In a build with one, what moves an account-wide call between a
 * computer and the pool is the serving peer and that peer's manifest, never a
 * refusal or an outage of the call itself.
 *
 * Exhaustive over client-routable names by type and test.
 */
export type HostRpcRoute =
  | "target-host"
  | "sender-host"
  | "selected-host"
  | "account-wide"
  | "account-wide-stream"
  | "pool-only"
  | "addressed-peer"
  | "target-host-live-pool-at-rest";

export type HostUnaryRpcMethod = keyof HostRpcRegistry & string;

/** Retained in the protocol for older peers; these have no client route. */
export const RETAINED_SKILL_CONFIGURATION_METHODS = [
  "environment.configuration.skills.list",
  "environment.configuration.skills.remove",
  "environment.configuration.skills.setPolicy",
  "environment.configuration.skills.setProviders",
] as const;

export type ClientHostUnaryRpcMethod = Exclude<
  HostUnaryRpcMethod,
  (typeof RETAINED_SKILL_CONFIGURATION_METHODS)[number]
>;
export type HostStreamRpcMethod = keyof HostStreamRpcRegistry & string;

/**
 * The routes {@link decideHostRpcDispatch} never sends to the pool: a
 * computer's own work (`target-host`, `sender-host`) is refused when the pool
 * is the target, and `selected-host` goes only to a host that serves input
 * devices. A method the pool's handshake lists under one of these, it cannot
 * serve.
 */
export const ROUTES_THE_POOL_NEVER_SERVES: ReadonlySet<HostRpcRoute> =
  new Set<HostRpcRoute>(["target-host", "sender-host", "selected-host"]);

/** The client route of `method`, unary or stream; `null` when none is declared. */
export function hostRpcRouteOf(method: string): HostRpcRoute | null {
  return ROUTE_BY_METHOD.get(method) ?? null;
}

/**
 * Whether a refusal says the peer a call was aimed at serves no such method
 * for as long as it is that peer: a host that predates it
 * (`E_HOST_UNSUPPORTED`), or Traycer cloud asked for a computer's own
 * (`E_COMPUTER_NEEDED`, refused here before anything is sent). Asking the
 * same peer again gets the same answer.
 */
export function isUnservedMethodCode(code: RpcErrorCode): boolean {
  return code === "E_HOST_UNSUPPORTED" || code === "E_COMPUTER_NEEDED";
}

/**
 * The serving tier of this process, decided once from build configuration
 * (see the module doc) and frozen.
 */
export interface HostRpcTierPlan {
  /** The build's server pool, or `null`: this build has none. */
  readonly pool: PoolHostDirectoryEntry | null;
}

/** The plan of a process with no pool, and of a client built without one. */
export const NO_POOL_HOST_RPC_TIER_PLAN: HostRpcTierPlan = Object.freeze({
  pool: null,
});

export function createHostRpcTierPlan(
  pool: HostDirectoryEntry | null,
): HostRpcTierPlan {
  return Object.freeze({
    pool: pool !== null && isPoolHostDirectoryEntry(pool) ? pool : null,
  });
}

let processTierPlan: HostRpcTierPlan | null = null;

/**
 * Settles this process's plan from the build's pool entry. The FIRST call
 * decides and every later call returns that same plan, whatever it is given:
 * the tier is a fact of the build, so nothing after load can move a family
 * between the pool and a host. `HostRuntime` settles it as it is built.
 */
export function settleProcessHostRpcTierPlan(
  pool: HostDirectoryEntry | null,
): HostRpcTierPlan {
  processTierPlan ??= createHostRpcTierPlan(pool);
  return processTierPlan;
}

/**
 * This process's plan, for readers with no client in hand (capability gates,
 * cache keys). The no-pool plan until `HostRuntime` settles it, which happens
 * before any surface that reads it renders.
 */
export function readProcessHostRpcTierPlan(): HostRpcTierPlan {
  return processTierPlan ?? NO_POOL_HOST_RPC_TIER_PLAN;
}

export type HostRpcDispatchDecision =
  | { readonly kind: "dispatch"; readonly entry: HostDirectoryEntry }
  | {
      readonly kind: "refuse";
      readonly code: RpcErrorCode;
      readonly message: string;
    };

/**
 * What an account-wide dispatch reads at request time: the peer that serves
 * the app (the selection authority's serving peer, resolved to its directory
 * entry) and what that peer negotiated.
 */
export interface HostServingDecision {
  /** The serving peer: a computer's entry, the pool's, or `null`. */
  readonly servingPeer: HostDirectoryEntry | null;
  /**
   * The serving computer's negotiated methods from its last handshake, or
   * `null` before its first one.
   */
  readonly servingPeerMethods: ReadonlySet<string> | null;
  /** Unary handshake when a stream caller supplies stream support above. */
  readonly servingPeerUnaryMethods?: ReadonlySet<string> | null;
  /** Latest compatible stream handshake, when held by a reactive consumer. */
  readonly servingPeerStreamMethods?: ReadonlyMap<string, SchemaVersion> | null;
  /**
   * The environment a TEAM serving computer serves, or `null` when it is not
   * known. A team computer acts on its own credential inside that environment
   * only.
   */
  readonly servingPeerEnvironmentId: string | null;
}

/** No serving peer: every account-wide call of a pool build goes to the pool. */
export const NO_SERVING_PEER_DECISION: HostServingDecision = Object.freeze({
  servingPeer: null,
  servingPeerMethods: null,
  servingPeerEnvironmentId: null,
});

/**
 * The account-wide methods a team computer serves, for the environment it
 * serves only: skill uploads. Everything else
 * account-wide is the member's own (their bell and cloud feed, organisation,
 * auto-policy, the account-wide task list, unscoped lookups) and goes to the
 * pool even when the team computer's manifest names it.
 */
const TEAM_COMPUTER_ENVIRONMENT_METHODS: ReadonlySet<string> = new Set([
  "environment.configuration.skills.upload",
]);

/**
 * The account-wide methods whose request alone names a person's tasks, in any
 * of their environments. A computer gets one only once the registry has named
 * the person as its owner: an owner not read yet could be a team.
 */
const OWN_COMPUTER_METHODS: ReadonlySet<string> = new Set([
  "epic.getArtifactTitles",
]);

/**
 * Whether `method` may be sent to `entry`, a computer, as far as its owner
 * goes. Dispatch reads it, and so does the gate of a build with no pool.
 */
export function mayAskComputer(
  method: string,
  entry: HostDirectoryEntry,
): boolean {
  return !OWN_COMPUTER_METHODS.has(method) || entry.owner?.kind === "user";
}

/** Whether a team owns this computer: a team host or a team's sandbox. */
export function isTeamComputer(entry: HostDirectoryEntry): boolean {
  return entry.owner?.kind === "team" || isTeamSandboxHostDirectoryEntry(entry);
}

/**
 * The environment a call names in its params, or `null` for a call with none.
 */
export function callEnvironmentIdOf(params: unknown): string | null {
  if (typeof params !== "object" || params === null) return null;
  if (!("environmentId" in params)) return null;
  const environmentId = params.environmentId;
  return typeof environmentId === "string" && environmentId.length > 0
    ? environmentId
    : null;
}

/**
 * Who answers an account-wide method in a build with a pool: the serving
 * computer when its negotiated manifest has the method and its authority
 * covers this caller and this request, the pool otherwise. The one predicate
 * dispatch, stream dispatch, capability gates and query keys all read, so a
 * surface's gate, its key and its call never disagree.
 *
 * A computer the person owns covers every method it negotiated. A team
 * computer covers only {@link TEAM_COMPUTER_ENVIRONMENT_METHODS}, and only for
 * a call naming the environment it serves. One whose owner is not known yet
 * counts as the person's, except for {@link OWN_COMPUTER_METHODS}.
 */
export function accountWideAnswerer(
  method: string,
  callEnvironmentId: string | null,
  serving: HostServingDecision,
): "computer" | "pool" {
  const peer = serving.servingPeer;
  if (peer === null || isPoolHostDirectoryEntry(peer)) return "pool";
  if (serving.servingPeerMethods?.has(method) !== true) return "pool";
  if (!mayAskComputer(method, peer)) return "pool";
  if (!isTeamComputer(peer)) return "computer";
  return TEAM_COMPUTER_ENVIRONMENT_METHODS.has(method) &&
    callEnvironmentId !== null &&
    callEnvironmentId === serving.servingPeerEnvironmentId
    ? "computer"
    : "pool";
}

/** Unary operations in a stream family are answered by its subscription peer. */
function streamFamilyAnswerer(
  method: string,
  serving: HostServingDecision,
): "computer" | "pool" {
  const family = rpcNamespaceOf(method);
  const streamMethod = `${family}.subscribe`;
  const peer = serving.servingPeer;
  const supported =
    peer !== null &&
    (serving.servingPeerStreamMethods === undefined
      ? getNegotiatedStreamMethodVersion(peer.hostId, streamMethod) !== null
      : serving.servingPeerStreamMethods?.has(streamMethod) === true);
  const unaryMethods =
    serving.servingPeerUnaryMethods === undefined
      ? serving.servingPeerMethods
      : serving.servingPeerUnaryMethods;
  // Until the unary handshake arrives, let the stream take over while the
  // capability gate remains unknown. A completed, incomplete manifest sends
  // the whole family to the pool instead.
  const familySupported =
    unaryMethods === null ||
    (STREAM_FAMILY_METHODS.get(family) ?? []).every((name) =>
      unaryMethods.has(name),
    );
  return accountWideAnswerer(streamMethod, null, {
    ...serving,
    servingPeerMethods:
      supported && familySupported ? new Set([streamMethod]) : null,
  });
}

/**
 * Where one unary call of `method` goes. `target` is the requester's host
 * or `null` if unbound. `targetMethods` lists the methods that peer negotiated
 * (`null` before its first handshake). `selectedHost` is the effective
 * computer for `selected-host` calls. `serving` and
 * `callEnvironmentId` decide an `account-wide` call.
 */
export function decideHostRpcDispatch(
  method: string,
  route: HostRpcRoute,
  target: HostDirectoryEntry | null,
  targetMethods: ReadonlySet<string> | null,
  plan: HostRpcTierPlan,
  selectedHost: HostDirectoryEntry | null,
  serving: HostServingDecision,
  callEnvironmentId: string | null,
): HostRpcDispatchDecision {
  switch (route) {
    case "account-wide-stream": {
      if (plan.pool === null) return dispatchToTarget(target);
      const peer = serving.servingPeer;
      return {
        kind: "dispatch",
        entry:
          peer !== null && streamFamilyAnswerer(method, serving) === "computer"
            ? peer
            : plan.pool,
      };
    }
    case "account-wide": {
      if (plan.pool === null) {
        return target === null || mayAskComputer(method, target)
          ? dispatchToTarget(target)
          : {
              kind: "refuse",
              code: "E_HOST_UNSUPPORTED",
              message: "Only a computer of your own is asked for this",
            };
      }
      const peer = serving.servingPeer;
      return {
        kind: "dispatch",
        entry:
          peer !== null &&
          accountWideAnswerer(method, callEnvironmentId, serving) === "computer"
            ? peer
            : plan.pool,
      };
    }
    case "pool-only":
      return plan.pool === null
        ? dispatchToTarget(target)
        : { kind: "dispatch", entry: plan.pool };
    case "selected-host":
      // The selected-host rule exists so that the pool never serves an input
      // device.
      if (selectedHost === null || !servesInputDevices(selectedHost)) {
        return {
          kind: "refuse",
          code: "E_HOST_UNSUPPORTED",
          message:
            "No host of your own is selected to serve input-device requests",
        };
      }
      return { kind: "dispatch", entry: selectedHost };
    case "target-host":
    case "sender-host":
      // A requester bound to no host while Traycer cloud serves has no
      // computer to send this to, the same answer as one naming the cloud.
      if (
        target === null
          ? plan.pool !== null &&
            serving.servingPeer !== null &&
            isPoolHostDirectoryEntry(serving.servingPeer)
          : isPoolHostDirectoryEntry(target)
      ) {
        return {
          kind: "refuse",
          code: "E_COMPUTER_NEEDED",
          message: "This needs one of your computers",
        };
      }
      return dispatchToTarget(target);
    case "addressed-peer":
      if (
        target !== null &&
        isPoolHostDirectoryEntry(target) &&
        method !== "host.status" &&
        targetMethods !== null &&
        !targetMethods.has(method)
      ) {
        return {
          kind: "refuse",
          code: "E_HOST_UNSUPPORTED",
          message: "The addressed peer does not serve this method",
        };
      }
      return dispatchToTarget(target);
    case "target-host-live-pool-at-rest":
      return dispatchToTarget(target);
  }
}

function dispatchToTarget(
  target: HostDirectoryEntry | null,
): HostRpcDispatchDecision {
  if (target === null) {
    return {
      kind: "refuse",
      code: "RPC_ERROR",
      message: "Cannot call host RPC without an active host",
    };
  }
  return { kind: "dispatch", entry: target };
}

/**
 * Where one stream subscription of `method` goes: the same rule as a unary
 * call, read from the stream table. Streams have no central dispatch of their
 * own, so a surface resolves its stream client through this (`gui-app`'s
 * `useRoutedStreamClient`) for every route that is not `target-host`. No
 * account-wide stream names an environment, so a team computer serves none.
 */
export function decideHostStreamDispatch(
  method: HostStreamRpcMethod,
  target: HostDirectoryEntry | null,
  targetMethods: ReadonlySet<string> | null,
  plan: HostRpcTierPlan,
  selectedHost: HostDirectoryEntry | null,
  serving: HostServingDecision,
): HostRpcDispatchDecision {
  if (plan.pool !== null && STREAM_FAMILY_METHODS.has(rpcNamespaceOf(method))) {
    const peer = serving.servingPeer;
    return {
      kind: "dispatch",
      entry:
        peer !== null && streamFamilyAnswerer(method, serving) === "computer"
          ? peer
          : plan.pool,
    };
  }
  return decideHostRpcDispatch(
    method,
    HOST_STREAM_RPC_ROUTES[method],
    target,
    targetMethods,
    plan,
    selectedHost,
    serving,
    null,
  );
}

/**
 * The host id that answers for `method` when a caller names `callerHostId`:
 * the serving tier, by the same rule dispatch applies. A capability read and a
 * cache entry are filed under it, so a list's key names the peer that answers
 * it and a move between peers is one refetch; within a session the answer is
 * stable, since it moves only with the serving peer or that peer's manifest.
 * An input-device answer is filed under the effective computer when the
 * reader knows it (`null` keeps the caller's host id).
 */
export function hostRpcServingTierHostId(
  method: string,
  callerHostId: string | null,
  plan: HostRpcTierPlan,
  selectedHostId: string | null,
  serving: HostServingDecision,
  callEnvironmentId: string | null,
): string | null {
  const route = hostRpcRouteOf(method);
  if (plan.pool !== null && route === "pool-only") {
    return POOL_HOST_ID;
  }
  if (plan.pool !== null && route === "account-wide-stream") {
    const peer = serving.servingPeer;
    return peer !== null && streamFamilyAnswerer(method, serving) === "computer"
      ? peer.hostId
      : POOL_HOST_ID;
  }
  if (plan.pool !== null && route === "account-wide") {
    const peer = serving.servingPeer;
    return peer !== null &&
      accountWideAnswerer(method, callEnvironmentId, serving) === "computer"
      ? peer.hostId
      : POOL_HOST_ID;
  }
  if (route === "selected-host" && selectedHostId !== null) {
    return selectedHostId;
  }
  return callerHostId;
}

/**
 * Whether a host may serve the person's input devices: any host but the
 * pool.
 */
export function servesInputDevices(entry: HostDirectoryEntry): boolean {
  return (
    entry.kind === "local" ||
    entry.kind === "mock" ||
    isRemoteHostDirectoryEntry(entry)
  );
}

/** Whether `entry` is a sandbox a team owns. */
export function isTeamSandboxHostDirectoryEntry(
  entry: HostDirectoryEntry,
): boolean {
  return (
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null &&
    entry.sandbox.ownerTeamId !== null
  );
}

/** Whether `entry` is a sandbox a person owns alone. */
export function isPersonalSandboxHostDirectoryEntry(
  entry: HostDirectoryEntry,
): entry is RemoteHostDirectoryEntry & {
  readonly sandbox: RemoteHostSandboxFacts;
} {
  return (
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null &&
    entry.sandbox.ownerTeamId === null
  );
}

/**
 * Whether `entry` is a machine: a host that is neither a sandbox nor the pool.
 * A machine holds its chats' records itself, and the serving witness answers
 * `live` for them until the machine reports one it dropped (cold eviction).
 */
export function isMachineHostDirectoryEntry(
  entry: HostDirectoryEntry,
): boolean {
  if (entry.kind === "local" || entry.kind === "mock") {
    return true;
  }
  return isRemoteHostDirectoryEntry(entry) && entry.sandbox === null;
}

/** One chat on one host. */
export interface ChatServingKey {
  /** The host that runs the chat (the tab's host). */
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

export const HOST_UNARY_RPC_ROUTES = {
  "a2aReview.decide": "target-host",
  "a2aReview.list": "target-host",
  "a2aReview.read": "target-host",
  "a2aReview.screening.status": "target-host",
  "agent.archive": "target-host",
  "agent.configure": "target-host",
  "agent.create": "target-host",
  "agent.fork": "target-host",
  "agent.getProviderProfileRateLimits": "target-host",
  "agent.getTranscript": "target-host",
  "agent.gui.getPlan": "target-host",
  "agent.gui.listAgentSkills": "target-host",
  "agent.gui.listCommands": "target-host",
  "agent.gui.listHarnesses": "target-host",
  "agent.gui.listModels": "target-host",
  "agent.gui.listProviderModels": "target-host",
  "agent.inbox.read": "target-host",
  "agent.list": "target-host",
  "agent.listHarnessModels": "target-host",
  "agent.listProviderProfiles": "target-host",
  "agent.resolveMessagePeer": "target-host",
  "agent.resolveReference": "addressed-peer",
  "agent.selectionGuide": "target-host",
  "agent.selectionGuide.getGlobal": "target-host",
  "agent.selectionGuide.getGlobalOnboardingDraft": "target-host",
  "agent.selectionGuide.resetGlobalToDefault": "target-host",
  "agent.selectionGuide.setGlobal": "target-host",
  "agent.sendMessage": "sender-host",
  "agent.stop": "target-host",
  "autoJudge.get": "target-host",
  "autoJudge.listRecent": "target-host",
  "autoJudge.set": "target-host",
  "autoPolicy.get": "account-wide",
  "autoPolicy.set": "account-wide",
  "browser.catalog.read": "addressed-peer",
  "browser.repl.releaseRealm": "target-host",
  "browser.repl.requestApproval": "target-host",
  "browser.repl.runCell": "target-host",
  "browser.repl.stopCell": "target-host",
  "browser.savedLoginSites": "target-host",
  // The sandbox host the person continues a removed sandbox's chat on.
  "chat.continueHere": "target-host",
  "chat.connectorPost": "target-host",
  "chat.connectorProposal": "target-host",
  "chat.triggerProposal": "target-host",
  "chat.give": "target-host",
  "chat.codexGoal": "target-host",
  "chat.prestartRuntime": "target-host",
  "chat.fallback.cancel": "target-host",
  "chat.fallback.chooseTarget": "target-host",
  "chat.fallback.listTargets": "target-host",
  "chat.fallback.proceed": "target-host",
  "chat.fallback.returnToPreferred": "target-host",
  "chat.fallback.runManualRung": "target-host",
  "chat.feedbackDraft.decide": "target-host",
  "chat.feedbackDraft.preview": "target-host",
  "chat.unreadReplies": "target-host-live-pool-at-rest",
  "chat.locateRow": "target-host-live-pool-at-rest",
  "chat.mcpApp.callTool": "target-host",
  "chat.mcpApp.readResource": "target-host",
  "chat.mcpApp.updateModelContext": "target-host",
  "chat.readAccumulatedFileChange": "target-host",
  "chat.find": "target-host-live-pool-at-rest",
  "chat.listWaitingRequests": "target-host",
  "chat.settleWaitingRequest": "target-host",
  "chat.search": "target-host",
  "comments.listThreads": "target-host",
  "comments.setThreadStatus": "target-host",
  "config.browser.get": "target-host",
  "config.browser.set": "target-host",
  "config.catalog.get": "target-host",
  "config.catalog.set": "target-host",
  "config.env.delete": "target-host",
  "config.env.list": "target-host",
  "config.env.set": "target-host",
  "config.logLevels.get": "target-host",
  "config.logLevels.set": "target-host",
  "config.shell.add": "target-host",
  "config.sessionNames.get": "target-host",
  "config.sessionNames.set": "target-host",
  "config.shell.get": "target-host",
  "config.shell.listDetected": "target-host",
  "config.shell.probe": "target-host",
  "config.shell.remove": "target-host",
  "config.shell.reset": "target-host",
  "config.shell.revertArgs": "target-host",
  "config.shell.set": "target-host",
  "config.simulator.get": "target-host",
  "config.simulator.set": "target-host",
  "config.worktrees.get": "target-host",
  "config.worktrees.set": "target-host",
  "diagnostics.logs.list": "target-host",
  "diagnostics.logs.tail": "target-host",
  // Draft mirrors address their computer. Drafts addresses the pool for
  // published rows whose computer has no live session.
  "drafts.delete": "addressed-peer",
  "drafts.deleteChecked": "target-host",
  // A person's drafts for a team's computer live in their cloud rows only.
  "drafts.deleteForHost": "pool-only",
  // Asked of the computer a message is about to go to, about that computer.
  "drafts.findFiles": "target-host",
  "drafts.list": "addressed-peer",
  "drafts.listForHost": "pool-only",
  // A whole draft lives only in its cloud row; callers address the pool.
  "drafts.mutateWhole": "addressed-peer",
  "drafts.putBlob": "addressed-peer",
  "drafts.readBlob": "addressed-peer",
  // A person's cloud drafts, which a team's computer cannot read.
  "drafts.readFile": "pool-only",
  "drafts.retract": "target-host",
  "drafts.saveForHost": "pool-only",
  "drafts.upsert": "addressed-peer",
  "editor.openPaths": "target-host",
  // A named host's binding from the account's records: the Settings host
  // list and the host scope read every row's binding here,
  // without a connection to each host.
  "environment.binding.read": "account-wide",
  // A team environment's graph feed, from the peer that serves its stream
  // (`environment.communicationGraph.subscribe`).
  "environment.communicationGraph.readDetails": "pool-only",
  "environment.communicationGraph.readPage": "pool-only",
  "environment.communicationGraph.readPairPage": "pool-only",
  // The team's guide from its record: read and written with no computer of
  // the team running.
  "environment.configuration.guide.get": "pool-only",
  "environment.configuration.guide.reset": "pool-only",
  "environment.configuration.guide.set": "pool-only",
  // A configuration's cloud state, from the cloud: its records, secrets,
  // members, host list, history and plans. A configuration's pages read and
  // edit it with no host running that configuration. What is about one host
  // (its status, local overrides, setup, review, the move) stays on it.
  "environment.configuration.items": "account-wide",
  "environment.configuration.revision": "account-wide",
  "environment.configuration.items.delete": "account-wide",
  "environment.configuration.items.put": "account-wide",
  "environment.configuration.mcpServers.delete": "account-wide",
  "environment.configuration.mcpServers.list": "account-wide",
  "environment.configuration.mcpServers.put": "account-wide",
  "environment.configuration.mcpServers.setEnabled": "account-wide",
  "environment.configuration.policy.put": "account-wide",
  "environment.configuration.a2aScreeningPolicy.get": "account-wide",
  "environment.configuration.a2aScreeningPolicy.put": "account-wide",
  "environment.configuration.skills.upload": "account-wide",
  // A sheet is read from the folder of the computer that is asked.
  "environment.configuration.spriteSheets.list": "target-host",
  "environment.configuration.spriteSheets.read": "target-host",
  "environment.configuration.spriteSheets.add": "target-host",
  "environment.configuration.spriteSheets.remove": "target-host",
  "environment.configuration.spriteSheets.setDefault": "target-host",
  "environment.history": "account-wide",
  "environment.host.list": "account-wide",
  // Host-local for good: its request names no host, and it answers "the
  // environment THIS host is bound to". The pool-served form is a separate
  // method naming the host (`environment.binding.read { hostId }`), which
  // the per-host-row readers use in a build with a pool.
  "environment.host.read": "target-host",
  "environment.invitations.accept": "account-wide",
  "environment.invitations.list": "account-wide",
  "environment.list": "account-wide",
  "environment.members": "account-wide",
  "environment.members.invite": "account-wide",
  "environment.members.noticeSeen": "account-wide",
  "environment.members.remove": "account-wide",
  // Counted by the computer that runs them; the pool is never asked.
  "environment.members.removePreview": "target-host",
  "environment.members.seats": "account-wide",
  "environment.members.setRole": "account-wide",
  "environment.move.accept": "target-host",
  "environment.move.execute": "target-host",
  "environment.move.plan": "target-host",
  "environment.move.stage": "target-host",
  "environment.move.start": "target-host",
  "environment.move.stop": "target-host",
  "environment.move.stopPreview": "target-host",
  "environment.notices": "target-host",
  "environment.plans.list": "account-wide",
  "environment.plans.unlink": "account-wide",
  "environment.plans.unlinkPreview": "account-wide",
  "environment.previewLocalFacts": "target-host",
  "environment.reachDiagnostics": "target-host",
  "environment.readNow": "target-host",
  "environment.review": "target-host",
  "environment.review.record": "target-host",
  "environment.secrets.consent": "account-wide",
  "environment.secrets.create": "account-wide",
  "environment.secrets.destroy": "account-wide",
  "environment.secrets.list": "account-wide",
  "environment.secrets.replaceValue": "account-wide",
  "environment.secrets.rotation": "account-wide",
  "environment.secrets.undo": "account-wide",
  "environment.secrets.verify": "account-wide",
  "environment.secrets.versions": "account-wide",
  "environment.setup.attempts": "target-host",
  "environment.setup.get": "target-host",
  "environment.setup.put": "target-host",
  "environment.setup.retry": "target-host",
  "environment.status": "target-host",
  "environment.undo": "target-host",
  "epic.artifactVersionSettings.clearHistory": "target-host",
  "epic.artifactVersionSettings.get": "target-host",
  "epic.artifactVersionSettings.setEnabled": "target-host",
  "epic.artifactVersionSettings.setRetentionPolicy": "target-host",
  "epic.artifactVersions.getBlob": "addressed-peer",
  "epic.artifactVersions.list": "addressed-peer",
  "epic.artifactVersions.restore": "addressed-peer",
  "epic.attachEnvironment": "target-host",
  "epic.batchDelete": "addressed-peer",
  "epic.batchUpdateRoles": "addressed-peer",
  "epic.changeChatRole": "target-host",
  "epic.chatBackupStatus": "target-host",
  "epic.chatChoices": "target-host",
  "epic.chatPublicationState": "target-host",
  "epic.chatReplicaRead": "target-host",
  "epic.continueSubagent": "target-host",
  "epic.create": "target-host",
  "epic.createArtifact": "addressed-peer",
  "epic.createChat": "target-host",
  "epic.createCommentThread": "addressed-peer",
  "epic.deleteArtifact": "addressed-peer",
  "epic.deleteChat": "target-host",
  "epic.deleteChatGroup": "target-host",
  "epic.deleteComment": "addressed-peer",
  "epic.deleteCommentThread": "addressed-peer",
  "epic.deletedArtifacts.list": "addressed-peer",
  "epic.deletedArtifacts.read": "addressed-peer",
  "epic.deletedArtifacts.revive": "addressed-peer",
  "epic.editArtboard": "addressed-peer",
  "epic.editComment": "addressed-peer",
  "epic.fetchArtifactAttachment": "addressed-peer",
  "epic.finishArtifactImage": "addressed-peer",
  "epic.getArtifactShare": "addressed-peer",
  "epic.getArtifactTitles": "account-wide",
  "epic.getChatRunSettings": "target-host",
  "epic.getChatRunSettingsBatch": "target-host",
  "epic.getChatTitle": "account-wide",
  "epic.getTaskContexts": "addressed-peer",
  "epic.getWorkspaceContext": "target-host",
  "epic.grantAccess": "addressed-peer",
  // The artifact index questions and the checked delete follow the computer
  // serving the task's index lane (`epic.index.subscribe`), which answers them
  // from the same index and honours the subtree tokens it minted.
  "epic.index.canExportSelection": "addressed-peer",
  "epic.index.deleteSubtree": "addressed-peer",
  "epic.index.firstOpenable": "addressed-peer",
  "epic.index.read": "addressed-peer",
  "epic.index.resolvePaths": "addressed-peer",
  "epic.index.searchTitles": "addressed-peer",
  "epic.index.summarizeSubtrees": "addressed-peer",
  // On the chat's own host: the pool holds the copy, never the records.
  "epic.hydrateChat": "target-host",
  "epic.listChatPublicationTargets": "target-host",
  "epic.listChatRecords": "addressed-peer",
  "epic.listChatsDuringMigration": "target-host",
  "epic.listCloudChatPayloads": "target-host",
  // Task chat lists still name their computer. Only the viewer's personal
  // drafts directory can be read on the pool.
  "epic.listCloudChats": "addressed-peer",
  "epic.listCollaborators": "addressed-peer",
  "epic.listCommentThreads": "addressed-peer",
  "epic.listFileArtifactVersions": "addressed-peer",
  "epic.listHtmlArtifactVersions": "addressed-peer",
  "epic.listTaskHosts": "addressed-peer",
  // History: the server pool's pages. What only a host knows - its
  // local-homed rows, preserved orphans and tombstones - comes from that
  // host's own `epic.localHistory.read`, and the app composes the two.
  "epic.listTasks": "account-wide",
  // Pinned tasks and their saved order: account-wide so the serving computer
  // appends its local-homed pins and the pool covers hosts without the method.
  "epic.listPinned": "account-wide",
  "epic.reorderPinned": "account-wide",
  // The host's local History contribution, from the host that holds it.
  "epic.localHistory.read": "target-host",
  "epic.mentionArtifacts": "target-host",
  "epic.mentionEpics": "target-host",
  "epic.mentionReviews": "target-host",
  "epic.mentionSpecs": "target-host",
  "epic.mentionStories": "target-host",
  "epic.mentionTickets": "target-host",
  "epic.openAssistant": "target-host",
  "epic.prepareArtifactImage": "addressed-peer",
  "epic.previewChatRoleChange": "target-host",
  "epic.readArtifactObject": "addressed-peer",
  "epic.readChatAttachment": "target-host-live-pool-at-rest",
  "epic.readChatFile": "target-host-live-pool-at-rest",
  // The whole-download pair: a host the device holds reads them as a byte
  // pipe, and the pool serves them for a chat its index cannot open
  // (`CHAT_INDEX_UNAVAILABLE` on `chat.subscribe`).
  "epic.readCloudChatPart": "target-host-live-pool-at-rest",
  "epic.readCloudChatPayload": "target-host",
  "epic.readDeletedChats": "account-wide",
  // Only the host that owns a bot can say whether a thread's starting message
  // is still in its chat; the pool holds no answer for it.
  "epic.readThreadStarts": "target-host",
  "epic.recordViewed": "addressed-peer",
  "epic.removeRepo": "target-host",
  // The computer that queued an offline change keeps its refusal.
  "epic.refusedChanges.dismiss": "target-host",
  "epic.renameArtifact": "addressed-peer",
  "epic.renameChat": "target-host",
  "epic.reparentArtifact": "addressed-peer",
  "epic.reparentChat": "target-host",
  "epic.replyToCommentThread": "addressed-peer",
  "epic.resolveArtifactByPath": "target-host",
  "epic.resolveCloudChatHead": "target-host-live-pool-at-rest",
  "epic.retryChatMigration": "target-host",
  "epic.closeMigrationLesson": "target-host",
  "epic.migrationLessonSettings": "target-host",
  "epic.retryMigration": "addressed-peer",
  "epic.revokeCollaborator": "addressed-peer",
  "epic.searchArtifacts": "target-host",
  "epic.setChatAppearance": "target-host",
  "epic.setChatDescription": "target-host",
  "epic.setChatArchived": "target-host",
  "epic.setChatSharingDefault": "target-host",
  "epic.setCloudChatVisibility": "target-host",
  "epic.setCommentThreadResolved": "addressed-peer",
  "epic.setPinned": "addressed-peer",
  "epic.setTaskKind": "target-host",
  // The task move asks each computer about its own chats and folders.
  "epic.move.sourceFacts": "target-host",
  "courier.lastSends": "target-host",
  "epic.updateArtifactShare": "addressed-peer",
  "epic.updateArtifactStatus": "addressed-peer",
  "epic.updateChatProfile": "target-host",
  "epic.updateChatRunSettings": "target-host",
  "epic.updateTitle": "addressed-peer",
  "git.getCapabilities": "target-host",
  "git.getFileContents": "target-host",
  "git.getFileDiff": "target-host",
  "git.getFileDiffs": "target-host",
  "git.listChangedFiles": "target-host",
  "host.agent.createFromRemoteSender": "target-host",
  "host.chatFork.get": "target-host",
  // A page follows the feed it resumes: the same peer serves both, and the
  // text and origin of the page's rows.
  "host.communicationGraph.readDetails": "addressed-peer",
  "host.communicationGraph.readPage": "addressed-peer",
  "host.communicationGraph.readPairPage": "addressed-peer",
  "host.doctor": "target-host",
  "host.effectiveSettings.read": "target-host",
  "host.factory.dashboard.copyLayout": "account-wide",
  "host.factory.dashboard.edit": "addressed-peer",
  "host.factory.dashboard.get": "addressed-peer",
  "host.factory.dashboard.layoutDefault": "account-wide",
  "host.factory.dashboard.request": "addressed-peer",
  "host.factory.dashboard.reset": "addressed-peer",
  "host.factory.dashboard.undo": "addressed-peer",
  "host.factory.metrics": "addressed-peer",
  "host.factory.metrics.custom": "addressed-peer",
  "host.factory.metrics.publish": "target-host",
  "host.fileCopy.cancel": "target-host",
  "host.fileCopy.start": "target-host",
  "host.fileCopy.status": "target-host",
  "host.fileTransfer.close": "target-host",
  "host.fileTransfer.digest": "target-host",
  "host.fileTransfer.enumerate": "target-host",
  "host.fileTransfer.open": "target-host",
  "host.fileTransfer.read": "target-host",
  "host.fileTransfer.readChunk": "target-host",
  "host.getInstallationInfo": "target-host",
  "host.getRateLimitUsage": "target-host",
  "host.identity.get": "target-host",
  "host.identity.set": "target-host",
  "host.accountSettings.refresh": "target-host",
  "host.previousAccount.read": "target-host",
  "host.previousAccount.remove": "target-host",
  "host.notifications.clearAll": "target-host",
  "host.notifications.cloudFeed.clear": "addressed-peer",
  "host.notifications.cloudFeed.clearAll": "addressed-peer",
  "host.notifications.cloudFeed.markAllRead": "addressed-peer",
  "host.notifications.cloudFeed.markRead": "addressed-peer",
  "host.notifications.cloudFeed.resolve": "addressed-peer",
  "host.notifications.indicatorState": "target-host",
  "host.notifications.list": "target-host",
  "host.notifications.markAllRead": "target-host",
  "host.notifications.watch": "target-host",
  "host.notifications.markRead": "target-host",
  "host.oneOffShell.run": "target-host",
  "host.portForward.acquireLease": "target-host",
  "host.portForward.leaseEnded": "target-host",
  "host.portForward.releaseLease": "target-host",
  "host.rebindLocalStore": "target-host",
  "host.resolveRepoPaths": "target-host",
  "host.restart": "target-host",
  "host.sandbox.repairGuestConfiguration": "target-host",
  "host.service.deregister": "target-host",
  "host.service.register": "target-host",
  "host.service.status": "target-host",
  "host.status": "addressed-peer",
  "host.update.activate": "target-host",
  "host.update.check": "target-host",
  "host.update.continue": "target-host",
  "host.update.install": "target-host",
  "host.usage.sandboxResources": "addressed-peer",
  "host.usage.sandboxSummary": "addressed-peer",
  "host.usage.summary": "addressed-peer",
  "host.work.agents": "addressed-peer",
  "host.work.items.attention": "target-host",
  "host.work.items.list": "addressed-peer",
  "host.work.items.read": "addressed-peer",
  "lifecycle.claimShutdown": "target-host",
  "lifecycle.commitShutdown": "target-host",
  "lifecycle.releaseShutdown": "target-host",
  "managedCommand.configure": "target-host",
  "managedCommand.configureAgentShell": "target-host",
  "managedCommand.create": "target-host",
  "managedCommand.delete": "target-host",
  "managedCommand.deliverHeld": "target-host",
  "managedCommand.list": "target-host",
  "managedCommand.readBack": "target-host",
  "managedCommand.restart": "target-host",
  "managedCommand.start": "target-host",
  "managedCommand.stop": "target-host",
  "managedCommand.stopForAgent": "target-host",
  "managedCommand.stopRemote": "target-host",
  "managedCommand.view": "target-host",
  "mention.githubCatalog": "target-host",
  "mention.githubSearch": "target-host",
  "organization.command": "account-wide-stream",
  "organization.history": "account-wide",
  "organization.read": "account-wide-stream",
  "organization.refresh": "account-wide-stream",
  "permissionAllows.list": "target-host",
  "permissionAllows.remove": "target-host",
  "permissionAllows.removeRule": "target-host",
  "portForward.cutLease": "target-host",
  "portForward.listForHost": "target-host",
  "portForward.stop": "target-host",
  "pr.getLocalDiff": "target-host",
  "pr.getLocalDiffSummary": "target-host",
  "pr.getLocalFileDiff": "target-host",
  "providers.addCustomPath": "target-host",
  "providers.answerProfileName": "target-host",
  "providers.awaitLogin": "target-host",
  "providers.awaitMcpAuth": "target-host",
  "providers.awaitModelProviderAuth": "target-host",
  "providers.beginApiKeyChange": "target-host",
  "providers.cancelLogin": "target-host",
  "providers.cancelModelProviderAuth": "target-host",
  "providers.clearApiKey": "target-host",
  "providers.clearProfileApiKey": "target-host",
  "providers.consumeRateLimitResetCredit": "target-host",
  "providers.deleteEnvOverride": "target-host",
  "providers.detectVersion": "target-host",
  "providers.ensurePack": "target-host",
  "providers.fallbackPolicy.get": "target-host",
  "providers.fallbackPolicy.previewTierGroups": "target-host",
  "providers.fallbackPolicy.reset": "target-host",
  "providers.fallbackPolicy.restoreTierGroups": "target-host",
  "providers.fallbackPolicy.set": "target-host",
  "providers.installPackVersion": "target-host",
  "providers.list": "target-host",
  "providers.listModelProviders": "target-host",
  "providers.mcpAuth": "target-host",
  "providers.modelProviderAuth": "target-host",
  "providers.nativeMutate": "target-host",
  "providers.readModelRoutes": "target-host",
  "providers.refreshPackDiscovery": "target-host",
  "providers.refreshProfileStatus": "target-host",
  "providers.removeCustomPath": "target-host",
  "providers.removePackVersion": "target-host",
  "providers.setApiKey": "target-host",
  "providers.settleApiKeyChange": "target-host",
  "providers.setAutoJudge": "target-host",
  "providers.setEnabled": "target-host",
  "providers.setEnvOverride": "target-host",
  "providers.setModelProviderHidden": "target-host",
  "providers.claudeAgentLaunch.get": "target-host",
  "providers.claudeAgentLaunch.set": "target-host",
  "providers.claudeArtifacts.get": "target-host",
  "providers.claudeArtifacts.set": "target-host",
  "providers.setNativeMemory": "target-host",
  "providers.setNativeSubagents": "target-host",
  "providers.setPackPolicy": "target-host",
  "providers.createKiroProfile": "target-host",
  "providers.setProfileApiKey": "target-host",
  "providers.setProfileEnabled": "target-host",
  "providers.signOutProfile": "target-host",
  "providers.setSelection": "target-host",
  "providers.settingsFile.reset": "target-host",
  "providers.settingsFile.resetProvider": "target-host",
  "providers.settingsFile.status": "target-host",
  "providers.startLogin": "target-host",
  "providers.startTerminalLogin": "target-host",
  "providers.submitLoginCode": "target-host",
  "providers.touchLogin": "target-host",
  "providers.usePackVersion": "target-host",
  "resources.kill": "target-host",
  "resources.listLocalServers": "target-host",
  "sandboxSetup.recordTaskStarted": "target-host",
  "sessionImport.status": "target-host",
  "simulator.action": "target-host",
  "simulator.catalog.read": "addressed-peer",
  "simulator.close": "target-host",
  "simulator.detail": "target-host",
  "simulator.instances": "target-host",
  "simulator.list": "target-host",
  "simulator.open": "target-host",
  "simulator.powerOff": "target-host",
  "simulator.removeTools": "target-host",
  "simulator.screenshot": "target-host",
  "simulator.setKeepRunning": "target-host",
  "simulator.shutdown": "target-host",
  "simulator.status": "target-host",
  "snapshots.clearLocalSnapshots": "target-host",
  "snapshots.getLocalStorageSize": "target-host",
  "snapshots.readSnapshotDiff": "target-host",
  "speech.ensureModel": "selected-host",
  "speech.getModelStatus": "selected-host",
  "terminal.create": "target-host",
  "terminal.kill": "target-host",
  "terminal.list": "target-host",
  "terminal.plain.close": "target-host",
  "terminal.plain.create": "target-host",
  "terminal.plain.ensureRunning": "target-host",
  "terminal.plain.importLegacy": "target-host",
  "terminal.plain.list": "target-host",
  "terminal.plain.rename": "target-host",
  "terminal.readOutput": "target-host",
  "terminal.rename": "target-host",
  "workspace.browseFolders": "target-host",
  "workspace.mentionFiles": "target-host",
  "workspace.mentionFolders": "target-host",
  "workspace.mentionGitBranches": "target-host",
  "workspace.mentionGitCommits": "target-host",
  "workspace.mentionGitRoot": "target-host",
  "workspace.mentionWorktrees": "target-host",
  "workspace.prepareFolders": "target-host",
  "workspace.readFile": "target-host",
  "workspace.resolvePathsByRepoIdentifiers": "target-host",
  "workspace.searchPaths": "target-host",
  "workspace.searchText": "target-host",
  "workspace.writeFile": "target-host",
  "workspaceBinding.removeEntry": "target-host",
  "worktree.create": "target-host",
  "worktree.createPaths": "target-host",
  "worktree.delete": "target-host",
  "worktree.getAutoCleanupPolicy": "target-host",
  "worktree.getAutoCleanupRun": "target-host",
  "worktree.getBinding": "target-host",
  "worktree.import": "target-host",
  "worktree.listAllForHost": "target-host",
  "worktree.listAutoCleanupRuns": "target-host",
  "worktree.listBindingsForEpic": "target-host",
  "worktree.listBranches": "target-host",
  "worktree.listByWorkspacePaths": "target-host",
  "worktree.listHolders": "target-host",
  "worktree.retrySetup": "target-host",
  "worktree.setAutoCleanupPolicy": "target-host",
  "worktree.setEntryMode": "target-host",
  "worktree.setRepoBranchPrefix": "target-host",
  "worktree.setRepoScripts": "target-host",
} as const satisfies {
  readonly [Method in ClientHostUnaryRpcMethod]: HostRpcRoute;
};

function rpcNamespaceOf(method: string): string {
  return method.slice(0, method.lastIndexOf("."));
}

/**
 * The `account-wide-stream` methods of each namespace. A reader of one asks on
 * every draw and store change, so the routes are not walked there.
 */
const STREAM_FAMILY_METHODS: ReadonlyMap<string, readonly string[]> =
  Object.entries(HOST_UNARY_RPC_ROUTES).reduce((families, [name, route]) => {
    if (route !== "account-wide-stream") return families;
    const family = rpcNamespaceOf(name);
    return families.set(family, [...(families.get(family) ?? []), name]);
  }, new Map<string, readonly string[]>());

export const HOST_STREAM_RPC_ROUTES = {
  "agent.activity.subscribe": "target-host",
  "artifact.subscribe": "addressed-peer",
  "browser.screencast": "target-host",
  "browser.sessions": "target-host",
  "canvas.subscribe": "addressed-peer",
  "chat.draftPrestart.subscribe": "target-host",
  "chat.serving.subscribe": "pool-only",
  "chat.subscribe": "target-host-live-pool-at-rest",
  // The doorbell of the host that answered a read, never another: its
  // `recovered` re-asks only that host's own failed reads.
  "cloud.recovered.subscribe": "target-host",
  "drafts.subscribe": "target-host",
  "drafts.subscribeChanges": "pool-only",
  "epic.communicationGraph.subscribe": "target-host",
  "epic.create.subscribe": "target-host",
  "epic.index.exportSelection": "addressed-peer",
  "epic.index.subscribe": "addressed-peer",
  "epic.state.subscribe": "addressed-peer",
  "epic.status.subscribe": "addressed-peer",
  "epic.subscribe": "target-host",
  // The environment arm: a team environment's own rows in one task, for a
  // member of it. Only the server pool serves them; the app composes them
  // with the viewer's own rows.
  "environment.chats.subscribe": "pool-only",
  "environment.communicationGraph.subscribe": "pool-only",
  "environment.plainTerminals.subscribe": "pool-only",
  "git.streamFileAsset": "target-host",
  "git.subscribeStatus": "target-host",
  "host.browserPreparation.subscribe": "target-host",
  "host.chatRecords.subscribe": "target-host",
  "host.communicationGraph.subscribe": "addressed-peer",
  "host.catalog.subscribe": "addressed-peer",
  "host.hostInventory.subscribe": "target-host",
  "host.notifications.cloudFeed.subscribe": "account-wide",
  "host.notifications.feed.subscribe": "target-host",
  "host.notifications.subscribe": "target-host",
  "host.sandbox.egress.subscribe": "target-host",
  "host.tunnel.open": "target-host",
  "loopbackTunnel.openForSession": "target-host",
  "managedCommand.subscribeOutput": "target-host",
  "migration.run": "target-host",
  "nativeCapture.open": "target-host",
  "notifications.subscribe": "target-host",
  "organization.subscribe": "account-wide",
  "pageEgress.openForSession": "target-host",
  "pr.subscribeDetail": "target-host",
  "pr.subscribeListForEpic": "target-host",
  "providers.changed": "target-host",
  "providers.mcpRemoteLogin": "target-host",
  "resources.subscribe": "target-host",
  "sandboxSetup.subscribe": "target-host",
  "sessionImport.run": "target-host",
  "sessionImport.scan": "target-host",
  "simulator.sessions": "target-host",
  "simulator.stream": "target-host",
  "speech.dictate": "selected-host",
  "terminal.plain.subscribeList": "target-host",
  "terminal.subscribe": "target-host",
  "workspace.streamAsset": "target-host",
  "workspace.subscribeFileList": "target-host",
  "worktree.changed": "target-host",
  "worktree.deleteBatchByPath": "target-host",
  "worktree.deleteByPath": "target-host",
} as const satisfies { readonly [Method in HostStreamRpcMethod]: HostRpcRoute };

const ROUTE_BY_METHOD: ReadonlyMap<string, HostRpcRoute> = new Map<
  string,
  HostRpcRoute
>([
  ...Object.entries(HOST_UNARY_RPC_ROUTES),
  ...Object.entries(HOST_STREAM_RPC_ROUTES),
]);
