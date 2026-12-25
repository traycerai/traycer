import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  NO_COURIER_REACTIONS,
  type CourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import type { MessageSegment } from "@/stores/composer/chat-store";
import type { CloudChatIdentity } from "@traycer/protocol/host/epic/cloud-chat";
import {
  MarkdownHostProvider,
  useMarkdownHost,
  type MarkdownHost,
} from "../markdown/host";
import { LiveTranscript, segmentReader } from "./live";
import type { TranscriptServices, TranscriptState } from "./types";

const Services = createContext<TranscriptServices | null>(null);
const State = createContext<TranscriptState>({
  focused: true,
  canAct: false,
  working: false,
});
const Reactions = createContext<CourierReactions>(NO_COURIER_REACTIONS);
const Names = createContext<ReadonlyMap<string, string>>(new Map());
const Live = createContext<LiveTranscript | null>(null);
const Published = createContext<CloudChatIdentity | null>(null);

/** Mount around a `TranscriptScope` that shows a published copy of a chat. */
export const PublishedChatProvider = Published.Provider;
export const usePublishedChat = () => useContext(Published);

export function TranscriptProvider({
  services,
  state,
  names,
  children,
}: {
  services: TranscriptServices;
  state: TranscriptState;
  /** What each chat of the task is called, by chat id. */
  names: ReadonlyMap<string, string>;
  children: ReactNode;
}) {
  const [live] = useState(
    () => new LiveTranscript({ state, names, messages: [] }),
  );
  useLayoutEffect(() => live.set({ state, names }), [live, names, state]);
  return (
    <Live.Provider value={live}>
      <Services.Provider value={services}>
        <Names.Provider value={names}>
          <State.Provider value={state}>{children}</State.Provider>
        </Names.Provider>
      </Services.Provider>
    </Live.Provider>
  );
}

export const ReactionsProvider = Reactions.Provider;

export function useTranscript(): TranscriptServices {
  const services = useContext(Services);
  if (!services) throw new Error("A transcript row was drawn outside a chat.");
  return services;
}

export function useTranscriptState(): TranscriptState {
  return useContext(State);
}

/** Every reaction in the loaded rows, each reduced to the one that stands. */
export function useTranscriptReactions(): CourierReactions {
  return useContext(Reactions);
}

/** The title of a chat of this task, or `null` when it is not known. */
export function useChatName(chatId: string | null): string | null {
  const names = useContext(Names);
  return chatId === null ? null : (names.get(chatId) ?? null);
}

export function useLiveTranscript(): LiveTranscript {
  const live = useContext(Live);
  if (!live) throw new Error("A transcript row was drawn outside a chat.");
  return live;
}

/**
 * Wraps a pushed screen or a sheet, which is drawn outside the chat, in what
 * the rows read. It stays current while that screen is open.
 */
export function useCarryTranscript(): (children: ReactNode) => ReactElement {
  const services = useTranscript();
  const live = useLiveTranscript();
  const markdown = useMarkdownHost();
  return useCallback(
    (children) => (
      <Carried services={services} live={live} markdown={markdown}>
        {children}
      </Carried>
    ),
    [live, markdown, services],
  );
}

function Carried({
  services,
  live,
  markdown,
  children,
}: {
  services: TranscriptServices;
  live: LiveTranscript;
  markdown: MarkdownHost;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(live.subscribe, () => live.get().state);
  const names = useSyncExternalStore(live.subscribe, () => live.get().names);
  return (
    <Live.Provider value={live}>
      <Services.Provider value={services}>
        <Names.Provider value={names}>
          <State.Provider value={state}>
            <MarkdownHostProvider value={markdown}>
              {children}
            </MarkdownHostProvider>
          </State.Provider>
        </Names.Provider>
      </Services.Provider>
    </Live.Provider>
  );
}

/**
 * The current version of one segment of the open chat, nested ones included,
 * or `null` when it is not loaded. Draws again only when it changes.
 */
export function useLiveSegment(segmentId: string): MessageSegment | null {
  const live = useLiveTranscript();
  const read = useMemo(() => segmentReader(live, segmentId), [live, segmentId]);
  return useSyncExternalStore(live.subscribe, read);
}
