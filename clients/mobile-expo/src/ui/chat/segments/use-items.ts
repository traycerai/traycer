import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  courierBotDoing,
  type CourierBotDoing,
} from "@/components/courier/courier-bot-doing";
import { usePublishCourierThreadSummary } from "@/components/courier/courier-thread-summary";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import { useRegionShown } from "@/lib/layout-overrides";
import { foldHoldsRowId, type OldHistoryCut } from "@/lib/chat/old-history-cut";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { isTailHydrated } from "@/stores/chats/transcript-window";
import type {
  Chat,
  ComputerClient,
  Thread,
  TranscriptRecords,
  TranscriptSource,
} from "../../../client";
import { sampleUserId } from "../../../live/sample/records";
import { useCollaborators, type TaskPeople } from "../task-people";
import { useLiveTranscript } from "./context";
import { openingLabel } from "./delivery";
import { TranscriptItems, type ListItem } from "./items";
import { useHistoryFact, useOldHistoryCut } from "./old-history";
import { useUnseen } from "./unseen";
import { TranscriptView, type View } from "./view-rows";
import { useSession } from "./work/session";

const NO_LABELS = new Map<string, never>();

/** The chat's records, at most once a frame however fast a reply streams. */
function useRecords(source: TranscriptSource): TranscriptRecords {
  const [records, setRecords] = useState(() => source.getSnapshot());
  useEffect(() => {
    let frame: number | null = null;
    const publish = () => {
      frame = null;
      setRecords(source.getSnapshot());
    };
    publish();
    const stop = source.subscribe(() => {
      frame ??= requestAnimationFrame(publish);
    });
    return () => {
      stop();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [source]);
  return records;
}

export interface Laid extends Omit<View, "rows"> {
  readonly items: ReadonlyArray<ListItem>;
  /** `items` for the list engine: see `TranscriptItems.places`. */
  readonly places: ReadonlyArray<ListItem>;
  readonly layout: TranscriptItems;
  readonly records: TranscriptRecords;
  readonly doing: CourierBotDoing;
  /** Which messages are from before bots in tasks. */
  readonly cut: OldHistoryCut | null;
  readonly toggleFold: () => void;
  /** Opens the older conversation if this row is in it. False when not. */
  readonly unfoldFor: (rowId: string) => boolean;
}

/** Everything the list draws, from the chat's records. */
export function useItems({
  thread,
  computer,
  taskId,
  chat,
  focused,
  people,
}: {
  thread: Thread;
  computer: ComputerClient;
  taskId: string;
  chat: Chat;
  focused: boolean;
  people: TaskPeople;
}): Laid {
  const records = useRecords(thread.records);
  const viewer = computer.remote?.userId ?? sampleUserId;
  const shared = records.messages.some(
    (message) =>
      message.role === "user" &&
      message.sender.type === "user" &&
      message.sender.userId !== viewer,
  );
  const collaborators = useCollaborators(computer, taskId, shared);
  const display = useMemo(
    () =>
      renderedMessagesDisplayContext(
        {
          profile: { userId: viewer, userName: "", email: "" },
          collaborators,
          modelLabels: NO_LABELS,
          modelReasoningLabels: NO_LABELS,
          modelServiceTierLabels: NO_LABELS,
        },
        () => null,
        null,
      ),
    [collaborators, viewer],
  );
  const drawn = useRenderedMessages(
    {
      ...records,
      epicId: taskId,
      ownerId: chat.id,
      ownerKind: "chat",
      viewTabId: chat.id,
    },
    display,
  );
  const opening = useSession((state) => state.messageDelivery);
  const rendered = useMemo(() => {
    const label = openingLabel(opening, focused);
    return opening === null || label === null
      ? drawn
      : drawn.map((message) =>
          message.id === opening.messageId && message.statusLabel === null
            ? { ...message, statusLabel: label }
            : message,
        );
  }, [drawn, focused, opening]);
  const queuePauseReasonSupported = useSession(
    (state) => state.queuePauseReasonProtocolSupported,
  );
  const [view] = useState(() => new TranscriptView());
  const [layout] = useState(() => new TranscriptItems());
  const { window, judgingApprovalIds, backgroundToolBlockIds } = records;
  usePublishCourierThreadSummary({
    key:
      chat.kind === "thread"
        ? { hostId: computer.remote?.hostId ?? null, chatId: chat.id }
        : null,
    loaded: useSession((state) => state.snapshotLoaded) ?? false,
    messages: rendered,
    judgingApprovalIds,
    transcriptWindow: window,
  });
  const cut = useOldHistoryCut({
    chatId: chat.id,
    fact: useHistoryFact(people),
    messages: rendered,
    window,
  });
  const bubbles = focused && cut?.kind !== "whole";
  const [unfolded, setUnfolded] = useState(false);
  const fold = useMemo(
    () => (bubbles && cut !== null ? { cut, open: unfolded } : null),
    [bubbles, cut, unfolded],
  );
  const toggleFold = useCallback(() => setUnfolded((open) => !open), []);
  const folded = useRef({ fold, messages: rendered, window });
  useLayoutEffect(() => {
    folded.current = { fold, messages: rendered, window };
  });
  const unfoldFor = useCallback((rowId: string) => {
    const { fold: held, ...chatNow } = folded.current;
    if (
      held === null ||
      held.open ||
      !foldHoldsRowId({ cut: held.cut, ...chatNow }, rowId)
    )
      return false;
    setUnfolded(true);
    return true;
  }, []);
  const online = useSession(
    ({ connectionStatus, snapshotLoaded }) =>
      snapshotLoaded && connectionStatus === "open",
  );
  const unseen = useUnseen({
    chatId: chat.id,
    updatedAt:
      chat.kind === "bot" || chat.kind === "thread" ? people.updatedAt : null,
    messages: rendered,
    current: online === true && (window === null || isTailHydrated(window)),
  });
  const { rows, reactions, placements } = useMemo(
    () =>
      view.build({
        rendered,
        window,
        focused: bubbles,
        fold,
        judgingApprovalIds,
        exchangePeers: people.peers,
      }),
    [bubbles, fold, judgingApprovalIds, people.peers, rendered, view, window],
  );
  const timed = useRegionShown("timestamps");
  const hideReasoning = !useRegionShown("thinking");
  const items = useMemo(
    () =>
      layout.build(
        rows,
        {
          focused: bubbles,
          cut: bubbles ? cut : null,
          timed,
          hideReasoning,
          backgroundToolBlockIds,
          queuePauseReasonSupported,
        },
        bubbles ? unseen : null,
      ),
    [
      backgroundToolBlockIds,
      bubbles,
      cut,
      hideReasoning,
      layout,
      queuePauseReasonSupported,
      rows,
      timed,
      unseen,
    ],
  );
  const live = useLiveTranscript();
  useLayoutEffect(() => live.set({ messages: rendered }), [live, rendered]);
  useLayoutEffect(() => layout.publish(), [items, layout]);
  const turnId = useSession((state) => state.activeTurn?.turnId ?? null);
  const doing = useMemo(
    () => courierBotDoing(rendered, turnId, people.kindOf),
    [people.kindOf, rendered, turnId],
  );
  return {
    items,
    places: layout.places,
    layout,
    reactions,
    placements,
    records,
    doing,
    cut,
    toggleFold,
    unfoldFor,
  };
}
