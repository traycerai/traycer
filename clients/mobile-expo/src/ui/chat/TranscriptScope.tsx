import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import { Keyboard, type View } from "react-native";
import { useStore } from "zustand";
import {
  NO_COURIER_REACTIONS,
  type CourierReactions,
} from "@/components/courier/courier-reaction-pairing";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  personReactionContent,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import type {
  Chat,
  ChatAttachment,
  ComputerClient,
  Thread,
} from "../../client";
import { createPlane, type Plane } from "../../live/directory/plane";
import { haptic, toast } from "../parts";
import { openArtifact } from "../resources/artifacts/open";
import { useNavigator } from "../shell/navigator";
import { openConversation } from "../task/conversation";
import { PictureViewer } from "./PictureViewer";
import {
  MarkdownFindProvider,
  MarkdownHostProvider,
  useLinkHost,
  type MarkdownHost,
} from "./Markdown";
import { MessageMenu } from "./MessageMenu";
import { findStore } from "./search/store";
import { TranscriptProvider, usePublishedChat } from "./segments/context";
import type { ListItem } from "./segments/items";
import { hideTime } from "./segments/shown-time";
import type {
  HeldMessage,
  ReplyTarget,
  TranscriptServices,
} from "./segments/types";
import { useTaskPeople, type TaskPeople } from "./task-people";

export type { ReplyTarget } from "./segments/types";

const noRoots = () => [];

interface Pictures {
  readonly images: readonly ChatAttachment[];
  readonly index: number;
}

/** What the mounted list lets the rest of the chat do. */
export interface ListControl {
  goTo(target: ChatTranscriptJumpTarget): Promise<boolean>;
  scrollToRow(rowId: string): void;
  /** Lands on one item by its key, and lights it. */
  showItem(key: string): void;
  holdPlace(): void;
  revealPart(part: ComponentRef<typeof View>): void;
  reactions(): CourierReactions;
}

interface Scope {
  readonly thread: Thread | null;
  readonly people: TaskPeople;
  /** The list puts itself here while it is mounted. */
  readonly list: { current: ListControl | null };
  /** What the list draws, the same array until it changes. */
  readonly items: Plane<ReadonlyArray<ListItem>>;
}

const ScopeContext = createContext<Scope | null>(null);

export function useScope(): Scope {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("A transcript was drawn outside its scope.");
  return scope;
}

/**
 * Everything the messages of one open chat share: what a row may do, the menu
 * a long press opens, and the pictures it shows full screen. Mount it around
 * the list and the message field.
 */
