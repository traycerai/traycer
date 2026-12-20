import { useQueryClient } from "@tanstack/react-query";
import { invalidateTaskChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useNavigate } from "@tanstack/react-router";
import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ReferencedAgent,
  ResolveAgentReferenceResponse,
} from "@traycer/protocol/host/agent/reference";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  isTransientHostRpcFailure,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { readChatOwnerPoolState } from "@/lib/chats/chat-owner-pool-state";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";
import { openTileHit } from "@/lib/canvas/tile-open/resolve-tile-open";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useAgentReferenceReask } from "@/hooks/agent/use-agent-reference-query";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  modifiersFromMouseEvent,
  type TileOpenIntent,
} from "@/lib/canvas/tile-open/intent";
import {
  openTileExistingInstanceId,
  openTileLandsOnOpenTile,
} from "@/lib/canvas/tile-open/open-tile";
import {
  CHAT_OPEN_EXPECTATION_UNCHANGED,
  chatOpenPlacementBinding,
  chatPlacementAuthority,
  deferOccupiedChatOpenExpectation,
  hasUnprovenChatOccupant,
  discardUnplacedChatOpenExpectation,
  installChatOpenExpectation,
  openAgreesWithHeldExpectation,
  placeChatOpenTile,
  readChatOpenExpectation,
  conflictingChatOpenNotice,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import {
  ChatServingWitnessContext,
  readChatServingForOpen,
  readChatServingNow,
  parkServingRetainForTile,
  type ChatServingFacts,
  type ChatServingForOpen,
} from "@/lib/chats/chat-serving-witness";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useSharedSessionAttempt } from "@/lib/host/use-durable-stream-transport";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  AGENT_LOOKUP_NEEDS_COMPUTER_NOTICE,
  AGENT_LOOKUP_UNAVAILABLE_NOTICE,
  AGENT_LOOKUP_UNSUPPORTED_NOTICE,
  AGENT_MATCH_UNAVAILABLE_NOTICE,
  AGENT_NOT_LISTED_NOTICE,
} from "@/lib/chats/address-open-notices";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  CHAT_READ_WAIT_MS,
  whenChatLookupSettles,
} from "@/lib/chats/ensure-chats-held";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isTileInstanceLive } from "@/stores/epics/canvas/canvas-state";
import {
  decideAgentChipClick,
  decideAgentOpen,
  decideOfflineAgentChipClick,
  listedAgentMatch,
  listedRefusesNewOpen,
  type AgentChipSource,
  type AgentOpenVerdict,
  type OpenTaskView,
} from "./located-agent-open";

import {
  focusLoadingAgentTile,
  observeOpenedAgentTile,
} from "./focus-loading-agent-tile";

const METHOD = "agent.resolveReference";

/** A click whose lookup could not answer it: offline, unchecked or a fault. */
type WithoutLookup =
  | { readonly kind: "offline" }
  | { readonly kind: "unchecked" }
  | { readonly kind: "fault"; readonly error: HostRpcError };

type AddressLookup =
  | WithoutLookup
  | {
      readonly kind: "answered";
      readonly response: ResolveAgentReferenceResponse;
    };

/**
 * Whether the tile this click places reads the chat from the pool: the
 * serving witness names it, or the owner's computer is away, which routes a
 * tile that knows its owner there.
 */
function servesFromPool(
  servingHostId: string,
  ownerHostId: string,
  directory: HostDirectoryService | null,
): boolean {
  if (servingHostId === POOL_HOST_ID) return true;
  const ownerState = readChatOwnerPoolState(ownerHostId, directory);
  return ownerState === "offline" || ownerState === "connecting";
}

function addressOf(agent: ReferencedAgent) {
  return {
    epicId: agent.identity.taskId,
    chatId: agent.identity.chatId,
    hostId: agent.ownerHostId,
  };
}

function heldExpectationAt(
  agent: ReferencedAgent,
): (ChatOpenExpectation & { readonly token: string }) | null {
  const held = readChatOpenExpectation(addressOf(agent));
  return held === null ? null : { ...held.expected, token: held.token };
}

/** A header reveal must finish its canvas ruling before the open can file. */
function revealAgentDestination(
  intent: TileOpenIntent,
  epicId: string,
  focusOnly: boolean,
): TileOpenIntent {
  if (focusOnly) return intent;
  const state = useEpicCanvasStore.getState();
  const tabId = state.resolveTabIdForEpic(epicId);
  if (tabId === null || state.openTabOrder.includes(tabId)) return intent;
  state.setActiveTab(tabId);
  return { ...intent, target: { tabId } };
}

