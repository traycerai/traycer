import type {
  EpicArtifactRef,
  PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import type { GuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { markOwnerlessReferenceTile } from "@/lib/chats/chat-open-expectations";
import {
  ChatServingWitnessContext,
  type ChatServingForOpen,
  readChatServingForOpen,
  readChatServingNow,
} from "@/lib/chats/chat-serving-witness";
import { useHostBinding } from "@/lib/host";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { Bot } from "lucide-react";
import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  type MouseEvent,
} from "react";
import { toast } from "sonner";
import {
  resolveAgentReference,
  type AgentTreeRecord,
  type ListedChatRow,
} from "@/components/chat/agent-reference-resolution";
import { TaskReferenceChip } from "@/components/chat/task-reference-chip";
import { AGENT_NOT_IDENTIFIED_NOTICE } from "@/components/chat/located-agent-open";
import { referenceIdAsWritten } from "@/components/chat/reference-id-as-written";
import { useAgentAddressOpen } from "@/components/chat/use-agent-address-open";
import {
  legacyWinnerAt,
  listedChatAtClick,
  listedChipStillNamedAt,
  useListedChatRows,
} from "@/components/chat/use-listed-chat-rows";
import {
  AGENT_REFERENCE_OWNER_UNKNOWN_NOTICE,
  AGENT_LOOKUP_UNAVAILABLE_NOTICE,
  AGENT_MATCH_UNAVAILABLE_NOTICE,
} from "@/lib/chats/address-open-notices";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import type { PointerDragSource } from "@/components/epic-canvas/dnd/use-pointer-drag-source";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { useOpenEpicId } from "@/lib/epic-selectors";
import { useOptionalHostClient } from "@/lib/host/runtime";
import { REFERENCE_CHIP_BUTTON } from "@/components/ui/reference-chip-styles";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
import { cn } from "@/lib/utils";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

interface AgentReferenceChipProps {
  readonly agentId: string;
  readonly display: "text" | "code";
}

/**
 * Markdown turns any id-shaped token into one of these. A chat or
 * terminal agent of the open epic it names wins (`resolveAgentReference`);
 * otherwise it is a task's or another task's agent's chip, or the id as
 * written ({@link TaskReferenceChip}), which is also all it can be with no
 * open epic behind it (the layout editor's sample transcript). A token that
 * names more than one of the open epic's agents is drawn as written at once:
 * no task or agent is looked up for it.
 */
export function AgentReferenceChip(props: AgentReferenceChipProps) {
  return (
    <EpicSessionGate fallback={notAnAgent(props)}>
      <ResolvedAgentReferenceChip {...props} />
    </EpicSessionGate>
  );
}

function ResolvedAgentReferenceChip(props: AgentReferenceChipProps) {
  const chats = useListedChatRows();
  const epicId = useOpenEpicId();
  const resolution = resolveAgentReference({
    referenceId: props.agentId,
    chats,
  });

  switch (resolution.kind) {
    case "none":
      return notAnAgent(props);
    case "tie":
    case "pending-move":
      return referenceIdAsWritten(props.agentId, props.display);
    case "listed-chat":
      return (
        <ListedChatReferenceButton
          // A different chat drawn under the same text is a different chip:
          // the one it replaces unmounts, and its pending clicks abort. An
          // owner landing on the same chat keeps the chip, so a click made
          // just before is checked by that owner's row.
          key={resolution.chat.record.id}
          drawn={resolution.chat}
          epicId={epicId}
          askedText={props.agentId}
          label={resolution.label}
        />
      );
  }
}

/** Opens a chat whose chip can only be validated against the current task. */
function useDirectAgentOpen(
  agent: AgentTreeRecord,
  epicId: string,
): (event: MouseEvent<HTMLButtonElement>, stillDirect: () => boolean) => void {
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const handle = useOpenEpicHandle();
  const directory = useHostBinding()?.directory ?? null;
  const witness = use(ChatServingWitnessContext);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => pending.current?.abort(),
    [agent.id, epicId, handle],
  );
  const buildOpenRef = useEpicAgentOpenRef({
    epicId,
    nodeId: agent.id,
    name: agent.name,
  });
  // Build the reference from the latest committed projection after the wait.
  const latestOpenRef = useRef(buildOpenRef);
  useLayoutEffect(() => {
    latestOpenRef.current = buildOpenRef;
  }, [buildOpenRef]);
  return useCallback(
    (event, stillDirect) => {
      if (pending.current !== null && !pending.current.signal.aborted) return;
      const modifiers = modifiersFromMouseEvent(event);
      const intentFor = (node: EpicArtifactRef | PublishedChatTileRef) => ({
        node,
        target: { epicId },
        gesture: "explicit" as const,
        modifiers,
        placement: null,
        dedupe: true,
        source: "direct_ui" as const,
      });
      const open = (node: EpicArtifactRef | PublishedChatTileRef): void => {
        const { placement } = openTileReportingPlacement(
          intentFor(node),
          "user",
        );
        if (placement.kind === "created") {
          markOwnerlessReferenceTile(placement.instanceId);
        }
      };
      const node = latestOpenRef.current();
      const chat = { epicId, chatId: node.id, hostId: node.hostId };
      const readFacts = () => ({
        chatHost: directory?.findById(chat.hostId) ?? null,
        listedStore: handle.store,
        listHostId: getEpicSessionHandleHostId(handle),
      });
      const control = new AbortController();
      pending.current = control;
      const place = (peer: ChatServingForOpen | null): void => {
        if (control.signal.aborted || !stillDirect()) return;
        const latest = latestOpenRef.current();
        if (
          latest.id !== chat.chatId ||
          latest.hostId !== chat.hostId ||
          latest.type !== node.type
        ) {
          toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
          return;
        }
        if (peer?.kind !== "served") {
          toast.error(AGENT_LOOKUP_UNAVAILABLE_NOTICE);
          return;
        }
        if (latest.type !== "chat") {
          toast.error(AGENT_MATCH_UNAVAILABLE_NOTICE);
          return;
        }
        if (peer.hostId !== POOL_HOST_ID) {
          open(latest);
          return;
        }
        toast.error(AGENT_REFERENCE_OWNER_UNKNOWN_NOTICE);
      };
      const readServingNow = () =>
        readChatServingNow({ chat, witness, readFacts });
      const current = readServingNow();
      if (current !== null) {
        try {
          place(current);
        } finally {
          pending.current = null;
        }
        return;
      }
      void readChatServingForOpen({
        chat,
        witness,
        readFacts,
        subscribeFacts: (listener) => {
          const offDirectory = directory?.onChange(listener);
          const offStore = handle.store.subscribe(listener);
          return () => {
            offDirectory?.dispose();
            offStore();
          };
        },
        signal: control.signal,
        retainUntil: control.signal,
      })
        .then(() => place(readServingNow()))
        .finally(() => {
          control.abort();
          if (pending.current === control) pending.current = null;
        });
    },
    [directory, epicId, handle, openTileReportingPlacement, witness],
  );
}