export function TranscriptScope({
  computer,
  taskId,
  chat,
  thread,
  focused,
  canAct,
  working,
  openChat,
  openFile,
  onSendStep,
  onReply,
  onEdit,
  onDetailed,
  children,
}: {
  computer: ComputerClient;
  taskId: string;
  chat: Chat;
  thread: Thread | null;
  focused: boolean;
  canAct: boolean;
  working: boolean;
  openChat: (chatId: string) => void;
  openFile: (path: string, line: number | null) => void;
  onSendStep: (prompt: string) => boolean;
  onReply: (target: ReplyTarget) => void;
  onEdit: ((message: ChatMessage) => void) | null;
  /** Shows the same place in the Detailed view; `null` where it is showing. */
  onDetailed: (() => void) | null;
  children: ReactNode;
}) {
  const navigator = useNavigator();
  const list = useRef<ListControl | null>(null);
  const [held, setHeld] = useState<HeldMessage | null>(null);
  const [pictures, setPictures] = useState<Pictures | null>(null);

  const people = useTaskPeople(computer, taskId, chat.id);
  const { names } = people;
  const published = usePublishedChat();

  const links = useLinkHost({
    taskId,
    hostId: computer.remote?.hostId ?? "",
    roots: noRoots,
    folder: null,
    names,
    openChat,
  });

  const latest = {
    thread,
    openChat,
    openFile,
    onSendStep,
    onReply: canAct ? onReply : null,
    navigator,
  };
  const live = useRef(latest);
  useEffect(() => {
    live.current = latest;
  });

  const { id, title, kind, threadOf, createdAt, appearance } = chat;
  const services = useMemo<TranscriptServices>(
    () => ({
      computer,
      taskId,
      chat: { id, title, kind, threadOf, createdAt, appearance },
      thread: () => live.current.thread,
      openArtifact: (artifactId) =>
        openArtifact(
          live.current.navigator,
          { id: taskId, title: "" },
          { artifactId, threadId: null },
        ),
      openChat: (chatId) => live.current.openChat(chatId),
      openConversation: (peerChatId, messageId) =>
        openConversation(
          live.current.navigator,
          computer,
          { id: taskId, title: "" },
          { from: id, to: peerChatId, messageId },
        ),
      openFile: (path, line) => live.current.openFile(path, line),
      openImage: (images, index) => setPictures({ images, index }),
      openLink: links.openLink,
      sendStep: (prompt) => live.current.onSendStep(prompt),
      reply: (target) => live.current.onReply?.(target),
      hold: (message) => {
        haptic("tap");
        hideTime();
        Keyboard.dismiss();
        setHeld(message);
      },
      scrollToRow: (rowId) => list.current?.scrollToRow(rowId),
      goTo: (target) => {
        const going = list.current?.goTo(target);
        void going?.then((found) => {
          if (!found) toast({ message: "That message is no longer here." });
        });
      },
      holdPlace: () => list.current?.holdPlace(),
      revealPart: (part) => list.current?.revealPart(part),
      published,
    }),
    [
      appearance,
      computer,
      createdAt,
      id,
      kind,
      links.openLink,
      published,
      taskId,
      threadOf,
      title,
    ],
  );

  const state = useMemo(
    () => ({ focused, canAct, working }),
    [canAct, focused, working],
  );
  const [items] = useState(() =>
    createPlane<ReadonlyArray<ListItem>>([], () => () => undefined),
  );
  const scope = useMemo(
    () => ({ thread, people, list, items }),
    [items, people, thread],
  );

  const query = useStore(findStore, (find) =>
    find.chatId === id ? find.query : "",
  );
  const matchCase = useStore(
    findStore,
    (find) => find.chatId === id && find.matchCase,
  );
  const { openLink, openMention, openFile: openPath, title: name } = links;
  const markdown = useMemo<MarkdownHost>(
    () => ({
      openLink,
      openMention,
      title: name,
      openFile: (path, line) =>
        artifactEpicIdFromLinkPath(path) === null
          ? services.openFile(path, line)
          : openPath?.(path, line),
      openPicture: ({ src, alt }) =>
        setPictures({
          images: [{ name: alt || "Picture", image: true, uri: src }],
          index: 0,
        }),
      renderPicture: null,
    }),
    [name, openLink, openMention, openPath, services],
  );

  const react = useCallback(
    (
      target: { messageId: string; blockId: string },
      emoji: PersonReactionEmoji | null,
    ) => {
      const failed = (reason: string) =>
        toast({ message: reason, tone: "error" });
      live.current.thread
        ?.sendContent(
          personReactionContent({
            onMessageId: target.messageId,
            onBlockId: target.blockId,
            emoji,
          }),
        )
        .then(
          (refusal) => refusal !== null && failed(refusal.reason),
          () => failed("Couldn’t send that reaction."),
        );
    },
    [],
  );

  return (
    <ScopeContext.Provider value={scope}>
      <TranscriptProvider services={services} state={state} names={names}>
        <MarkdownHostProvider value={markdown}>
          <MarkdownFindProvider value={query} matchCase={matchCase}>
            {children}
          </MarkdownFindProvider>
          {held !== null && (
            <MessageMenu
              held={held}
              reactions={list.current?.reactions() ?? NO_COURIER_REACTIONS}
              close={() => setHeld(null)}
              onReply={canAct ? onReply : null}
              onReact={canAct ? react : null}
              onEdit={canAct ? onEdit : null}
              onDetailed={onDetailed}
            />
          )}
          {pictures !== null && (
            <PictureViewer
              pictures={pictures.images}
              index={pictures.index}
              close={() => setPictures(null)}
            />
          )}
        </MarkdownHostProvider>
      </TranscriptProvider>
    </ScopeContext.Provider>
  );
}