function hasUnprovenAgentOccupant(agent: ReferencedAgent): boolean {
  return hasUnprovenChatOccupant(
    useEpicCanvasStore.getState(),
    addressOf(agent),
    agent.identity.ownerUserId,
  );
}

function agreesWithHeldAgentExpectation(
  address: ChatOpenAddress,
  verdict: Extract<AgentOpenVerdict, { kind: "open-here" }>,
): boolean {
  const { agent } = verdict;
  const held = readChatOpenExpectation(address);
  return openAgreesWithHeldExpectation(
    held?.expected ?? null,
    verdict.expected ?? {
      ownerUserId: agent.identity.ownerUserId,
      publicId: agent.publicId,
    },
  );
}

/**
 * Releases the serving state a click decided on. When the click placed a
 * tile, the state is parked for that tile instance until it takes its own
 * retain, so its first read is that state and not a fresh "unknown" that
 * would route it elsewhere. From placement on, the chip no longer owns it:
 * only the tile's take, or the tile leaving the canvas first, releases it,
 * exactly once.
 */
function releaseServingAfterDecision(
  placedInstanceId: string | null,
  decided: AbortController,
): void {
  if (placedInstanceId === null) {
    decided.abort();
    return;
  }
  let offCanvas: () => void = () => undefined;
  // Runs once: the parked entry is removed before either the take or the
  // cancel calls it.
  const release = (): void => {
    offCanvas();
    decided.abort();
  };
  const cancel = parkServingRetainForTile(placedInstanceId, release);
  offCanvas = useEpicCanvasStore.subscribe((state) => {
    if (!isTileInstanceLive(state.canvasByTabId, placedInstanceId)) cancel();
  });
  // A tile retired before it was parked for sends no later canvas change.
  const { canvasByTabId } = useEpicCanvasStore.getState();
  if (!isTileInstanceLive(canvasByTabId, placedInstanceId)) cancel();
}

async function withServingDecisionRetained(
  placed: { readonly instanceId: string | null },
  decide: (retainUntil: AbortSignal) => Promise<void>,
): Promise<void> {
  const retained = new AbortController();
  try {
    await decide(retained.signal);
  } finally {
    releaseServingAfterDecision(placed.instanceId, retained);
  }
}

/**
 * The click of a chip that opens a chat by its address: the chip a chat of the
 * open task draws from the list, and the chip the host answers for a complete
 * id the list does not hold.
 *
 * Every click checks with this computer's host first, an open tile included,
 * asking with the text as written and the open task. Whether the host can be
 * asked is decided before the click; a host whose method support is not known
 * yet opens nothing. A re-check that cannot answer is not tried again. When no
 * lookup answered (no host to ask, a method it lacks, a check it could not
 * make, a fault), a chat the pool will serve still opens on the drawn identity
 * and is compared on the pool's first answer; a chat a computer serves takes
 * {@link decideOfflineAgentChipClick}, or the lookup's own notice. While the
 * open task lists only unarchived chats, a chat id it has no row of is read
 * by id beside the re-check, and the same click decides once that read
 * answers; one that fails, finds no chat or does not answer in time opens
 * nothing. `shown` is the agent the chip stands for: the host's
 * draw-time answer, or the address and public id of the list row it was drawn
 * from.
 */
