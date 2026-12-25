import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  readAddressServingHost,
  useAddressServingHost,
} from "@/lib/chats/address-open-serving";
import { useChatTileSurfaceRevision } from "@/lib/chats/chat-tile-surface-owner";
import {
  hasUnprovenChatOccupant,
  conflictingChatOpenNotice,
  openAgreesWithHeldExpectation,
  readChatOpenExpectation,
  useHeldChatOpenExpectation,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import {
  isTransientHostRpcFailure,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  AGENT_NOT_IDENTIFIED_NOTICE,
  agentChatUnanswered,
  decideAgentOpen,
  listedAgentMatchIn,
  type AgentOpenVerdict,
  type ListedAgentMatch,
} from "@/components/chat/located-agent-open";
import {
  AGENT_MATCH_UNAVAILABLE_NOTICE,
  AGENT_TARGET_CHANGED_NOTICE,
  AGENT_LOOKUP_UNAVAILABLE_NOTICE,
  AGENT_LOOKUP_NEEDS_COMPUTER_NOTICE,
  AGENT_LOOKUP_UNSUPPORTED_NOTICE,
  AGENT_NOT_LISTED_NOTICE,
} from "@/lib/chats/address-open-notices";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useSharedSessionAttempt } from "@/lib/host/use-durable-stream-transport";
import {
  useHostMethodSupport,
  useHostMethodSupportReader,
  useNegotiatedStreamMethodVersion,
} from "@/hooks/host/use-host-supports-method";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useRequestChatRead } from "@/hooks/chats/use-read-chats-by-id";
import type { ChatLookupVerdict } from "@/lib/chats/ensure-chats-held";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  agentArtifactRecordBudget,
  agentOpenTaskServed,
  holdAgentArtifactRecord,
  type AgentArtifactRecordBudget,
} from "@/components/chat/agent-artifact-record-hold";
import type { ResolveAgentReferenceResponse } from "@traycer/protocol/host/agent/reference";
import { openTileHit } from "@/lib/canvas/tile-open/resolve-tile-open";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { toastFromHostError } from "@/lib/host-error-toast";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useEpicCanvasStore,
  type CanvasTiles,
} from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import { useStableValue } from "@/hooks/ui/use-stable-value";

const METHOD = "agent.resolveReference";

/** The tile a focus request by public id opens, by its address. */
export interface AgentFocusTarget {
  readonly id: string;
  readonly type: "chat";
  readonly name: string;
  readonly hostId: string;
}

export type AgentFocusRequest =
  /** The route names no agent by public id. */
  | { readonly kind: "none" }
  /**
   * Not answered yet. `asking` is whether the question is out: until it can be
   * asked (the method unknown on this host, no cloud verdict yet) nothing is
   * known to be coming, so a landing does not wait for it.
   */
  | { readonly kind: "pending"; readonly asking: boolean }
  | {
      readonly kind: "open";
      readonly target: AgentFocusTarget;
      /**
       * What the chat tile tells the serving host. `null` for a listed agent
       * whose tile is already open, which is focused as it is.
       */
      readonly expected: ChatOpenExpectation | null;
      /** The text the expectation was asked by, filed with it. */
      readonly askedText: string;
      /** The owner the answer verified; the opened tile is not tagged with it. */
      readonly ownerUserId: string;
      readonly viewerUserId: string;
      /** The public id the answer stated. */
      readonly publicId: string | null;
      readonly existingInstanceId?: string;
      readonly heldToken?: string;
      readonly joinConnection?: true;
    }
  /** Answered, and it opens nothing here; the person has been told why. */
  | {
      readonly kind: "refused";
      readonly holdsLanding?: true;
      /**
       * Refused for want of the answered chat, which the request's one read by
       * id did not find: a return to the request reads it again.
       */
      readonly readsOnReturn?: true;
    };

interface AgentFocusRequestKey {
  readonly epicId: string;
  readonly tabId: string;
  readonly publicId: string;
  readonly focusedAt: number | undefined;
}

type PendingFocusRequest = Extract<AgentFocusRequest, { kind: "pending" }>;

const NONE: AgentFocusRequest = { kind: "none" };
const ASKING: PendingFocusRequest = { kind: "pending", asking: true };
/**
 * Asking, for an open that files an expectation whose serving peer has stated
 * no line yet: the one verdict that starts an attach attempt on that peer.
 */
const AWAITING_LINE: PendingFocusRequest = { kind: "pending", asking: true };
const FOCUS_CHAT_NOT_LISTED = {
  kind: "refused",
  notice: AGENT_NOT_LISTED_NOTICE,
} as const;
const FOCUS_CHAT_UNAVAILABLE = {
  kind: "refused",
  notice: AGENT_MATCH_UNAVAILABLE_NOTICE,
} as const;

function unavailableFocusVerdict(
  listed: ListedAgentMatch,
): Extract<Verdict, { kind: "refused" }> {
  return listed === "absent" ? FOCUS_CHAT_NOT_LISTED : FOCUS_CHAT_UNAVAILABLE;
}
const NOT_ASKING: PendingFocusRequest = { kind: "pending", asking: false };
const REFUSED: AgentFocusRequest = { kind: "refused" };
const REFUSED_ON_CHAT_READ: AgentFocusRequest = {
  kind: "refused",
  readsOnReturn: true,
};
const REFUSED_WITH_LANDING_HELD: AgentFocusRequest = {
  kind: "refused",
  holdsLanding: true,
};

/** An answer that opens, as the route acts on it. */
export type AgentFocusOpen = Extract<AgentFocusRequest, { kind: "open" }>;

/** Checks whether this viewer can still use the account's focus answer. */
export function canSpendAgentFocusAnswer(viewerUserId: string): boolean {
  const auth = useAuthStore.getState();
  return (
    viewerUserId.length > 0 &&
    auth.contextMetadata?.userId === viewerUserId &&
    authorizesCloudCapability(auth.status)
  );
}

/**
 * Each mounted request's standing, published by the component that asks
 * ({@link AgentFocusRequestEffects}) and read by the route's focus sync. Split
 * so the sync itself asks nothing: a route without a public id reads `none`
 * and touches no query.
 */
