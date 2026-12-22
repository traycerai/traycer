import { use, type ReactNode } from "react";
import type { StoreApi } from "zustand/vanilla";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useUnreadReply } from "@/components/notifications/notification-indicator-context";
import {
  APPROVAL_TONE,
  DONE_TONE,
  FAILURE_TONE,
  INTERVIEW_TONE,
} from "@/components/notifications/notification-indicator-tones";
import { LabelledStatusDot } from "@/components/notifications/status-dot";
import type { StatusGlyphStatus } from "@/components/notifications/status-glyph";
import { useOpenEpicId } from "@/lib/epic-selectors";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import {
  BotTabStatesContext,
  sameBotTabState,
  type BotTabMark,
  type BotTabState,
  type BotTabStates,
} from "./bot-tab-state";
import {
  useTabLiveChatTarget,
  useTabShowsOwnLiveChat,
} from "./use-bot-tab-live-chat";

const MARK_LABEL: Readonly<Record<BotTabMark, string>> = {
  failed: "Failed",
  reply: "Needs you",
  approval: "Needs you",
  working: "Running",
};

const MARK_STATUS: Readonly<Record<BotTabMark, StatusGlyphStatus>> = {
  failed: FAILURE_TONE,
  reply: INTERVIEW_TONE,
  approval: APPROVAL_TONE,
  working: "running",
};

/**
 * A bot's state as a dot after its desktop canvas tab's title, only where
 * the tab draws the viewer's own live chat of the bot: its mark, else
 * "Unread" for a reply the person has not read. Outside a desktop canvas the
 * tab draws none.
 */
export function BotTabStateDot(props: {
  /** The live chat tile the tab shows. */
  readonly tile: EpicArtifactRef;
}): ReactNode {
  const store = use(BotTabStatesContext);
  if (store === null) return null;
  return <BotTabStateDotBody store={store} tile={props.tile} />;
}

function BotTabStateDotBody(props: {
  readonly store: StoreApi<BotTabStates>;
  readonly tile: EpicArtifactRef;
}): ReactNode {
  const { tile } = props;
  const epicId = useOpenEpicId();
  const state = useStoreWithEqualityFn(
    props.store,
    (states): BotTabState | null => states.get(tile.id) ?? null,
    sameBotTabState,
  );
  // An idle bot is absent from the sparse marks: its live row decides
  // whether the tab draws the viewer's own live chat, as a thread's does.
  const target = useTabLiveChatTarget(tile, state);
  const ownLiveChat = useTabShowsOwnLiveChat(epicId, tile, target);
  const unread = useUnreadReply({ epicId, chatId: tile.id }, tile.hostId);
  if (!ownLiveChat) return null;
  if (state !== null) {
    return (
      <LabelledStatusDot
        status={MARK_STATUS[state.mark]}
        label={MARK_LABEL[state.mark]}
        testId="bot-tab-state-dot"
      />
    );
  }
  if (!unread) return null;
  return (
    <LabelledStatusDot
      status={DONE_TONE}
      label="Unread"
      testId="bot-tab-state-dot"
    />
  );
}