export function useAgentAddressOpen(args: {
  readonly source: AgentChipSource;
  readonly askedTaskId: string;
  readonly askedText: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly label: string;
}): (
  event: MouseEvent<HTMLButtonElement>,
  shown: ReferencedAgent,
  /**
   * Whether the app's old lookup names this same chat for the text, asked
   * when the open is decided (after a re-check has answered, or at an
   * offline click), never kept from the draw. One reader per click, so a
   * press ignored while another is asking cannot change what the first
   * stands on.
   */
  readListedWinner: (allowPublicId: boolean) => boolean,
) => void {
  const { source, askedTaskId, askedText, hostClient, label } = args;
  const handle = useMaybeOpenEpicHandle();
  const canvasHostId = useCanvasHostId();
  const queryClient = useQueryClient();
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const navigate = useNavigate();
  const navigateNested = useEpicNestedFocusNavigation();
  const readiness = useReactiveHostReadiness(hostClient);
  const servingWitness = use(ChatServingWitnessContext);
  const settleSharedSessionAttempt = useSharedSessionAttempt();
  const directory = useHostBinding()?.directory ?? null;
  // Decided before the click, from what is known then. Unknown support (the
  // handshake has not answered) is not absent: it opens nothing rather than
  // taking the unpinned exception. The open task's own host link stands for
  // the connection when it is this same host.
  const support = useHostMethodSupport(readiness.hostId, METHOD);
  // Traycer cloud refusing the lookup is not an old computer: a computer can
  // look the agent up, and the notice offers one.
  const lookupPeerIsPool = readiness.hostId === POOL_HOST_ID;
  const openConnectComputer = useOpenConnectComputer();
  const watchedLink =
    handle !== null &&
    canvasHostId !== null &&
    canvasHostId === readiness.hostId
      ? handle
      : null;
  const linkDown = useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        watchedLink?.store.subscribe(onChange) ?? (() => undefined),
      [watchedLink],
    ),
    () =>
      watchedLink !== null &&
      watchedLink.store.getState().hostTransportStatus !== "open",
  );
  const reachable = readiness.canExecute && !linkDown;
  const askClient = reachable && support === true ? hostClient : null;
  const { mutateAsync: reask } = useAgentReferenceReask();
  const offline = !reachable || support === false;
  // One click at a time: a second press while the first is asking again
  // would open the tile twice.
  const asking = useRef(false);
  // A pending click dies with its chip: every click gets its own abort
  // signal, all of them fire when the chip unmounts (a tie, a row gone, a
  // message scrolled away), and the signal is checked right before any open.
  // A chip that is no longer drawn has nothing left to stand for. A layout
  // cleanup, not a passive one: a commit that removes the chip may leave
  // passive cleanups queued, and a reply that settles in between must
  // already see its click aborted.
  const pendingClicks = useRef(new Set<AbortController>());
  useLayoutEffect(() => {
    const pending = pendingClicks.current;
    return () => {
      for (const click of pending) click.abort();
      pending.clear();
    };
  }, []);

  return useCallback(
    (
      event: MouseEvent<HTMLButtonElement>,
      shown: ReferencedAgent,
      readListedWinner: (allowPublicId: boolean) => boolean,
    ): void => {
      event.preventDefault();
      event.stopPropagation();
      if (asking.current) return;
      const modifiers = modifiersFromMouseEvent(event);
      // Whether the click's task handle still serves the agent's task: its
      // access holds and no other handle has replaced it.
      const ownTaskServed = (): boolean => {
        if (handle === null || handle.epicId !== shown.identity.taskId)
          return false;
        const current = getOpenEpicRegistry().peek(handle.epicId);
        return (
          !handle.store.getState().accessLost &&
          (current === null || current === handle)
        );
      };
      // While the task lists only unarchived chats, a chat id it has no row
      // of may be archived: the click reads it by id beside its re-check and
      // decides once that read answers.
      const readPending = (): boolean => {
        if (handle === null || !ownTaskServed()) return false;
        const host = getEpicSessionHandleHostId(handle) ?? canvasHostId;
        return (
          host !== null &&
          listedAgentMatch(handle.store.getState(), shown, host) === "pending"
        );
      };
      const pendingAtClick = askClient !== null && readPending();
      const focusLoadingTile = (): boolean =>
        focusLoadingAgentTile({
          agent: shown,
          task: handle,
          canvasHostId,
          modifiers,
          navigate: navigateNested,
        });
      if (!pendingAtClick && focusLoadingTile()) return;
      const click = new AbortController();
      // The tile instance this click placed: the serving state the open was
      // decided on is parked for it until it reads.
      const placed: { instanceId: string | null } = { instanceId: null };
      // The one intent this click opens with, and asks about: whether the
      // open lands on a tile already open is decided on it, in the same
      // synchronous step that opens.
      const chatOpenIntent = (agent: ReferencedAgent): TileOpenIntent => ({
        node: {
          id: agent.identity.chatId,
          instanceId: uuidv4(),
          type: "chat",
          name: label,
          hostId: agent.ownerHostId,
        },
        target: { epicId: agent.identity.taskId },
        // A chip is a button: there is no double-click on it to promote a
        // preview, so `single` would leave the tile evictable by the next one.
        gesture: "explicit",
        modifiers,
        placement: null,
        dedupe: true,
        source: "direct_ui",
        addressOwnerUserId: agent.identity.ownerUserId,
      });
      const conflictNotice = (agent: ReferencedAgent) =>
        conflictingChatOpenNotice(
          useEpicCanvasStore.getState(),
          addressOf(agent),
          { ownerUserId: agent.identity.ownerUserId, publicId: agent.publicId },
        );
      const taskHostNow = (): string | null =>
        handle === null
          ? null
          : (getEpicSessionHandleHostId(handle) ?? canvasHostId);
      // The open task's handle and host while that handle still serves the
      // task `epicId`: a placement never reads a replaced handle's list.
      const servingTask = (
        epicId: string,
      ): {
        readonly task: OpenEpicStoreHandle;
        readonly host: string;
      } | null => {
        if (handle === null || handle.epicId !== epicId || !ownTaskServed())
          return null;
        const host = getEpicSessionHandleHostId(handle) ?? canvasHostId;
        return host === null ? null : { task: handle, host };
      };
      const unavailableOpenNotice = reachable
        ? AGENT_MATCH_UNAVAILABLE_NOTICE
        : AGENT_LOOKUP_UNAVAILABLE_NOTICE;
      const noticeAndRefreshMissingList = (fallback: string): string => {
        const conflict = conflictNotice(shown);
        if (conflict !== undefined) return conflict;
        const host = taskHostNow();
        if (
          handle !== null &&
          handle.epicId === shown.identity.taskId &&
          host !== null &&
          listedAgentMatch(handle.store.getState(), shown, host) === "absent"
        ) {
          // A list of unarchived chats cannot bring an archived one back.
          const state = handle.store.getState();
          if (state.chatListCoverage === "whole") {
            invalidateTaskChatRecords(
              queryClient,
              host,
              state.ingestFenceIdentity,
            );
          }
          return AGENT_NOT_LISTED_NOTICE;
        }
        if (support === false)
          return lookupPeerIsPool
            ? AGENT_LOOKUP_NEEDS_COMPUTER_NOTICE
            : AGENT_LOOKUP_UNSUPPORTED_NOTICE;
        return fallback;
      };
      const raiseNotice = (notice: string): void => {
        if (notice !== AGENT_LOOKUP_NEEDS_COMPUTER_NOTICE) {
          toast.error(notice);
          return;
        }
        toast.error(notice, {
          action: { label: "Connect a computer", onClick: openConnectComputer },
        });
      };
      const openHere = (
        verdict: Extract<AgentOpenVerdict, { kind: "open-here" }>,
        joinConnection: boolean,
      ): void => {
        const { agent } = verdict;
        const address = addressOf(agent);
        if (!agreesWithHeldAgentExpectation(address, verdict)) {
          const notice = conflictNotice(agent);
          if (notice !== undefined) toast.error(notice);
          return;
        }
        const intent = revealAgentDestination(
          chatOpenIntent(agent),
          address.epicId,
          verdict.focusOnly === true,
        );
        const install =
          verdict.expected === null
            ? CHAT_OPEN_EXPECTATION_UNCHANGED
            : (deferOccupiedChatOpenExpectation(
                address,
                verdict.expected,
                askedText,
              ) ??
              installChatOpenExpectation(address, verdict.expected, askedText));
        // A different expectation held at the address is another check
        // of the one session there: this open could not be checked.
        if (install.kind === "refused") {
          const notice = conflictNotice(agent);
          if (notice !== undefined) toast.error(notice);
          return;
        }
        const existing = openTileExistingInstanceId(intent);
        const addressAuthority = chatPlacementAuthority({
          address,
          ...chatOpenPlacementBinding(install, verdict.heldToken ?? null),
          ownerUserId: agent.identity.ownerUserId,
          focusOnly: verdict.focusOnly === true,
          ...(joinConnection ? { joinConnection: true as const } : {}),
          checkDestination: (canvasState, tabId, placement) => {
            const serving = servingTask(address.epicId);
            if (serving === null) return false;
            const listed = listedAgentMatch(
              serving.task.store.getState(),
              agent,
              serving.host,
            );
            if (placement.kind === "created") {
              if (verdict.expected !== null)
                return !listedRefusesNewOpen(listed);
              return (
                listed === "same" &&
                ((joinConnection && source === "host") ||
                  readListedWinner(joinConnection))
              );
            }
            if (joinConnection) return false;
            const canvas = canvasState.canvasByTabId[tabId];
            return (
              listed === "same" &&
              canvas !== undefined &&
              placement.instanceId === existing &&
              openTileHit(intent, canvas)?.instanceId === existing
            );
          },
        });
        const { placement } = placeChatOpenTile(install, () =>
          openTileReportingPlacement({ ...intent, addressAuthority }, "user"),
        );
        if (joinConnection && placement.kind === "created" && handle !== null) {
          observeOpenedAgentTile(handle, agent, placement.instanceId);
        }
        discardUnplacedChatOpenExpectation(install, placement);
        // Placed only when the open created a tile, under the id the
        // canvas gave it: a tile already open (focused instead), an open
        // that placed nothing, or one that joins the address's held
        // expectation (its session dials no peer of this decision)
        // releases at once.
        if (
          placement.kind === "created" &&
          install.kind !== "joined" &&
          !verdict.joinsHeldExpectation
        ) {
          placed.instanceId = placement.instanceId;
        }
      };
      const joinWhileConnecting = (): boolean => {
        const host = taskHostNow();
        if (
          handle === null ||
          handle.epicId !== shown.identity.taskId ||
          host === null ||
          conflictNotice(shown) !== undefined ||
          (source === "list" && !readListedWinner(true)) ||
          listedAgentMatch(handle.store.getState(), shown, host) !== "same" ||
          openTileLandsOnOpenTile(chatOpenIntent(shown))
        )
          return false;
        const held = heldExpectationAt(shown);
        openHere(
          {
            kind: "open-here",
            agent: shown,
            expected: null,
            joinsHeldExpectation: held !== null,
            ...(held === null ? {} : { heldToken: held.token }),
          },
          true,
        );
        return true;
      };
      const act = (verdict: AgentOpenVerdict): void => {
        if (click.signal.aborted) return;
        switch (verdict.kind) {
          case "not-identified":
            toast.error(AGENT_MATCH_UNAVAILABLE_NOTICE);
            return;
          case "not-checked":
            if (!joinWhileConnecting())
              raiseNotice(noticeAndRefreshMissingList(unavailableOpenNotice));
            return;
          case "open-here":
            openHere(verdict, false);
            return;
          case "open-elsewhere":
            // The request names the public id and never the address: the task
            // it lands on asks again and opens by what it is told.
            navigateToTabIntent(
              navigate,
              openOrFocusEpicIntent({
                epicId: verdict.agent.identity.taskId,
                focus: {
                  focusedAt: Date.now(),
                  focusArtifactId: undefined,
                  focusAgentPublicId: verdict.publicId,
                  focusThreadId: undefined,
                  migrationSource: undefined,
                },
              }),
              undefined,
            );
            return;
        }
      };
      if (askClient === null && !offline) {
        if (!joinWhileConnecting())
          raiseNotice(noticeAndRefreshMissingList(unavailableOpenNotice));
        return;
      }
      // `null` while the open task's list cannot be read against a host not
      // yet known: the collision rule needs it.
      const openTaskNow = (): OpenTaskView | null | "unknown" => {
        const taskHostId = taskHostNow();
        const sameTask =
          handle !== null && handle.epicId === shown.identity.taskId;
        if (sameTask && taskHostId === null) return "unknown";
        return handle === null || taskHostId === null
          ? null
          : {
              epicId: handle.epicId,
              matchFor: (agent) =>
                listedAgentMatch(handle.store.getState(), agent, taskHostId),
              opensOntoOpenTile: (agent) =>
                openTileLandsOnOpenTile(chatOpenIntent(agent)),
              heldExpectation: heldExpectationAt,
              heldByOtherOwner: hasUnprovenAgentOccupant,
            };
      };
      const decideAnswered = (
        now: ResolveAgentReferenceResponse,
        servingChatSubscribeVersion: SchemaVersion | null,
        servingPeerIsPool: boolean,
      ): AgentOpenVerdict | null => {
        const openTask = openTaskNow();
        if (openTask === "unknown") return null;
        return decideAgentChipClick({
          shown,
          source,
          legacyWinner: readListedWinner(false),
          now,
          openTask,
          servingChatSubscribeVersion,
          servingPeerIsPool,
        });
      };
      // A chat only the pool serves opens on the drawn identity when no
      // lookup could answer: the tile compares it on the pool's first answer.
      const decideDrawnOnPool = (): AgentOpenVerdict | null => {
        const openTask = openTaskNow();
        if (openTask === "unknown") return null;
        return decideAgentOpen({
          agent: shown,
          source,
          legacyWinner: readListedWinner(false),
          openTask,
          servingChatSubscribeVersion: null,
        });
      };
      // What a click does when no lookup answered and a computer serves the
      // chat: the committed rule for each.
      const actWithoutLookup = (lookup: WithoutLookup): void => {
        if (
          click.signal.aborted ||
          (lookup.kind !== "offline" && joinWhileConnecting())
        )
          return;
        if (lookup.kind === "fault") {
          if (lookupPeerIsPool && isUnservedMethodCode(lookup.error.code)) {
            raiseNotice(
              noticeAndRefreshMissingList(AGENT_LOOKUP_NEEDS_COMPUTER_NOTICE),
            );
            return;
          }
          toastFromHostError(
            lookup.error,
            noticeAndRefreshMissingList(AGENT_LOOKUP_UNAVAILABLE_NOTICE),
          );
          return;
        }
        if (lookup.kind === "unchecked") {
          raiseNotice(
            noticeAndRefreshMissingList(AGENT_LOOKUP_UNAVAILABLE_NOTICE),
          );
          return;
        }
        act(
          decideOfflineAgentChipClick({
            shown,
            source,
            legacyWinner: readListedWinner(false),
            heldExpectation: heldExpectationAt(shown),
            heldByOtherOwner: hasUnprovenAgentOccupant(shown),
            listed:
              handle === null || canvasHostId === null
                ? "absent"
                : listedAgentMatch(
                    handle.store.getState(),
                    shown,
                    canvasHostId,
                  ),
          }),
        );
      };
      const actOnServingPeer = async (
        lookup: AddressLookup,
        servingNow: () => ChatServingForOpen | null,
      ): Promise<void> => {
        const peer = servingNow();
        if (peer?.kind !== "served") {
          act({ kind: "not-checked" });
          return;
        }
        if (servesFromPool(peer.hostId, shown.ownerHostId, directory)) {
          act(
            (lookup.kind === "answered"
              ? decideAnswered(lookup.response, null, true)
              : decideDrawnOnPool()) ?? { kind: "not-checked" },
          );
          return;
        }
        if (lookup.kind !== "answered") {
          actWithoutLookup(lookup);
          return;
        }
        // The line a subscribe on that computer negotiates, from its stream
        // handshake. Not known yet: bring the peer's shared session to the
        // end of one attach attempt, which records it. A peer that is not
        // the one serving the chat after the attempt is not the one the tile
        // will dial: not checked. The open is decided once, on a known line;
        // a peer whose handshake names no `chat.subscribe` line is not
        // checked.
        const known = getNegotiatedStreamMethodVersion(
          peer.hostId,
          "chat.subscribe",
        );
        if (known !== null) {
          act(
            decideAnswered(lookup.response, known, false) ?? {
              kind: "not-checked",
            },
          );
          return;
        }
        await settleSharedSessionAttempt(peer.hostId, click.signal);
        const peerNow = servingNow();
        const line =
          peerNow?.kind === "served" && peerNow.hostId === peer.hostId
            ? getNegotiatedStreamMethodVersion(peerNow.hostId, "chat.subscribe")
            : null;
        const verdict = decideAnswered(lookup.response, line, false);
        act(
          verdict !== null &&
            (line !== null ||
              (verdict.kind === "open-here" && verdict.focusOnly === true))
            ? verdict
            : { kind: "not-checked" },
        );
      };
      const decideAndAct = async (lookup: AddressLookup): Promise<void> => {
        if (click.signal.aborted) return;
        // Decided first with no line known. Only an open that files an
        // expectation depends on the serving peer; every other verdict (a
        // refusal, another task, a tile focused as it is) is acted on at once.
        if (lookup.kind === "answered") {
          const unlined = decideAnswered(lookup.response, null, false);
          if (unlined?.kind !== "open-here" || unlined.expected === null) {
            act(unlined ?? { kind: "not-checked" });
            return;
          }
        }
        const servingChat = {
          hostId: shown.ownerHostId,
          epicId: shown.identity.taskId,
          chatId: shown.identity.chatId,
        };
        const readFacts = (): ChatServingFacts => ({
          chatHost: directory?.findById(shown.ownerHostId) ?? null,
          listedStore: handle?.store ?? null,
          listHostId: taskHostNow(),
        });
        const servingNow = (): ChatServingForOpen | null =>
          readChatServingNow({
            chat: servingChat,
            witness: servingWitness,
            readFacts,
          });
        const current = servingNow();
        // The offline computer case has no asynchronous check to wait for.
        if (
          lookup.kind === "offline" &&
          current?.kind === "served" &&
          !servesFromPool(current.hostId, shown.ownerHostId, directory)
        ) {
          actWithoutLookup(lookup);
          return;
        }
        // Keep the witness retained from the serving decision through placement.
        await withServingDecisionRetained(placed, async (retainUntil) => {
          // The peer that matters is the one the tile will dial: the chat's
          // host while it is live, the pool at rest or while its owner is
          // away. Waiting only brings the click to a point where that peer is
          // known; the peer is then read as it stands, in the same
          // continuation that acts.
          const serving = await readChatServingForOpen({
            chat: servingChat,
            witness: servingWitness,
            readFacts,
            subscribeFacts: (listener) => {
              const offDirectory = directory?.onChange(listener) ?? null;
              const offStore = handle?.store.subscribe(listener) ?? null;
              return () => {
                offDirectory?.dispose();
                offStore?.();
              };
            },
            signal: click.signal,
            retainUntil,
          });
          if (serving.kind === "aborted") return;
          await actOnServingPeer(lookup, servingNow);
        });
      };
      asking.current = true;
      pendingClicks.current.add(click);
      // Once started, a re-check that cannot answer is not tried again. It
      // refuses only once the chat is known to be served by a computer.
      const lookUp = (): Promise<AddressLookup> =>
        askClient === null
          ? Promise.resolve<AddressLookup>({ kind: "offline" })
          : reask({
              client: askClient,
              taskId: askedTaskId,
              text: askedText,
              signal: click.signal,
            }).then<AddressLookup, AddressLookup>(
              (response) => ({ kind: "answered", response }),
              (error: HostRpcError) =>
                error.code === "AGENT_REFERENCE_UNCHECKED" ||
                isTransientHostRpcFailure(error)
                  ? { kind: "unchecked" }
                  : { kind: "fault", error },
            );
      // The read by id runs beside the re-check, within the click's own
      // cancellation, and ends with it, or once the task handle no longer
      // serves the task: a late answer on a replaced handle decides nothing.
      // A read that failed or found no chat, a `gone` that leaves the match
      // `pending` (a bare retraction, which the reader does not read past),
      // or a read still out after CHAT_READ_WAIT_MS, ends the whole click at
      // once, the re-check included, as one that opens nothing: a row that
      // lands later does not open it.
      const readSettled = (): Promise<unknown> => {
        if (handle === null) return Promise.resolve();
        const wait = new AbortController();
        const end = (): void => wait.abort();
        const refuse = (): void => {
          toast.error(AGENT_MATCH_UNAVAILABLE_NOTICE);
          click.abort();
        };
        click.signal.addEventListener("abort", end, { once: true });
        const timer = window.setTimeout(refuse, CHAT_READ_WAIT_MS);
        const offRegistry = getOpenEpicRegistry().subscribe(() => {
          if (!ownTaskServed()) end();
        });
        return whenChatLookupSettles(
          handle.store,
          shown.identity.chatId,
          () => !readPending(),
          wait.signal,
        )
          .then((verdict) => {
            if (
              verdict === "failed" ||
              verdict === "notChat" ||
              (verdict === "gone" && readPending())
            ) {
              refuse();
            }
          })
          .finally(() => {
            offRegistry();
            window.clearTimeout(timer);
            click.signal.removeEventListener("abort", end);
          });
      };
      const run = (): Promise<void> => {
        if (pendingAtClick) {
          return Promise.all([lookUp(), readSettled()]).then(([lookup]) =>
            click.signal.aborted || focusLoadingTile()
              ? undefined
              : decideAndAct(lookup),
          );
        }
        if (askClient === null) return decideAndAct({ kind: "offline" });
        return lookUp().then(decideAndAct);
      };
      void run().finally(() => {
        pendingClicks.current.delete(click);
        asking.current = false;
      });
    },
    [
      source,
      askedTaskId,
      askedText,
      label,
      askClient,
      reask,
      offline,
      reachable,
      support,
      lookupPeerIsPool,
      openConnectComputer,
      handle,
      canvasHostId,
      queryClient,
      servingWitness,
      settleSharedSessionAttempt,
      directory,
      openTileReportingPlacement,
      navigate,
      navigateNested,
    ],
  );
}