const published = new Map<string, AgentFocusRequest>();
const appliedRequests = new Set<string>();
/**
 * The match each request's wait for its task's index lane latched: `pending`
 * once its one budget ran out with the record unanswered, `collides` once the
 * lane answered a live artifact at the chat id. It stands until the request,
 * renewed by the person's return, refuses on its lookup as it can be asked
 * now and on an answered record ({@link publishesUnderLatch}); an open the
 * renewal decides is placed under it.
 */
const latchedMatches = new Map<string, "pending" | "collides">();
/** Latched requests the person returned to, whose wait asks again under the latch. */
const renewedLatches = new Set<string>();
/**
 * Renewed latches whose request decided an open: the route reads and places
 * it on the record as it is then, while the latch keeps the landing held.
 */
const renewedOpens = new Set<string>();
/** The refusal notice each request last said, until it stands otherwise. */
const saidRefusals = new Map<string, string>();
/** How many times each request was returned to: each return asks afresh. */
const requestReturns = new Map<string, number>();
const listeners = new Set<() => void>();

function keyOf(key: AgentFocusRequestKey): string {
  return [key.epicId, key.tabId, key.publicId, key.focusedAt ?? ""].join(
    "\u0000",
  );
}

function publish(key: string, request: AgentFocusRequest | null): void {
  if ((published.get(key) ?? null) === request) return;
  if (request === null) published.delete(key);
  else published.set(key, request);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * A completed route request keeps its answer when the tile it just opened
 * has not mounted yet, and a retired one keeps it unplaced; either holds
 * nothing for its wait. Returning to the request releases it to decide again
 * ({@link returnToAgentFocusRequest}).
 */
export function markAgentFocusRequestApplied(
  request: AgentFocusRequestKey | null,
): void {
  if (request === null) return;
  const key = keyOf(request);
  if (appliedRequests.has(key)) return;
  appliedRequests.add(key);
  for (const listener of listeners) listener();
}

/**
 * The person came back to the request: it decides again, its wait with a new
 * budget. A match its wait latched stands, the landing held, until the
 * request decides on its current lookup and an answered record
 * ({@link publishesUnderLatch}): a refusal then ends the latch, and a refusal
 * said on it may be said again; an open is placed with the landing still
 * held. A wait that runs out or meets a live artifact latches again. Called
 * once per return.
 *
 * An applied request decides nothing more, so a renewed open it kept no
 * longer stands on current facts: the return withdraws it before the route
 * reads it, and the request places only an open it decides again.
 */
export function returnToAgentFocusRequest(
  request: AgentFocusRequestKey | null,
): void {
  if (request === null) return;
  const key = keyOf(request);
  requestReturns.set(key, (requestReturns.get(key) ?? 0) + 1);
  if (appliedRequests.delete(key) && renewedOpens.delete(key)) {
    publish(key, REFUSED_WITH_LANDING_HELD);
  }
  if (latchedMatches.has(key)) renewedLatches.add(key);
  for (const listener of listeners) listener();
}

/**
 * Whether the request publishes `standing`, given its latch. Under a latch
 * only the refusal on the latched match is published and said: what the
 * lookup does meanwhile (no longer asked, unsupported, failed) is neither
 * said again nor left for the landing to read once the latch goes. A wait a
 * return renewed publishes once it decides an open or a refusal and
 * `renewalDecided` holds. A refusal ends the latch in the same step, so the
 * route never reads an older standing in between. An open keeps it until the
 * open is placed: the route places it on the record as it is then, and a
 * decision that stops standing withdraws it, the landing held, while the wait
 * goes on. A pending standing, the serving line's included, keeps the latch:
 * what it waits on can still turn.
 */
function publishesUnderLatch(
  key: string,
  standing: Verdict,
  renewalDecided: () => boolean,
): boolean {
  if (!latchedMatches.has(key)) return true;
  if (!renewedLatches.has(key)) {
    return standing.kind === "refused" && standing.holdsLanding === true;
  }
  if (standing.kind === "pending" || !renewalDecided()) {
    if (renewedOpens.delete(key)) publish(key, REFUSED_WITH_LANDING_HELD);
    return false;
  }
  if (standing.kind === "open") renewedOpens.add(key);
  else endRecordWait(key, null);
  return true;
}

/**
 * Ends a request's wait on its match: latched `pending` or `collides`, or
 * `null` once a wait renewed under its latch is decided.
 */
function endRecordWait(
  key: string,
  match: "pending" | "collides" | null,
): void {
  renewedLatches.delete(key);
  renewedOpens.delete(key);
  if (match !== null) latchedMatches.set(key, match);
  else if (latchedMatches.delete(key)) saidRefusals.delete(key);
  for (const listener of listeners) listener();
}

/**
 * The match the request's wait latched, `null` while none is or a renewed
 * request's open stands. Read at the moment of each check, so an open answer
 * published before the latch places nothing from then on, whatever the route
 * read before; a renewed open is placed on the record as it is then.
 */
export function latchedAgentFocusMatch(
  request: AgentFocusRequestKey | null,
): ListedAgentMatch | null {
  if (request === null) return null;
  const key = keyOf(request);
  return renewedOpens.has(key) ? null : (latchedMatches.get(key) ?? null);
}

export function agentFocusRefusalNoticeId(
  request: AgentFocusRequestKey | null,
): string | undefined {
  return request === null ? undefined : `agent-focus-refused:${keyOf(request)}`;
}

/**
 * The standing of the route's request by public id, if it carries one. Before
 * the asking component has published, the request reads as asking: it is
 * mounted in the same commit and corrects that from its first effect, which
 * runs before this tab's own effects.
 */
function useAgentFocusRequest(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly publicId: string | undefined;
  readonly focusedAt: number | undefined;
}): AgentFocusRequest {
  const { epicId, tabId, publicId, focusedAt } = input;
  const key =
    publicId === undefined
      ? null
      : keyOf({ epicId, tabId, publicId, focusedAt });
  return useSyncExternalStore(subscribe, () => routeStandingOf(key));
}

/**
 * A request whose wait latched its match refuses and holds the landing until
 * the latch goes ({@link publishesUnderLatch}) or the request changes: a
 * lookup that can no longer be asked, is unsupported or fails must not let
 * the landing open the chat it refused. A renewed request's open is read
 * while it stands, and the landing waits on it as on any open.
 */
