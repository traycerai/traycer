import { useEffect } from "react";
import { chatFindTranscriptPlacement } from "@/components/chat/chat-find-index";
import { CHAT_FIND_MAX_PAGE_SIZE } from "@traycer/protocol/host/chat-find/schemas";
import { call } from "../pickers/catalog";
import { useTranscript, useTranscriptState } from "../segments/context";
import { showWork } from "../segments/work/find";
import { useScope } from "../TranscriptScope";
import { Finder } from "./finder";
import { itemSearch } from "./item-text";
import { closeFind, findStore, useFinding } from "./store";

const TYPING_MS = 80;

/** Runs the header's search over this chat. Mount it inside its scope. */
export function ChatFind() {
  const { thread, items, list } = useScope();
  const { computer, taskId, chat } = useTranscript();
  const { focused } = useTranscriptState();
  const finding = useFinding(chat.id);
  const chatId = chat.id;
  useEffect(() => () => closeFind(chatId), [chatId]);
  useEffect(() => {
    if (!finding || thread === null) return;
    const { remote } = computer;
    const corpus = focused ? "conversation" : "transcript";
    const loaded = itemSearch();
    const finder = new Finder({
      loaded: (search) => loaded(items.get(), search),
      placement: () => {
        const { window } = thread.records.getSnapshot();
        return window === null ? null : chatFindTranscriptPlacement(window);
      },
      corpus,
      page:
        remote === null || remote.unaryVersion("chat.find") === null
          ? null
          : (search, cursor, signal) =>
              call(
                remote,
                "chat.find",
                {
                  epicId: taskId,
                  chatId,
                  ...search,
                  corpus,
                  cursor,
                  limit: CHAT_FIND_MAX_PAGE_SIZE,
                },
                { signal, timeout: undefined, needs: null },
              ),
      show: (key, place) => {
        if (place !== null) showWork(chatId, place);
        list.current?.showItem(key);
      },
      goTo: (messageId) =>
        list.current?.goTo({ kind: "message", messageId }) ??
        Promise.resolve(false),
      publish: (result) => {
        if (findStore.getState().chatId === chatId)
          findStore.setState({ result });
      },
    });
    let typing: ReturnType<typeof setTimeout> | null = null;
    let drawing: ReturnType<typeof setTimeout> | null = null;
    const search = () => {
      typing = null;
      const { query, matchCase } = findStore.getState();
      finder.search(query, matchCase);
    };
    const stops = [
      findStore.subscribe((find, before) => {
        if (find.query === before.query && find.matchCase === before.matchCase)
          return;
        if (typing !== null) clearTimeout(typing);
        typing = setTimeout(search, TYPING_MS);
      }),
      items.subscribe(() => {
        drawing ??= setTimeout(() => {
          drawing = null;
          finder.refresh();
        }, TYPING_MS);
      }),
    ];
    findStore.setState({ step: (toward) => finder.step(toward) });
    search();
    return () => {
      for (const stop of stops) stop();
      if (typing !== null) clearTimeout(typing);
      if (drawing !== null) clearTimeout(drawing);
      finder.close();
    };
  }, [finding, thread, items, list, computer, taskId, chatId, focused]);
  return null;
}
