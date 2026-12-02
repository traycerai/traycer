import { useNavigate } from "@tanstack/react-router";
import { useCallback, useRef, type MouseEvent } from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useTracyTranscriptOrigin } from "@/components/bots/tracy-transcript-origin-context";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { reaskAgentReference } from "@/hooks/agent/use-agent-reference-query";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  readHostMethodSchemaVersion,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import {
  hasOpenChatTileAt,
  setChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { fromTracyTranscript } from "@/lib/tab-navigation/intents";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  AGENT_NOT_CHECKED_NOTICE,
  AGENT_NOT_IDENTIFIED_NOTICE,
  decideAgentChipClick,
  decideOfflineAgentChipClick,
  listedAgentRecord,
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
 * not have the method, takes {@link decideOfflineAgentChipClick}. A re-check
 * that cannot answer is not tried again. `shown` is the agent as the chip
 * stands at the click: the host's draw-time answer, or the list's row read then.
 */
export function useAgentAddressOpen(args: {
  readonly source: AgentChipSource;
  /** Whether the app's old lookup names this same chat for the text. */
  readonly legacyWinner: boolean;
  readonly askedTaskId: string;
  readonly askedText: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly label: string;
}): (event: MouseEvent<HTMLButtonElement>, shown: ReferencedAgent) => void {
  const { source, legacyWinner, askedTaskId, askedText, hostClient, label } =
    args;
  const handle = useMaybeOpenEpicHandle();
  const canvasHostId = useCanvasHostId();
  const { openTile } = useEpicTileNavigation();
  const navigate = useNavigate();
  const tracyOrigin = useTracyTranscriptOrigin();
  const readiness = useReactiveHostReadiness(hostClient);
  const supported = useHostMethodSupport(readiness.hostId, METHOD) === true;
  const online = hostClient !== null && readiness.isReady && supported;
  // One click at a time: a second press while the first is asking again
  // would open the tile twice.
  const asking = useRef(false);

  return useCallback(
    (event: MouseEvent<HTMLButtonElement>, shown: ReferencedAgent): void => {
      event.preventDefault();
      event.stopPropagation();
      if (asking.current) return;
      const modifiers = modifiersFromMouseEvent(event);
      const act = (verdict: AgentOpenVerdict): void => {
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
      if (!online) {
        act(decideOfflineAgentChipClick({ shown, source, legacyWinner }));
        return;
      }
      asking.current = true;
      void reaskAgentReference(hostClient, askedTaskId, askedText)
        .then((reask) => {
          if (reask.kind === "fault") {
            toastFromHostError(reask.error, AGENT_NOT_CHECKED_NOTICE);
            return;
          }
          const sameTask =
            handle !== null && handle.epicId === shown.identity.taskId;
          // The open task's list cannot be read against a host not yet known,
          // and the collision rule needs it.
          if (sameTask && canvasHostId === null) {
            toast.error(AGENT_NOT_CHECKED_NOTICE);
            return;
          }
          const openTask: OpenTaskView | null =
            handle === null || canvasHostId === null
              ? null
              : {
                  epicId: handle.epicId,
                  listedFor: (chatId) =>
                    listedAgentRecord(
                      handle.store.getState(),
                      chatId,
                      canvasHostId,
                    ),
                  hasOpenChatTile: (chatId, hostId) =>
                    hasOpenChatTileAt(useEpicCanvasStore.getState(), {
                      epicId: handle.epicId,
                      chatId,
                      hostId,
                    }),
                };
          act(
            decideAgentChipClick({
              shown,
              source,
              legacyWinner,
              now: reask.kind === "answered" ? reask.response : null,
              openTask,
              servingChatSubscribeVersion: readHostMethodSchemaVersion(
                shown.ownerHostId,
                "chat.subscribe",
              ),
            }),
          );
        })
        .finally(() => {
          asking.current = false;
        });
    },
    [
      source,
      legacyWinner,
      askedTaskId,
      askedText,
      hostClient,
      label,
      online,
      handle,
      canvasHostId,
      openTile,
      navigate,
      tracyOrigin,
    ],
  );
}
