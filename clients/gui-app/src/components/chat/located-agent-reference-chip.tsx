import { useNavigate } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";
import { useCallback, useRef, type MouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useTracyTranscriptOrigin } from "@/components/bots/tracy-transcript-origin-context";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import {
  reaskAgentReference,
  useAgentReferenceQuery,
} from "@/hooks/agent/use-agent-reference-query";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { readHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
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
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";
import { TraycerReferenceChip } from "@/markdown/components/traycer-reference-chip";
import { useTraycerReferenceOpenHandler } from "@/markdown/components/use-traycer-reference-open";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  AGENT_NOT_CHECKED_NOTICE,
  AGENT_NOT_IDENTIFIED_NOTICE,
  decideLocatedAgentClick,
  listedAgentRecord,
  type OpenTaskView,
} from "./located-agent-open";

/**
 * A complete id that named no agent of the open task, no held thread and no
 * task: the agent whose public id it is, in whichever task the viewer can read
 * (`agent.resolveReference`, `exact-public`), drawn as the chip a
 * `<traycer-chat>` tag draws. Anything else (a `none` answer, a computer
 * without the method, the read pending or failed) draws `fallback`.
 *
 * A chat opens by address: the click asks again, and the tile it opens tells
 * the serving host which chat it expects (`decideLocatedAgentClick`). A
 * terminal agent opens as a `<traycer-chat>` tag does.
 */
export function LocatedAgentReferenceChip(props: {
  readonly publicId: string;
  /** The surface's host, which answers for the computer the surface is on. */
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly fallback: ReactNode;
}): ReactNode {
  const lookup = useAgentReferenceQuery({
    client: props.hostClient,
    text: props.publicId,
  });
  const result = lookup.data?.result;
  if (result === undefined || result.match !== "exact-public") {
    return props.fallback;
  }
  const { agent } = result;
  const label = titleOrUntitled(agent.title);
  if (agent.tenantKind === "tui-agent") {
    return <TerminalAgentButton agent={agent} label={label} />;
  }
  return (
    <ChatAgentButton
      agent={agent}
      askedText={props.publicId}
      hostClient={props.hostClient}
      label={label}
    />
  );
}

function TerminalAgentButton(props: {
  readonly agent: ReferencedAgent;
  readonly label: string;
}): ReactNode {
  const { onOpen, sameEpicNodeRef } = useTraycerReferenceOpenHandler({
    epicId: props.agent.identity.taskId,
    nodeId: props.agent.identity.chatId,
    requiresNode: true,
  });
  return (
    <TraycerReferenceChip
      icon={<MessageSquare className="size-3.5" aria-hidden />}
      title={props.label}
      refKind="chat"
      onOpen={onOpen}
      sameEpicNodeRef={sameEpicNodeRef}
      epicId={props.agent.identity.taskId}
    >
      {props.label}
    </TraycerReferenceChip>
  );
}

function ChatAgentButton(props: {
  readonly agent: ReferencedAgent;
  readonly askedText: string;
  readonly hostClient: HostClient<HostRpcRegistry>;
  readonly label: string;
}): ReactNode {
  const { agent, askedText, hostClient, label } = props;
  const handle = useMaybeOpenEpicHandle();
  const canvasHostId = useCanvasHostId();
  const { openTile } = useEpicTileNavigation();
  const navigate = useNavigate();
  const tracyOrigin = useTracyTranscriptOrigin();
  // One click at a time: a second press while the first is asking again
  // would open the tile twice.
  const asking = useRef(false);

  const onOpen = useCallback(
    (event: MouseEvent<HTMLButtonElement>): void => {
      event.preventDefault();
      event.stopPropagation();
      if (asking.current) return;
      asking.current = true;
      const modifiers = modifiersFromMouseEvent(event);
      void reaskAgentReference(hostClient, askedText)
        .then((reask) => {
          if (reask.kind === "fault") {
            toastFromHostError(reask.error, AGENT_NOT_CHECKED_NOTICE);
            return;
          }
          const sameTask =
            handle !== null && handle.epicId === agent.identity.taskId;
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
          const verdict = decideLocatedAgentClick({
            shown: agent,
            now: reask.kind === "answered" ? reask.response : null,
            openTask,
            servingChatSubscribeVersion: readHostMethodSchemaVersion(
              agent.ownerHostId,
              "chat.subscribe",
            ),
          });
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
                  gesture: "single",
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
              // The request names the proved public id and never the address:
              // the task it lands on asks again and opens by what it is told.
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
        })
        .finally(() => {
          asking.current = false;
        });
    },
    [
      agent,
      askedText,
      hostClient,
      label,
      handle,
      canvasHostId,
      openTile,
      navigate,
      tracyOrigin,
    ],
  );

  return (
    <TraycerReferenceChip
      icon={<MessageSquare className="size-3.5" aria-hidden />}
      title={props.label}
      refKind="chat"
      onOpen={onOpen}
      sameEpicNodeRef={null}
      epicId={agent.identity.taskId}
    >
      {label}
    </TraycerReferenceChip>
  );
}