function routeStandingOf(key: string | null): AgentFocusRequest {
  if (key === null) return NONE;
  if (latchedMatches.has(key) && !renewedOpens.has(key)) {
    return REFUSED_WITH_LANDING_HELD;
  }
  return published.get(key) ?? ASKING;
}

/** The route's explicit focus request, in either form, as the focus sync reads it. */
export interface RouteFocusRequest {
  /** The address a public-id request was answered with; `null` otherwise. */
  readonly agentTarget: AgentFocusTarget | null;
  /**
   * The answer that opens it. One with no expectation was decided as landing
   * on a tile already open in this tab: on this path that is the only open
   * answer without one, since a peer below the expectation's line is not
   * checked.
   */
  readonly agentAnswer: AgentFocusOpen | null;
  /** The id the request opens: the bare id, or the answered agent's chat id. */
  readonly requestedArtifactId: string | undefined;
  /** Names the focus request carried by the URL throughout the visit. */
  readonly routeRequestId: string | undefined;
  /** Names the request while it can still affect landing. */
  readonly requestKeyId: string | undefined;
  /**
   * The active tab is the requested one. For a public id that is an ADDRESS:
   * the same chat id can be another owner's or another host's, so the active
   * tab's host is compared as well.
   */
  readonly activeSatisfiesRequest: boolean;
  /**
   * A public-id question is out. The landing waits for it, so the task does
   * not open something else first; one that cannot be asked yet does not,
   * since nothing is known to be coming.
   */
  readonly asking: boolean;
  /** An unproved occupant blocks this request until the canvas or its proof changes. */
  readonly holdsLanding: boolean;
  /**
   * The request is refused and leaves the landing to the task, but a return to
   * it reads its chat by id again.
   */
  readonly readsOnReturn: boolean;
}

/**
 * The route's explicit request: a bare id (`focusArtifactId`), which keeps
 * today's behaviour and wins when both are present, or an agent's public id,
 * which this task asks about itself ({@link AgentFocusRequestEffects}).
 */
export function useRouteFocusRequest(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly focusArtifactId: string | undefined;
  readonly focusAgentPublicId: string | undefined;
  readonly focusedAt: number | undefined;
  readonly activeArtifactId: string | null;
  readonly activeArtifactRef: EpicCanvasTileRef | null;
  /**
   * The host a bound optional request's chat must be on (a review decision's
   * terminal sender), or `null`. A same-id tile of another host, or one that
   * is not a chat, then does not answer it.
   */
  readonly boundHostId: string | null;
}): RouteFocusRequest {
  const publicId =
    input.focusArtifactId === undefined ? input.focusAgentPublicId : undefined;
  const agentFocus = useAgentFocusRequest({
    epicId: input.epicId,
    tabId: input.tabId,
    publicId,
    focusedAt: input.focusedAt,
  });
  const routeRequestId =
    publicId === undefined ? input.focusArtifactId : `agent:${publicId}`;
  return describeRouteFocusRequest(input, agentFocus, routeRequestId);
}

function describeRouteFocusRequest(
  input: {
    readonly focusArtifactId: string | undefined;
    readonly activeArtifactId: string | null;
    readonly activeArtifactRef: EpicCanvasTileRef | null;
    readonly boundHostId: string | null;
  },
  agentFocus: AgentFocusRequest,
  routeRequestId: string | undefined,
): RouteFocusRequest {
  const agentAnswer = agentFocus.kind === "open" ? agentFocus : null;
  const agentTarget = agentAnswer?.target ?? null;
  const requestedArtifactId = input.focusArtifactId ?? agentTarget?.id;
  const holdsLanding =
    agentFocus.kind === "refused" && agentFocus.holdsLanding === true;
  const agentRequestLive =
    agentFocus.kind !== "none" &&
    (agentFocus.kind !== "refused" || holdsLanding);
  return {
    agentTarget,
    agentAnswer,
    requestedArtifactId,
    routeRequestId,
    requestKeyId: agentRequestLive ? routeRequestId : input.focusArtifactId,
    activeSatisfiesRequest:
      requestedArtifactId !== undefined &&
      input.activeArtifactId === requestedArtifactId &&
      activeTileOnRequestedHost(
        input.activeArtifactRef,
        agentTarget?.hostId ?? null,
        input.boundHostId,
      ),
    asking: agentFocus.kind === "pending" && agentFocus.asking,
    holdsLanding,
    readsOnReturn:
      agentFocus.kind === "refused" && agentFocus.readsOnReturn === true,
  };
}

/**
 * Whether the active tile is on the host the request names: an agent's answer
 * names the address's host; a bound optional request names its chat's host,
 * which only a chat tile there answers. Neither: any host.
 */
function activeTileOnRequestedHost(
  activeRef: EpicCanvasTileRef | null,
  answeredHostId: string | null,
  boundHostId: string | null,
): boolean {
  if (answeredHostId !== null && activeRef?.hostId !== answeredHostId) {
    return false;
  }
  return (
    boundHostId === null ||
    (activeRef?.type === "chat" && activeRef.hostId === boundHostId)
  );
}

type Verdict =
  | Exclude<AgentFocusRequest, { kind: "refused" } | { kind: "none" }>
  | {
      readonly kind: "refused";
      readonly notice: string;
      readonly holdsLanding?: true;
      readonly readsOnReturn?: true;
      /** The notice offers "Connect a computer". */
      readonly connectComputer?: true;
    }
  | { readonly kind: "fault"; readonly error: HostRpcError };

function isRefusal(
  verdict: Verdict,
): verdict is Extract<Verdict, { kind: "refused" } | { kind: "fault" }> {
  return verdict.kind === "refused" || verdict.kind === "fault";
}

/** Whether two verdicts are the same refusal, with the same notice, offer and standing. */
function sameRefusal(held: Verdict, next: Verdict): boolean {
  return (
    held.kind === "refused" &&
    next.kind === "refused" &&
    held.notice === next.notice &&
    held.holdsLanding === next.holdsLanding &&
    held.readsOnReturn === next.readsOnReturn &&
    held.connectComputer === next.connectComputer
  );
}

type AnsweredPlacement =
  | "places"
  | "held-by-other-owner"
  | `reuses:${string}`
  | `unproven:${string}`;

