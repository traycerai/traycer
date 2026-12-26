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
  OpenRequestsStepper,
} from "@/components/chat/open-requests-bar";
import {
  OpenRequestsShownContext,
  placeIndex,
  useOpenRequestPlace,
} from "@/components/chat/open-requests-shown";
import {
  kindsText,
  openRequestsHeadline,
  requestsSegmentId,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import { useOpenRequests } from "@/components/chat/use-open-requests";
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
  const { asking, requests, childRequests } = useOpenRequests();
  const read = useMemo<ReadonlyArray<OpenRequestEntry>>(
    () => [
      ...requests.map((request) => ({
        request,
        childName: null,
        child: null,
      })),
      ...childRequests.map((entry) => ({
        request: entry.request,
        childName: entry.chat.name,
        child: entry,
      })),
    ],
    [requests, childRequests],
  );
  // The feeds hand over new arrays on unrelated updates; the same requests
  // keep the same entries, so nothing downstream draws again for them.
  const [entries, setEntries] = useState(read);
  if (entries !== read && !sameEntries(entries, read)) setEntries(read);
  const listId = useId();
  const chatKey = slot === null ? "" : chatDockKey(slot.epicId, slot.chatId);
  const open = useChatDockRequestsListOpen(chatKey);
  const count = entries.length;
  const place = useOpenRequestPlace();
  const at = placeIndex(entries, place);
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
    // One request open has no place to tell.
    const stepped = at !== -1 && count > 1;
    const words = stepped
      ? `${at + 1} of ${count}`
      : openRequestsHeadline(count);
    const section: ChatDockLineSection = {
      key: "requests",
      testId: "chat-dock-requests-chip",
      segmentId: requestsSegmentId(listId),
      icon: <NeedsYouDot />,
      name: "Needs you",
      text: stepped ? `${at + 1}/${count}` : `${count}`,
      caption: null,
      words: (
        <span className="text-ui-xs font-medium whitespace-nowrap text-warning-foreground tabular-nums">
          {words}
        </span>
      ),
      tone: "attention",
      working: false,
      lineDeltas: null,
      awake: false,
      label: stepped ? `Request ${words} open: ${kinds}` : `${words}: ${kinds}`,
      detail: kinds,
      open,
      controls: open ? listId : null,
      pulseToken: null,
      toggle: () => {
        useChatDockOpenStore.getState().setRequestsList(chatKey, !open);
      },
      beside: <OpenRequestsStepper entries={entries} />,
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
  }, [at, chatKey, count, entries, listId, open]);
  // Layout, not passive: the segment stands in the commit that reads it.
  useLayoutEffect(() => {
    if (slot === null) return undefined;
    slot.store.setState({
      shown: line === null ? null : { entries, line },
    });
    return () => {
      slot.store.setState({ shown: null });
    };
  }, [slot, entries, line]);
  // The current request keeps its place as others settle around it, so the
  // next step after it settles goes on from where it stood. Once it has
  // settled, a request that opens after it ends the stepping, as does the
  // last one settling.
  const lastCount = useRef(count);
  useLayoutEffect(() => {
    const opened = count > lastCount.current;
    lastCount.current = count;
    if (slot === null || place === null) return;
    if (at === -1) {
      if (opened || count === 0) slot.store.setState({ place: null });
    } else if (place.at !== at) {
      slot.store.setState({ place: { id: place.id, at } });
    }
  }, [slot, place, at, count]);
  return (
    <>
      <ChildRequestSessions chats={asking} />
      <OpenRequestsAnnouncer entries={entries} />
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
        entry.request === b[at].request && entry.childName === b[at].childName,
    )
  );
}
