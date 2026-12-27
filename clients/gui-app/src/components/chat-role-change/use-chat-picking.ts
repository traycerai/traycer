import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  useOfferedPlacesOf,
  type OfferedPlaces,
} from "@/components/chat-role-change/use-offered-places-of";
import {
  pickedTogether,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicStore } from "@/hooks/use-epic-store";
import { lastPress } from "@/lib/chat-role-change/change-chat-role";
import { isThere } from "@/lib/chat-role-change/plan-role-changes";
import {
  roleChangeKey,
  subscribeDoneChange,
  useHeadingWord,
  useRoleChangeStore,
  type DoneChange,
} from "@/lib/chat-role-change/role-change-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** Which chats of a window are picked together, and what they can become. */
export interface ChatPicking {
  readonly offered: OfferedPlaces;
  readonly pickable: ReadonlySet<string>;
  /** None when fewer than two are. */
  readonly picked: readonly ChatProjection[];
  /** Whether they were picked after what the heading has to say. */
  readonly areLatest: boolean;
  readonly change: (view: BeforeNowState) => void;
  /** Lights this chat alone when others are picked. */
  readonly pickNoOthers: (chatId: string) => void;
}

/** Picking in a window that lists the chats of the task around. */
export function useChatPicking(
  epicId: string,
  view: BeforeNowState,
  onViewChange: (view: BeforeNowState) => void,
): ChatPicking {
  const { allIds, byId } = useEpicStore((state) => state.chats);
  const chats = useMemo(() => allIds.map((id) => byId[id]), [allIds, byId]);
  const offered = useOfferedPlacesOf(epicId, chats);
  const personId = useCloudChatViewerId();
  const pickable = useRoleChangeStore(
    useShallow(
      ({ changes }) =>
        new Set(
          [...offered.keys()].filter(
            (id) =>
              changes.get(roleChangeKey(personId, epicId, id))?.kind !==
              "on-its-way",
          ),
        ),
    ),
  );
  const [pressesBefore, setPressesBefore] = useState(lastPress);
  const word = useHeadingWord(epicId);
  const isSaid = word !== null && (word.done ?? word.stopped) !== null;
  const task = useOpenEpicHandle().store;
  const showDone = useEffectEvent((done: DoneChange) => {
    const state = task.getState();
    const arePickedSince = done.order <= pressesBefore;
    const left = view.lit?.chatIds.filter((id) => {
      const chat = chatRow(state.chats.byId, id);
      return (
        chat !== null && (arePickedSince || !isThere(state, chat, done.place))
      );
    });
    onViewChange(afterChange(view, done, left ?? []));
  });
  useEffect(
    () =>
      subscribeDoneChange(epicId, (done) => {
        showDone(done);
      }),
    [epicId],
  );
  const picked = pickedTogether(view, pickable).map((id) => byId[id]);
  const change = (next: BeforeNowState): void => {
    if (next.lit !== view.lit) setPressesBefore(lastPress());
    onViewChange(next);
  };
  return {
    offered,
    pickable,
    picked,
    areLatest: !isSaid || word.order <= pressesBefore,
    change,
    pickNoOthers: (chatId) => {
      if (picked.length > 1)
        change({ ...view, lit: { chatIds: [chatId], from: "now" } });
    },
  };
}

/**
 * Lights what was changed, or `left`: those picked together that did not get
 * there, or were picked for something else by now.
 */
function afterChange(
  { lit, open }: BeforeNowState,
  { chatId, others, place }: DoneChange,
  left: readonly string[],
): BeforeNowState {
  return {
    lit:
      lit !== null && lit.chatIds.length > 1 && left.length > 0
        ? { ...lit, chatIds: left }
        : { chatIds: [chatId, ...others], from: "before" },
    open: place.kind === "bot" ? open : new Set(open).add(place.botChatId),
  };
}