/**
 * How the route's open of the answered chat would land in this request's tab:
 * on a tile already open, on nothing (another owner's tile holds the address
 * in any tab of the task), or as a new tile.
 */
function answeredPlacementIn(
  state: CanvasTiles,
  tab: { readonly epicId: string; readonly tabId: string },
  answered: {
    readonly chatId: string | null;
    readonly hostId: string | null;
    readonly ownerUserId: string | null;
  },
): AnsweredPlacement {
  const { chatId, hostId, ownerUserId } = answered;
  if (chatId === null || hostId === null || ownerUserId === null) {
    return "places";
  }
  const probe = {
    node: { id: chatId, type: "chat" as const, hostId },
    dedupe: true,
    modifiers: null,
    addressOwnerUserId: ownerUserId,
  };
  const canvas = state.canvasByTabId[tab.tabId];
  const hit =
    state.openTabOrder.includes(tab.tabId) && canvas !== undefined
      ? openTileHit(probe, canvas)
      : null;
  if (
    hasUnprovenChatOccupant(
      state,
      { epicId: tab.epicId, chatId, hostId },
      ownerUserId,
    )
  ) {
    return hit === null ? "held-by-other-owner" : `unproven:${hit.instanceId}`;
  }
  return hit === null ? "places" : `reuses:${hit.instanceId}`;
}

/** The tile an answered placement lands on, and whether another owner holds its address. */
function answeredPlacementFacts(placement: AnsweredPlacement): {
  readonly existingInstanceId: string | null;
  readonly answeredHeldByOtherOwner: boolean;
} {
  return {
    existingInstanceId: placement.includes(":")
      ? placement.slice(placement.indexOf(":") + 1)
      : null,
    answeredHeldByOtherOwner:
      placement === "held-by-other-owner" || placement.startsWith("unproven:"),
  };
}
/** Every fact outside the answer a focus request's verdict is decided on. */
interface FocusVerdictFacts {
  readonly support: boolean | null;
  /** The peer asked to look the agent up is Traycer cloud. */
  readonly lookupPeerIsPool: boolean;
  readonly listed: ListedAgentMatch;
  /**
   * The request's wait for its task's index lane latched `listed`: it ran out
   * while the match was `pending`, which is not checked, or the lane answered
   * a live artifact at the chat id.
   */
  readonly listedLatched: boolean;
  /** The task's index lane has not said whether an artifact holds the chat id. */
  readonly recordPending: boolean;
  /**
   * What the request's one read by id of the answered chat settled, asked
   * once `listed` was `pending`; `null` while it is out, or with no read.
   */
  readonly chatRead: ChatLookupVerdict | null;
  readonly answeredPlacement: AnsweredPlacement;
  readonly heldExpectation: ChatOpenExpectationEntry | null;
  readonly servingUnserved: boolean;
  readonly servingPeerIsPool: boolean;
  readonly servingVersion: SchemaVersion | null;
}

const LOOKUP_NEEDS_COMPUTER: Verdict = {
  kind: "refused",
  notice: AGENT_LOOKUP_NEEDS_COMPUTER_NOTICE,
  connectComputer: true,
};

/** A focus request's verdict, from its answer and the facts it stands on. */
function decideFocusVerdict(input: {
  readonly answer: {
    readonly isEnabled: boolean;
    readonly error: HostRpcError | null;
    readonly result: ResolveAgentReferenceResponse["result"] | undefined;
  };
  readonly epicId: string;
  readonly publicId: string;
  readonly facts: FocusVerdictFacts;
  readonly viewerUserId: string;
}): Verdict {
  const { answer, epicId, publicId, facts } = input;
  // A peer whose handshake states no resolver cannot check the agent. One
  // not known yet waits for its handshake. Traycer cloud refusing it (no
  // resolver, or refused before sending) is not an old computer: a computer
  // can look the agent up.
  if (facts.support === false) {
    return facts.lookupPeerIsPool
      ? LOOKUP_NEEDS_COMPUTER
      : { kind: "refused", notice: AGENT_LOOKUP_UNSUPPORTED_NOTICE };
  }
  // An answer or error kept from a query that can no longer run does not
  // count: the observer's own effective state, which also turns off when
  // the host stops being ready or the client goes, not only the flag asked.
  if (!answer.isEnabled) return NOT_ASKING;
  if (answer.error !== null) {
    const error = answer.error;
    if (
      error.code === "AGENT_REFERENCE_UNCHECKED" ||
      isTransientHostRpcFailure(error)
    ) {
      return { kind: "refused", notice: AGENT_LOOKUP_UNAVAILABLE_NOTICE };
    }
    if (facts.lookupPeerIsPool && isUnservedMethodCode(error.code)) {
      return LOOKUP_NEEDS_COMPUTER;
    }
    return { kind: "fault", error };
  }
  if (answer.result === undefined) return ASKING;
  if (answer.result.match === "none") {
    return { kind: "refused", notice: AGENT_MATCH_UNAVAILABLE_NOTICE };
  }
  const { agent } = answer.result;
  // The request names the public id the click proved. An answer for any
  // other agent - one this task's list knows the text as a storage id of, or
  // one whose public id changed - opens nothing, focuses nothing and files
  // no expectation.
  if (agent.publicId === null) {
    return { kind: "refused", notice: AGENT_MATCH_UNAVAILABLE_NOTICE };
  }
  if (!answersFocusRequest(agent, epicId, publicId)) {
    return { kind: "refused", notice: AGENT_TARGET_CHANGED_NOTICE };
  }
  if (awaitsListedMatch(facts)) return ASKING;
  return withRefusalStanding(
    decideFocusOpen({
      agent,
      askedText: publicId,
      epicId,
      viewerUserId: input.viewerUserId,
      listed: listedAfterRead(facts),
      ...answeredPlacementFacts(facts.answeredPlacement),
      heldExpectation: facts.heldExpectation,
      servingUnserved: facts.servingUnserved,
      servingPeerIsPool: facts.servingPeerIsPool,
      servingVersion: facts.servingVersion,
    }),
    facts,
  );
}

/** Whether the lane has yet to answer, or the request's one read by id is out. */
function awaitsListedMatch(facts: FocusVerdictFacts): boolean {
  return (
    facts.listed === "pending" &&
    !facts.listedLatched &&
    (facts.recordPending || facts.chatRead === null)
  );
}