/**
 * A chat of the open task the list names, `drawn` from its row. What a click
 * does is decided at the click against that row ({@link listedChatAtClick}): a
 * chat at an address opens once this computer's host confirms it
 * ({@link useAgentAddressOpen}); a chat that still has no owner on record, and
 * whose storage id still matches the text, has no address to check and opens
 * directly, the one click that skips the check.
 */
function ListedChatReferenceButton(props: {
  readonly drawn: ListedChatRow;
  readonly epicId: string;
  readonly askedText: string;
  readonly label: string;
}) {
  const { drawn, epicId, askedText } = props;
  const { record } = drawn;
  const handle = useOpenEpicHandle();
  const hostClient = useOptionalHostClient();
  const openDirectly = useDirectAgentOpen(record, epicId);
  const openByAddress = useAgentAddressOpen({
    source: "list",
    askedTaskId: epicId,
    askedText,
    hostClient,
    label: props.label,
  });
  const onOpen = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const readListedWinner = (
        ownerUserId: string,
        ownerHostId: string,
        allowPublicId: boolean,
      ): boolean => {
        const state = handle.store.getState();
        const input = {
          state,
          text: askedText,
          chatId: record.id,
        };
        return (
          (allowPublicId || legacyWinnerAt(input)) &&
          listedChipStillNamedAt({
            ...input,
            ownerUserId,
            hostId: ownerHostId.length > 0 ? ownerHostId : null,
          })
        );
      };
      const readRow = () =>
        listedChatAtClick({
          state: handle.store.getState(),
          epicId,
          drawn,
          askedText,
        });
      const row = readRow();
      switch (row.kind) {
        case "gone":
          toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
          return;
        case "ownerless":
          openDirectly(event, () => {
            const current = readRow();
            if (current.kind === "owned") {
              openByAddress(event, current.shown, (allowPublicId) =>
                readListedWinner(
                  current.shown.identity.ownerUserId,
                  current.shown.ownerHostId,
                  allowPublicId,
                ),
              );
              return false;
            }
            if (
              current.kind === "ownerless" &&
              listedChipStillNamedAt({
                state: handle.store.getState(),
                text: askedText,
                chatId: record.id,
                ownerUserId: null,
                hostId: null,
              })
            )
              return true;
            toast.error(AGENT_NOT_IDENTIFIED_NOTICE);
            return false;
          });
          return;
        case "owned":
          openByAddress(event, row.shown, (allowPublicId) =>
            readListedWinner(
              row.shown.identity.ownerUserId,
              row.shown.ownerHostId,
              allowPublicId,
            ),
          );
          return;
      }
    },
    [handle, epicId, drawn, askedText, record.id, openDirectly, openByAddress],
  );
  // A teammate's chat opens only once this computer has checked it.
  const own =
    drawn.projectionOwnerUserId !== undefined &&
    drawn.projectionOwnerUserId === drawn.ownerUserId;
  const drag = useTaskChatNameDrag({
    chatId: own ? record.id : null,
    hostId: record.hostId,
    jump: null,
  });
  return (
    <AgentReferenceButton
      agent={record}
      drag={drag}
      ownerUserId={drawn.ownerUserId}
      harnessId={drawn.listedHarnessId}
      label={props.label}
      // The label only: neither the storage id nor the public id is shown.
      tooltip={props.label}
      onOpen={onOpen}
    />
  );
}

