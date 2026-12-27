import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  ChatDockLineSection,
  ChatDockRequestsLine,
} from "@/components/chat/chat-dock-compact-context";
import {
  ChildRequestSessions,
  NeedsYouDot,
  OpenRequestsAnnouncer,
  OpenRequestsList,
} from "@/components/chat/open-requests-bar";
import { OpenRequestsShownContext } from "@/components/chat/open-requests-shown";
import {
  kindsText,
  openRequestsHeadline,
  requestsSegmentId,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import { useOpenRequests } from "@/components/chat/use-open-requests";
import { useFullscreenBlocker } from "@/lib/sandbox/overlay-owner";
import {
  chatDockKey,
  useChatDockOpenStore,
  useChatDockRequestsListOpen,
} from "@/stores/chats/chat-dock-open-store";

/**
 * Reads the chat's open requests, its children's permissions included, where
 * they can be answered, and hands the dock's line their segment and the list
 * it opens (`OpenRequestsShownContext`). Mounted where the old bar was (the
 * composer's place) and in the question cards that stand there. It holds the
 * child sessions, tells a screen reader the count and closes an emptied list.
 * It draws nothing else itself.
 */
export function OpenRequestsReader(): ReactNode {
  const slot = useContext(OpenRequestsShownContext);
  const { asking, requests, childRequests, childApprovals } = useOpenRequests();
  // As in the worker's own chat: nothing fullscreen may cover what a turn waits
  // for.
  useFullscreenBlocker(childApprovals.length > 0);
  const read = useMemo<ReadonlyArray<OpenRequestEntry>>(
    () => [
      ...requests.map((request) => ({
        id: request.id,
        kind: request.kind,
        request,
        childName: null,
        child: null,
      })),
      ...childRequests.map((entry) => ({
        id: entry.request.id,
        kind: entry.request.kind,
        request: entry.request,
        childName: entry.chat.name,
        child: entry,
      })),
      ...childApprovals.map((entry) => ({
        id: `${entry.chat.id}:${entry.card.approvalId}`,
        kind: "permission" as const,
        request: null,
        childName: entry.chat.name,
        child: entry,
      })),
    ],
    [requests, childRequests, childApprovals],
  );
  // The feeds hand over new arrays on unrelated updates; the same requests
  // keep the same entries, so nothing downstream draws again for them.
  const [entries, setEntries] = useState(read);
  if (entries !== read && !sameEntries(entries, read)) setEntries(read);
  const listId = useId();
  const chatKey = slot === null ? "" : chatDockKey(slot.epicId, slot.chatId);
  const open = useChatDockRequestsListOpen(chatKey);
  const count = entries.length;
  // The list closes when the requests this reader showed are all settled,
  // not when another pane on the same chat has none to show.
  const showed = useRef(false);
  useEffect(() => {
    if (count > 0) {
      showed.current = true;
      return;
    }
    if (!showed.current) return;
    showed.current = false;
    if (open) useChatDockOpenStore.getState().setRequestsList(chatKey, false);
  }, [chatKey, count, open]);
  const line = useMemo<ChatDockRequestsLine | null>(() => {
    if (count === 0) return null;
    const kinds = kindsText(entries);
    const section: ChatDockLineSection = {
      key: "requests",
      testId: "chat-dock-requests-chip",
      segmentId: requestsSegmentId(listId),
      icon: <NeedsYouDot />,
      name: "Needs you",
      text: `${count}`,
      caption: null,
      words: (
        <span className="text-ui-xs font-medium whitespace-nowrap text-warning-foreground">
          {openRequestsHeadline(count)}
        </span>
      ),
      tone: "attention",
      working: false,
      lineDeltas: null,
      awake: false,
      label: `${openRequestsHeadline(count)}: ${kinds}`,
      detail: kinds,
      open,
      controls: open ? listId : null,
      pulseToken: null,
      toggle: () => {
        useChatDockOpenStore.getState().setRequestsList(chatKey, !open);
      },
    };
    return {
      section,
      list: open ? (
        <OpenRequestsList
          entries={entries}
          listId={listId}
          onClose={() => {
            useChatDockOpenStore.getState().setRequestsList(chatKey, false);
          }}
        />
      ) : null,
    };
  }, [chatKey, count, entries, listId, open]);
  // Layout, not passive: the segment stands in the commit that reads it.
  useLayoutEffect(() => {
    if (slot === null) return undefined;
    slot.store.setState({ shown: line === null ? null : { entries, line } });
    return () => {
      slot.store.setState({ shown: null });
    };
  }, [slot, entries, line]);
  return (
    <>
      <ChildRequestSessions chats={asking} />
      <OpenRequestsAnnouncer count={count} />
    </>
  );
}

/** The same requests, for the same children, in the same order. */
function sameEntries(
  a: ReadonlyArray<OpenRequestEntry>,
  b: ReadonlyArray<OpenRequestEntry>,
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, at) =>
        entry.id === b[at].id &&
        entry.request === b[at].request &&
        entry.childName === b[at].childName &&
        waitingCard(entry) === waitingCard(b[at]),
    )
  );
}

function waitingCard(entry: OpenRequestEntry): object | null {
  return entry.request === null ? entry.child.card : null;
}