/**
 * The match the request opens on once its read by id has settled: a read
 * that failed or found no chat leaves it `pending`, which is not checked, for
 * the rest of the request, even once the chat lands. A match the lane's wait
 * latched stands as it is.
 */
function listedAfterRead(facts: FocusVerdictFacts): ListedAgentMatch {
  return chatReadFoundNone(facts) ? "pending" : facts.listed;
}

/** Whether the request stands on a read by id that failed or found no chat. */
function chatReadFoundNone(facts: FocusVerdictFacts): boolean {
  return (
    !facts.listedLatched &&
    (facts.chatRead === "failed" || facts.chatRead === "notChat")
  );
}

/**
 * Marks what a refusal leaves standing. One decided on the request's latched
 * match holds the landing: under the latch it is the one standing the request
 * publishes and says ({@link publishesUnderLatch}). One decided on a read by
 * id that found no chat is asked again when the person returns to it.
 */
function withRefusalStanding(
  verdict: Verdict,
  facts: FocusVerdictFacts,
): Verdict {
  if (verdict.kind !== "refused") return verdict;
  if (facts.listedLatched) return { ...verdict, holdsLanding: true };
  return chatReadFoundNone(facts)
    ? { ...verdict, readsOnReturn: true }
    : verdict;
}

/** The standing a refusal publishes. */
function refusedStanding(
  verdict: Extract<Verdict, { kind: "refused" }>,
): AgentFocusRequest {
  if (verdict.holdsLanding === true) return REFUSED_WITH_LANDING_HELD;
  return verdict.readsOnReturn === true ? REFUSED_ON_CHAT_READ : REFUSED;
}

const NO_ANSWERED_CHAT: ChatServingKey = { hostId: "", epicId: "", chatId: "" };

/**
 * The host that answers for the answered chat, or `null` while none does, and
 * the `chat.subscribe` line that its handshake recorded.
 */
function useAnsweredServingLine(input: {
  readonly answered: ChatServingKey | null;
  readonly answeredOwnerUserId: string | null;
  readonly sessionHostId: string | null;
}): {
  readonly servingHostId: string | null;
  readonly servingVersion: SchemaVersion | null;
  readonly readServingHostNow: () => string | null;
} {
  const { answered, answeredOwnerUserId, sessionHostId } = input;
  const handle = useOpenEpicHandle();
  const directory = useHostBinding()?.directory ?? null;
  const witness = use(ChatServingWitnessContext);
  const listHostId = getEpicSessionHandleHostId(handle) ?? sessionHostId;
  const answeringHostId = useAddressServingHost({
    chat: answered ?? NO_ANSWERED_CHAT,
    ownerUserId: answeredOwnerUserId,
    listedStore: handle.store,
    listHostId,
  });
  const servingHostId = answered === null ? null : answeringHostId;
  const servingVersion = useNegotiatedStreamMethodVersion(
    servingHostId,
    "chat.subscribe",
  );
  const readServingHostNow = useCallback(
    (): string | null =>
      answered === null || answeredOwnerUserId === null
        ? null
        : readAddressServingHost({
            chat: answered,
            ownerUserId: answeredOwnerUserId,
            facts: {
              listedStore: handle.store,
              listHostId: getEpicSessionHandleHostId(handle) ?? sessionHostId,
              witness,
            },
            directory,
          }),
    [answered, answeredOwnerUserId, witness, directory, handle, sessionHostId],
  );
  return { servingHostId, servingVersion, readServingHostNow };
}

/**
 * Whether one attach attempt on the serving peer's shared session has ended
 * since its line was found missing. That attempt's handshake records the
 * peer's line, so a line still missing after it is one the peer does not
 * state. Keyed by the request and the peer: an attempt for another request or
 * another peer does not count for this one.
 */
function useServingLineAttemptSettled(input: {
  readonly awaiting: boolean;
  readonly servingHostId: string | null;
  readonly requestKey: string;
}): (hostId: string | null) => boolean {
  const { awaiting, servingHostId, requestKey } = input;
  const settleSharedSessionAttempt = useSharedSessionAttempt();
  const attemptKey = `${requestKey}\u0000${servingHostId ?? ""}`;
  const [settledKey, setSettledKey] = useState<string | null>(null);
  useEffect(() => {
    if (!awaiting || servingHostId === null) return;
    const attempt = new AbortController();
    void settleSharedSessionAttempt(servingHostId, attempt.signal).then(() => {
      if (!attempt.signal.aborted) setSettledKey(attemptKey);
    });
    return () => {
      attempt.abort();
    };
  }, [awaiting, servingHostId, attemptKey, settleSharedSessionAttempt]);
  return useCallback(
    (hostId: string | null) =>
      hostId !== null && settledKey === `${requestKey}\u0000${hostId}`,
    [settledKey, requestKey],
  );
}

interface FocusOpenInput {
  readonly agent: ReferencedAgent;
  readonly askedText: string;
  readonly epicId: string;
  readonly viewerUserId: string;
  readonly listed: ListedAgentMatch;
  readonly existingInstanceId: string | null;
  readonly answeredHeldByOtherOwner: boolean;
  readonly heldExpectation: ChatOpenExpectationEntry | null;
  /**
   * No host answers for the chat now, or the one that does states no
   * `chat.subscribe` line.
   */
  readonly servingUnserved: boolean;
  readonly servingPeerIsPool: boolean;
  readonly servingVersion: SchemaVersion | null;
}

/**
 * The open a focus request's answer earns, once the answer names an agent of
 * this task by the requested public id. Only an open that files an
 * expectation depends on the serving peer's line, so only it waits for that
 * line.
 */