/**
 * The chip itself, inside its tooltip: the tooltip's trigger hands its props
 * and ref to its direct child, which has to be the button that takes them.
 */
function AgentReferenceButton(props: {
  readonly agent: AgentTreeRecord;
  readonly ownerUserId: string | null;
  /** The drawn row's own harness, never one looked up by the bare chat id. */
  readonly harnessId: GuiHarnessId | null;
  readonly label: string;
  readonly tooltip: string;
  readonly drag: PointerDragSource;
  readonly onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { harnessId } = props;
  const { setNodeRef, onPointerDown, isDragging, cursorClass } = props.drag;
  const fallbackIcon =
    harnessId === null ? (
      <Bot className="size-3 shrink-0" aria-hidden />
    ) : (
      <HarnessIcon harnessId={harnessId} className="size-3 shrink-0" />
    );
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        ref={setNodeRef}
        onPointerDown={onPointerDown}
        type="button"
        onClick={props.onOpen}
        onAuxClick={onMiddleClick(props.onOpen)}
        className={cn(
          REFERENCE_CHIP_BUTTON,
          cursorClass,
          isDragging && "opacity-60",
        )}
        // Its name is a word of the reply it stands in.
        data-find-include="true"
        data-agent-reference={props.agent.id}
        // Excluded from quote selection: it's an interactive chip inside quotable
        // prose, so a drag across it must not append its label as quoted text.
        data-quote-exclude=""
      >
        <TaskChatMark
          chat={{
            chatId: props.agent.id,
            ownerUserId: props.ownerUserId,
            hostId: props.agent.hostId,
          }}
          className="size-3"
          mascotSize={12}
          fallback={fallbackIcon}
        />
        <span className="truncate">{props.label}</span>
      </button>
    </TooltipWrapper>
  );
}

function notAnAgent(props: AgentReferenceChipProps) {
  return (
    <TaskReferenceChip referenceId={props.agentId} display={props.display} />
  );
}
