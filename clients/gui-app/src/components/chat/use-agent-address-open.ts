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
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useTracyTranscriptOrigin } from "@/components/bots/tracy-transcript-origin-context";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { reaskAgentReference } from "@/hooks/agent/use-agent-reference-query";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import {
  hasOpenChatTileAt,
  setChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import {
  ChatServingWitnessContext,
  readChatServingForOpen,
  type ChatServingForOpen,
} from "@/lib/chats/chat-serving-witness";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useSharedSessionAttempt } from "@/lib/host/use-durable-stream-transport";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { fromTracyTranscript } from "@/lib/tab-navigation/intents";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  AGENT_NOT_CHECKED_NOTICE,
  AGENT_NOT_IDENTIFIED_NOTICE,
  decideAgentChipClick,
  decideOfflineAgentChipClick,
  listedAgentMatch,
  type AgentChipSource,
  type AgentOpenVerdict,
  type OpenTaskView,
} from "./located-agent-open";

const METHOD = "agent.resolveReference";

/**
 * The click of a chip that opens a chat by its address: the chip a chat of the
 * open task draws from the list, and the chip the host answers for a complete
 * id the list does not hold.
 *
 * Every click checks with this computer's host first, an open tile included,
 * asking with the text as written and the open task. Whether the host can be
 * asked is decided before the click: a host that is not connected, or does
 * not have the method, takes {@link decideOfflineAgentChipClick}; a host whose
 * method support is not known yet opens nothing. A re-check that cannot answer
 * is not tried again. `shown` is the agent the chip stands for: the host's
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
  readLegacyWinner: () => boolean,
) => void {
  const { source, askedTaskId, askedText, hostClient, label } = args;
  const handle = useMaybeOpenEpicHandle();
  const canvasHostId = useCanvasHostId();
  const { openTile } = useEpicTileNavigation();
  const navigate = useNavigate();
  const tracyOrigin = useTracyTranscriptOrigin();
  const readiness = useReactiveHostReadiness(hostClient);
  const servingWitness = use(ChatServingWitnessContext);
  const settleSharedSessionAttempt = useSharedSessionAttempt();
  const directory = useHostBinding()?.directory ?? null;
  // Decided before the click, from what is known then. Unknown support (the
  // handshake has not answered) is not absent: it opens nothing rather than
  // taking the unpinned exception. The open task's own host link stands for
  // the connection when it is this same host.
  const support = useHostMethodSupport(readiness.hostId, METHOD);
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
      readLegacyWinner: () => boolean,
    ): void => {
      event.preventDefault();
      event.stopPropagation();
      if (asking.current) return;
      const modifiers = modifiersFromMouseEvent(event);
      const click = new AbortController();
      const act = (verdict: AgentOpenVerdict): void => {
        if (click.signal.aborted) return;
        switch (verdict.kind) {
          case "not-identified":
            toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
            return;
          case "not-checked":
            toast.error(AGENT_NOT_CHECKED_NOTICE);
            return;
          case "open-here": {
            const { identity, ownerHostId } = verdict.agent;
            if (verdict.expected !== null) {
              setChatOpenExpectation(
                {
                  epicId: identity.taskId,
                  chatId: identity.chatId,
                  hostId: ownerHostId,
                },
                verdict.expected,
                askedText,
              );
            }
            openTile(
              {
                node: {
                  id: identity.chatId,
                  instanceId: uuidv4(),
                  type: "chat",
                  name: label,
                  hostId: ownerHostId,
                },
                target: { epicId: identity.taskId },
                // A chip is a button: there is no double-click on it to promote a
                // preview, so `single` would leave the tile evictable by the next one.
                gesture: "explicit",
                modifiers,
                placement: null,
                dedupe: true,
                source: "direct_ui",
              },
              "user",
            );
            return;
          }
          case "open-elsewhere":
            // The request names the public id and never the address: the task
            // it lands on asks again and opens by what it is told.
            navigateToTabIntent(
              navigate,
              fromTracyTranscript(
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
                tracyOrigin,
              ),
              undefined,
            );
            return;
        }
      };
      if (askClient === null) {
        if (!offline) {
          toast.error(AGENT_NOT_CHECKED_NOTICE);
          return;
        }
        act(
          decideOfflineAgentChipClick({
            shown,
            source,
            legacyWinner: readLegacyWinner(),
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
        return;
      }
      asking.current = true;
      pendingClicks.current.add(click);
      // Once started, a re-check that cannot answer opens nothing: there is
      // no second, unpinned attempt.
      void reaskAgentReference(askClient, askedTaskId, askedText, click.signal)
        .then(async (reask) => {
          if (click.signal.aborted) return;
          if (reask.kind === "fault") {
            toastFromHostError(reask.error, AGENT_NOT_CHECKED_NOTICE);
            return;
          }
          // The task as it stands when asked, not at the click: the re-check,
          // and the wait for the serving peer below, may outlast a move of the
          // session to another host.
          const taskHostNow = (): string | null =>
            handle === null
              ? null
              : (getEpicSessionHandleHostId(handle) ?? canvasHostId);
          const decide = (
            servingChatSubscribeVersion: SchemaVersion | null,
          ): AgentOpenVerdict | null => {
            const taskHostId = taskHostNow();
            const sameTask =
              handle !== null && handle.epicId === shown.identity.taskId;
            // The open task's list cannot be read against a host not yet
            // known, and the collision rule needs it.
            if (sameTask && taskHostId === null) return null;
            const openTask: OpenTaskView | null =
              handle === null || taskHostId === null
                ? null
                : {
                    epicId: handle.epicId,
                    matchFor: (agent) =>
                      listedAgentMatch(
                        handle.store.getState(),
                        agent,
                        taskHostId,
                      ),
                    hasOpenChatTile: (chatId, hostId) =>
                      hasOpenChatTileAt(useEpicCanvasStore.getState(), {
                        epicId: handle.epicId,
                        chatId,
                        hostId,
                      }),
                  };
            return decideAgentChipClick({
              shown,
              source,
              legacyWinner: readLegacyWinner(),
              now: reask.kind === "answered" ? reask.response : null,
              openTask,
              servingChatSubscribeVersion,
            });
          };
          // Decided first with no line known. Only an open that files an
          // expectation depends on the serving peer's line; every other
          // verdict (a refusal, another task, a tile focused as it is) is
          // acted on at once.
          const unlined = decide(null);
          if (unlined === null) {
            toast.error(AGENT_NOT_CHECKED_NOTICE);
            return;
          }
          if (unlined.kind !== "open-here" || unlined.expected === null) {
            act(unlined);
            return;
          }
          // The chat's serving state is kept on the witness until the open is
          // decided, so the peer read again after the wait below is current.
          const decided = new AbortController();
          try {
            const readServing = (): Promise<ChatServingForOpen> =>
              readChatServingForOpen({
                chat: {
                  hostId: shown.ownerHostId,
                  epicId: shown.identity.taskId,
                  chatId: shown.identity.chatId,
                },
                witness: servingWitness,
                readFacts: () => ({
                  chatHost: directory?.findById(shown.ownerHostId) ?? null,
                  listedStore: handle?.store ?? null,
                  listHostId: taskHostNow(),
                }),
                subscribeFacts: (listener) => {
                  const offDirectory = directory?.onChange(listener) ?? null;
                  const offStore = handle?.store.subscribe(listener) ?? null;
                  return () => {
                    offDirectory?.dispose();
                    offStore?.();
                  };
                },
                signal: click.signal,
                retainUntil: decided.signal,
              });
            // The line that matters is the one of the peer the tile will
            // dial: the chat's host while it is live, the pool at rest.
            const serving = await readServing();
            if (serving.kind === "aborted") return;
            if (serving.kind === "unserved") {
              act({ kind: "not-checked" });
              return;
            }
            // The line a subscribe on that peer negotiates, from its stream
            // handshake. Not known yet: bring the peer's shared session to
            // the end of one attach attempt, which records it, and read it
            // then. A peer that stopped serving the chat meanwhile is not the
            // one the tile will dial: not checked. The open is decided once,
            // on a known line; a peer whose handshake names no
            // `chat.subscribe` line is not checked.
            let line = getNegotiatedStreamMethodVersion(
              serving.hostId,
              "chat.subscribe",
            );
            if (line === null) {
              await settleSharedSessionAttempt(serving.hostId, click.signal);
              const servingNow = await readServing();
              if (servingNow.kind === "aborted") return;
              if (
                servingNow.kind !== "served" ||
                servingNow.hostId !== serving.hostId
              ) {
                act({ kind: "not-checked" });
                return;
              }
              line = getNegotiatedStreamMethodVersion(
                serving.hostId,
                "chat.subscribe",
              );
            }
            if (line === null) {
              act({ kind: "not-checked" });
              return;
            }
            act(decide(line) ?? { kind: "not-checked" });
          } finally {
            decided.abort();
          }
        })
        .finally(() => {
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
      offline,
      handle,
      canvasHostId,
      servingWitness,
      settleSharedSessionAttempt,
      directory,
      openTile,
      navigate,
      tracyOrigin,
    ],
  );
}