function decideFocusOpen(input: FocusOpenInput): Verdict {
  const { agent, heldExpectation } = input;
  const decideAt = (
    servingChatSubscribeVersion: SchemaVersion | null,
  ): AgentOpenVerdict =>
    decideAgentOpen({
      agent,
      source: "host",
      legacyWinner: false,
      openTask: {
        epicId: input.epicId,
        matchFor: () => input.listed,
        opensOntoOpenTile: () => input.existingInstanceId !== null,
        heldByOtherOwner: () => input.answeredHeldByOtherOwner,
        heldExpectation: () =>
          heldExpectation === null
            ? null
            : { ...heldExpectation.expected, token: heldExpectation.token },
      },
      servingChatSubscribeVersion,
    });
  const unlined = decideAt(null);
  const needsLine =
    !input.servingPeerIsPool &&
    unlined.kind === "open-here" &&
    unlined.expected !== null;
  const settled = !needsLine || input.servingVersion !== null;
  const decided =
    needsLine && settled ? decideAt(input.servingVersion) : unlined;
  if (decided.kind === "not-checked" || input.servingUnserved) {
    const conflict = conflictingChatOpenNotice(
      useEpicCanvasStore.getState(),
      {
        epicId: input.epicId,
        chatId: agent.identity.chatId,
        hostId: agent.ownerHostId,
      },
      { ownerUserId: agent.identity.ownerUserId, publicId: agent.publicId },
    );
    if (conflict !== undefined) return focusOpenRefusal(input, conflict);
    if (input.existingInstanceId === null && input.listed === "same") {
      return focusOpenAnswer(
        input,
        {
          expected: null,
          ...(heldExpectation === null
            ? {}
            : { heldToken: heldExpectation.token }),
        },
        true,
      );
    }
  }
  if (!settled) {
    if (input.servingUnserved) return unavailableFocusVerdict(input.listed);
    return AWAITING_LINE;
  }
  return focusAnswerVerdict(input, decided);
}

function focusAnswerVerdict(
  input: FocusOpenInput,
  decided: AgentOpenVerdict,
): Verdict {
  switch (decided.kind) {
    case "open-here":
      return focusOpenAnswer(input, decided, false);
    case "not-identified":
    case "open-elsewhere":
      return focusOpenRefusal(input, AGENT_NOT_IDENTIFIED_NOTICE);
    case "not-checked":
      return focusOpenRefusal(
        input,
        unavailableFocusVerdict(input.listed).notice,
      );
  }
}

function focusOpenAnswer(
  input: FocusOpenInput,
  decided: Pick<
    Extract<AgentOpenVerdict, { kind: "open-here" }>,
    "expected" | "focusOnly" | "heldToken"
  >,
  joinConnection: boolean,
): Verdict {
  const { agent, existingInstanceId } = input;
  return {
    kind: "open",
    target: {
      id: agent.identity.chatId,
      name: titleOrUntitled(agent.title, "chat"),
      hostId: agent.ownerHostId,
      type: "chat",
    },
    expected: decided.expected,
    ...(joinConnection ? { joinConnection: true } : {}),
    askedText: input.askedText,
    ownerUserId: agent.identity.ownerUserId,
    viewerUserId: input.viewerUserId,
    publicId: agent.publicId,
    ...(decided.focusOnly && existingInstanceId !== null
      ? { existingInstanceId }
      : {}),
    ...(decided.heldToken === undefined
      ? {}
      : { heldToken: decided.heldToken }),
  };
}

function focusOpenRefusal(input: FocusOpenInput, notice: string): Verdict {
  const { agent, answeredHeldByOtherOwner, heldExpectation } = input;
  const blocked =
    answeredHeldByOtherOwner ||
    !openAgreesWithHeldExpectation(heldExpectation?.expected ?? null, {
      ownerUserId: agent.identity.ownerUserId,
      publicId: agent.publicId,
    });
  return blocked
    ? { kind: "refused", notice, holdsLanding: true }
    : { kind: "refused", notice };
}

/** How many times the person has returned to the request `key` names. */
function useRequestReturns(key: string): number {
  return useSyncExternalStore(subscribe, () => requestReturns.get(key) ?? 0);
}

/**
 * While the task lists only unarchived chats, an answered chat it has no row
 * of may be archived: it is read by id, once per visit, a return to the
 * request being a visit of its own. What that read settled, `null` while it
 * is out or with no read.
 */
function useAnsweredChatRead(
  handle: OpenEpicStoreHandle,
  key: string,
  agent: ReferencedAgent | null,
): ChatLookupVerdict | null {
  const chatId = useStore(handle.store, (state) =>
    agent !== null && agentChatUnanswered(state, agent)
      ? agent.identity.chatId
      : null,
  );
  const visit = `${key}\u0000${String(useRequestReturns(key))}`;
  return useRequestChatRead(handle.store, visit, chatId, null);
}

/**
 * A focus request's wait for its task's index lane to say whether an
 * artifact holds the answered chat id. It holds the record until the route
 * has spent the request (`applied`), the request ends, or the wait latches
 * its match: `pending` when its budget runs out with the record pending, or
 * `collides` when the lane answers a live artifact at the chat id. From a
 * latch on nothing is held again, until the person returns to the request:
 * the wait then holds again under the latch while the request decides on the
 * record as it is now ({@link publishesUnderLatch}), and a wait that runs out
 * or meets a live artifact latches again. One
 * budget per ask of the request (each visit to `key`, and each return to
 * it), counted from its first hold and carried, with whether the record was
 * pending, across a handle replacement. An answer that cannot open for this
 * request holds nothing. Returns the latched match, `null` while none is or
 * a return renews the wait.
 */
function useAnsweredRecordWait(input: {
  readonly handle: OpenEpicStoreHandle;
  readonly key: string;
  readonly epicId: string;
  readonly publicId: string;
  readonly agent: ReferencedAgent | null;
  readonly applied: boolean;
}): ListedAgentMatch | null {
  const { handle, key, agent, applied } = input;
  const latched = useSyncExternalStore(
    subscribe,
    () => latchedMatches.get(key) ?? null,
  );
  const returns = useRequestReturns(key);
  const renewing = useSyncExternalStore(subscribe, () =>
    renewedLatches.has(key),
  );
  const budget = useRef<{
    readonly ask: string;
    readonly budget: AgentArtifactRecordBudget;
  } | null>(null);
  // The route moving off a request releases what it asked: coming back to it,
  // its returns count from none again, and its last visit's budget is spent.
  useEffect(
    () => () => {
      budget.current = null;
    },
    [key],
  );
  const chatId =
    !applied &&
    (latched === null || renewing) &&
    agent !== null &&
    answersFocusRequest(agent, input.epicId, input.publicId)
      ? agent.identity.chatId
      : null;
  useEffect(() => {
    if (chatId === null) return undefined;
    const ask = `${key}\u0000${String(returns)}`;
    if (budget.current?.ask !== ask) {
      budget.current = { ask, budget: agentArtifactRecordBudget() };
    }
    const ended = new AbortController();
    // A replaced handle ends its hold `lost`: the next handle takes the rest
    // of the budget when this effect runs again for it.
    const hold = holdAgentArtifactRecord(handle, chatId, {
      signal: ended.signal,
      budget: budget.current.budget,
      endsOnLive: true,
      onEnd: (end) => {
        if (end === "expired") endRecordWait(key, "pending");
        else if (end === "collided") endRecordWait(key, "collides");
      },
    });
    return () => {
      ended.abort();
      hold.release();
    };
  }, [chatId, handle, key, returns]);
  return renewing ? null : latched;
}

/** Whether `agent` is an agent of task `epicId` under the public id the request names. */
function answersFocusRequest(
  agent: ReferencedAgent,
  epicId: string,
  publicId: string,
): boolean {
  return (
    agent.publicId !== null &&
    agent.identity.taskId === epicId &&
    agent.publicId.toLowerCase() === publicId.toLowerCase()
  );
}

/**
 * Asks about a focus request that names an agent by its public id
 * (`focusAgentPublicId`), which a chip click in another task sends instead of
 * the agent's address. This task asks `agent.resolveReference` itself, through
 * its own session's host, and opens what it is told by the same rules as a
 * click here (`decideAgentOpen`); the answer must name an agent of this task.
 * While the task lists only unarchived chats, an answered chat it has no row
 * of is read by id once per visit, and the request asks until that read
 * settles or its wait runs out.
 *
 * Asked once per request (`focusedAt`), never refetched: a request is answered
 * once, and an answer that moved under an open tile would re-key its session.
 * A chat answer files its expectation before it is published, so the tile the
 * route then opens states it. Mounted only while the route carries a public id.
 */
export function AgentFocusRequestEffects(props: AgentFocusRequestKey): null {
  const { epicId, tabId, publicId, focusedAt } = props;
  const client = useEpicSessionHostClient();
  const sessionHostId = useCanvasHostId();
  const handle = useOpenEpicHandle();
  const support = useHostMethodSupport(sessionHostId, METHOD);
  const readSupport = useHostMethodSupportReader(sessionHostId, METHOD);
  const lookupPeerIsPool = sessionHostId === POOL_HOST_ID;
  const openConnectComputer = useOpenConnectComputer();
  const supported = support === true;
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const askable =
    supported &&
    cloudAuthorized &&
    viewerUserId.length > 0 &&
    sessionHostId !== null;
  const params = useMemo(
    () => ({ taskId: epicId, text: publicId }),
    [epicId, publicId],
  );
  const answer = useHostQuery<HostRpcRegistry, typeof METHOD>({
    cacheKeyIdentity: [viewerUserId, "focus-request", focusedAt ?? null],
    client,
    method: METHOD,
    params,
    preflight: cloudVerdictPreflight(METHOD),
    options: {
      enabled: askable,
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) =>
        failureCount < 2 && isTransientHostRpcFailure(error),
    },
  });
  const result = answer.data?.result;
  const agent = result?.match === "agent" ? result.agent : null;
  const answeredChatId = agent?.identity.chatId ?? null;
  const key = keyOf({ epicId, tabId, publicId, focusedAt });
  const applied = useSyncExternalStore(subscribe, () =>
    appliedRequests.has(key),
  );
  // From the moment this request's wait latched its match, the match stays
  // latched, whatever answer arrives later, until the person returns to the
  // request and it decides again: `pending` is not checked, and `collides`
  // refuses.
  const listedLatched =
    useAnsweredRecordWait({
      handle,
      key,
      epicId,
      publicId,
      agent,
      applied,
    }) !== null;
  const listedIn = useCallback(
    (task: OpenEpicStoreHandle): ListedAgentMatch => {
      if (agent === null || sessionHostId === null) return "absent";
      // A return's renewed wait decides on the record as it is now.
      const latched = renewedLatches.has(key)
        ? undefined
        : latchedMatches.get(key);
      return latched ?? listedAgentMatchIn(task, agent, sessionHostId);
    },
    [agent, sessionHostId, key],
  );
  // The match reads the store and the index lane's answers, which do not
  // reach the store.
  const subscribeListed = useCallback(
    (onChange: () => void) => {
      const offStore = handle.store.subscribe(onChange);
      const offRecords = handle.subscribeArtifactRecords(onChange);
      return () => {
        offStore();
        offRecords();
      };
    },
    [handle],
  );
  const listed = useSyncExternalStore(subscribeListed, () => listedIn(handle));
  const recordPendingIn = useCallback(
    (task: OpenEpicStoreHandle): boolean =>
      answeredChatId !== null &&
      task.pinnedArtifactRecordIn(task.store.getState(), answeredChatId)
        ?.state === "pending",
    [answeredChatId],
  );
  const recordPending = useSyncExternalStore(subscribeListed, () =>
    recordPendingIn(handle),
  );
  const chatRead = useAnsweredChatRead(handle, key, agent);
  const answeredHostId = agent?.ownerHostId ?? null;
  const answeredOwnerUserId = agent?.identity.ownerUserId ?? null;
  // The route opens the answer into this request's tab with a plain intent
  // (dedupe on, no modifiers): it lands on a tile already open only when that
  // tab's dedupe finds one. One open only in another header tab is a new open.
  const placementIn = useCallback(
    (state: CanvasTiles): AnsweredPlacement =>
      answeredPlacementIn(
        state,
        { epicId, tabId },
        {
          chatId: answeredChatId,
          hostId: answeredHostId,
          ownerUserId: answeredOwnerUserId,
        },
      ),
    [epicId, tabId, answeredChatId, answeredHostId, answeredOwnerUserId],
  );
  useChatTileSurfaceRevision();
  const answeredPlacement = useEpicCanvasStore(placementIn);
  const answeredServingKey = useMemo(
    (): ChatServingKey | null =>
      answeredHostId === null || answeredChatId === null
        ? null
        : { hostId: answeredHostId, epicId, chatId: answeredChatId },
    [answeredHostId, epicId, answeredChatId],
  );
  const heldExpectation = useHeldChatOpenExpectation(answeredServingKey);
  const { servingHostId, servingVersion, readServingHostNow } =
    useAnsweredServingLine({
      answered: answeredServingKey,
      answeredOwnerUserId,
      sessionHostId,
    });
  const servingUnserved = answeredServingKey !== null && servingHostId === null;
  const servingPeerIsPool = servingHostId === POOL_HOST_ID;

  const decisionInput = useMemo(
    () => ({
      answer: {
        isEnabled: answer.isEnabled,
        error: answer.error,
        result,
      },
      epicId,
      publicId,
      viewerUserId,
      facts: {
        support,
        lookupPeerIsPool,
        listed,
        listedLatched,
        recordPending,
        chatRead,
        answeredPlacement,
        heldExpectation,
        servingUnserved,
        servingPeerIsPool,
        servingVersion,
      },
    }),
    [
      answer.isEnabled,
      answer.error,
      result,
      epicId,
      publicId,
      viewerUserId,
      support,
      lookupPeerIsPool,
      listed,
      listedLatched,
      recordPending,
      chatRead,
      answeredPlacement,
      heldExpectation,
      servingUnserved,
      servingPeerIsPool,
      servingVersion,
    ],
  );
  const decided = useMemo(
    () => decideFocusVerdict(decisionInput),
    [decisionInput],
  );
  // Only a validated answer that files an expectation and whose peer states
  // no line yet starts an attempt; a peer that still states none after it is
  // not checked.
  const lineAttemptSettledOn = useServingLineAttemptSettled({
    awaiting: decided === AWAITING_LINE,
    servingHostId,
    requestKey: `${String(focusedAt)}\u0000${publicId}`,
  });
  const lineUnavailable =
    decided === AWAITING_LINE && lineAttemptSettledOn(servingHostId);
  // A refusal already said is not said again while it stands unchanged,
  // whatever fact moved under it.
  const verdict = useStableValue(
    useMemo(
      () =>
        lineUnavailable
          ? decideFocusVerdict({
              ...decisionInput,
              facts: { ...decisionInput.facts, servingUnserved: true },
            })
          : decided,
      [decided, decisionInput, lineUnavailable],
    ),
    sameRefusal,
  );

  // The verdict decided again with no fact taken from render: whether the
  // peer resolves references (unknown waits), the task's list, the tab's
  // tiles at the address, and the serving decision as it stands now, with
  // the line and the settled attempt of the peer it names. The answer is
  // this request's own and is never refetched.
  const revalidate = useEffectEvent((): Verdict => {
    const support = readSupport();
    const peer = readServingHostNow();
    const currentListed = listedIn(handle);
    const servingVersion =
      peer === null
        ? null
        : getNegotiatedStreamMethodVersion(peer, "chat.subscribe");
    return decideFocusVerdict({
      answer: {
        isEnabled:
          answer.isEnabled &&
          support === true &&
          canSpendAgentFocusAnswer(viewerUserId),
        error: answer.error,
        result,
      },
      epicId,
      publicId,
      viewerUserId,
      facts: {
        support,
        lookupPeerIsPool,
        listed: currentListed,
        listedLatched: latchedMatches.has(key) && !renewedLatches.has(key),
        recordPending: recordPendingIn(handle),
        chatRead,
        answeredPlacement: placementIn(useEpicCanvasStore.getState()),
        heldExpectation:
          answeredServingKey === null
            ? null
            : readChatOpenExpectation(answeredServingKey),
        servingUnserved:
          peer === null ||
          (servingVersion === null && lineAttemptSettledOn(peer)),
        servingPeerIsPool: peer === POOL_HOST_ID,
        servingVersion,
      },
    });
  });

  // A return's renewed wait is decided once the lookup, as it can be asked
  // now, answers the agent and the record of its chat id, read on a handle
  // that still serves the task, is answered: a pending record is not, and a
  // live artifact latches again.
  const renewalDecided = useEffectEvent((): boolean => {
    if (agent === null || sessionHostId === null) return false;
    if (!agentOpenTaskServed(handle)) return false;
    const listedNow = listedAgentMatchIn(handle, agent, sessionHostId);
    return (
      readSupport() === true &&
      answer.isEnabled &&
      canSpendAgentFocusAnswer(viewerUserId) &&
      answer.error === null &&
      answersFocusRequest(agent, epicId, publicId) &&
      listedNow !== "pending" &&
      listedNow !== "collides"
    );
  });

  // Publishing carries the expectation and files none: the route installs it
  // in the step that places the tile. A refusal is said and published only
  // while it still stands on the facts as they are now; a fact that moved
  // since render notifies its store, and the next render decides.
  useEffect(() => {
    if (applied || appliedRequests.has(key)) return;
    const standing =
      isRefusal(verdict) || verdict.kind === "open" ? revalidate() : verdict;
    if (isRefusal(verdict) && !isRefusal(standing)) return;
    if (!publishesUnderLatch(key, standing, renewalDecided)) return;
    if (standing.kind === "fault") {
      saidRefusals.delete(key);
      toastFromHostError(
        standing.error,
        isUnservedMethodCode(standing.error.code)
          ? AGENT_LOOKUP_UNSUPPORTED_NOTICE
          : AGENT_LOOKUP_UNAVAILABLE_NOTICE,
      );
      publish(key, REFUSED);
    } else if (standing.kind === "refused") {
      // A refusal decided again unchanged is said once: a latch read in the
      // commit that rendered an open answer decides it before the next render.
      if (saidRefusals.get(key) !== standing.notice) {
        saidRefusals.set(key, standing.notice);
        toast.error(standing.notice, {
          id: `agent-focus-refused:${key}`,
          ...(standing.connectComputer === true
            ? {
                action: {
                  label: "Connect a computer",
                  onClick: openConnectComputer,
                },
              }
            : {}),
        });
      }
      publish(key, refusedStanding(standing));
    } else {
      saidRefusals.delete(key);
      publish(key, standing);
    }
  }, [verdict, key, applied, openConnectComputer]);

  useEffect(
    () => () => {
      appliedRequests.delete(key);
      latchedMatches.delete(key);
      renewedLatches.delete(key);
      renewedOpens.delete(key);
      saidRefusals.delete(key);
      requestReturns.delete(key);
      publish(key, null);
    },
    [key],
  );

  return null;
}
