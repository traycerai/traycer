import {
  createContext,
  use,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { StyleSheet, View } from "react-native";
import type { OldHistoryCut } from "@/lib/chat/old-history-cut";
import {
  useCourierGroupChat,
  useCourierGroupChatStore,
} from "@/stores/courier/courier-group-chat-store";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { AppText } from "../../../parts";
import { Face } from "../../../task/Face";
import { useTaskChats } from "../../task-people";
import { useViewerId } from "../cards/people";
import { useTranscript, useTranscriptState } from "../context";
import type { ListItem, PersonItem } from "../items";
import { FACE, PersonFace, type Person } from "./PersonFace";
import {
  authorsOf,
  hasOtherPerson,
  sameAuthors,
  withFaces,
  type Authors,
} from "./runs";

export { useAnswerer } from "./answerer";
export { writerPerson } from "./PersonFace";

interface Group {
  readonly authors: Authors;
  readonly bot: {
    readonly id: string;
    readonly name: string;
    readonly appearance: ChatAppearance | null;
  };
}

const GroupContext = createContext<Group | null>(null);

/**
 * Mount around the list. In Focused, once somebody else has written in the
 * chat, everyone's messages but the reader's own stand beside a face.
 */
export function AuthorsProvider({
  items,
  cut,
  children,
}: {
  items: readonly ListItem[];
  /** Which items are the older conversation, `null` when none is. */
  cut: OldHistoryCut | null;
  children: ReactNode;
}) {
  const { chat } = useTranscript();
  const { focused } = useTranscriptState();
  const viewer = useViewerId();
  const seen = useCourierGroupChat(chat.id);
  const markGroup = useCourierGroupChatStore((state) => state.markGroup);
  const recent = useMemo(
    () => (focused ? withFaces(items, cut) : []),
    [cut, focused, items],
  );
  const group = useMemo(() => hasOtherPerson(recent, viewer), [recent, viewer]);
  // The chat keeps its faces after the list lets those messages go.
  useEffect(() => {
    if (group) markGroup(chat.id);
  }, [chat.id, group, markGroup]);
  const shown = focused && (seen || group);
  const next = useMemo(
    () => (shown ? authorsOf(recent, viewer) : null),
    [recent, shown, viewer],
  );
  const [authors, setAuthors] = useState(next);
  if (!sameAuthors(authors, next)) setAuthors(next);
  const bot = useBot();
  const value = useMemo(
    () => (authors === null ? null : { authors, bot }),
    [authors, bot],
  );
  return <GroupContext value={value}>{children}</GroupContext>;
}

/** The bot this chat is with. A thread shows its bot's face. */
function useBot(): Group["bot"] {
  const { computer, taskId, chat } = useTranscript();
  const chats = useTaskChats(computer, taskId);
  const id = chat.threadOf ?? chat.id;
  const { title, appearance } = chats.find((row) => row.id === id) ?? chat;
  return useMemo(
    () => ({ id, name: title, appearance: appearance ?? null }),
    [appearance, id, title],
  );
}

/** Room for a face at the left of what it holds. */
export function Beside({ on, children }: { on: boolean; children: ReactNode }) {
  return <View style={on && styles.beside}>{children}</View>;
}

/** Stands an item beside the column its author's face is in. */
export function AuthorColumn({
  item,
  children,
}: {
  item: ListItem;
  children: ReactNode;
}) {
  const group = use(GroupContext);
  const author = group?.authors.get(item.key);
  return (
    <Beside on={author !== undefined}>
      {author === "bot-opens" && group !== null && (
        <View accessible accessibilityLabel={group.bot.name} style={styles.bot}>
          <Face
            chatId={group.bot.id}
            appearance={group.bot.appearance}
            size={FACE}
          />
        </View>
      )}
      {children}
    </Beside>
  );
}

/** Whether this message of another person stands beside a face. */
export function useBeside(item: PersonItem): boolean {
  return use(GroupContext)?.authors.get(item.key) === "person";
}

/** A person's name above their first message, and their face beside it. */
export function PersonName({
  person,
  from,
  beside,
}: {
  person: Person;
  /** Where they wrote it, when that is not here. */
  from: string | null;
  /** Whether there is a column for the face. */
  beside: boolean;
}) {
  return (
    <View style={styles.name}>
      <AppText kind="footnote" tone="muted">
        {from === null ? person.name : `${person.name} · ${from}`}
      </AppText>
      {beside && (
        <View style={styles.person}>
          <PersonFace person={person} />
        </View>
      )}
    </View>
  );
}

const COLUMN = FACE + 8;
const INDENT = 6;

const styles = StyleSheet.create({
  beside: { paddingLeft: COLUMN },
  /** Level with the top of the first bubble, which stands 10 below its row. */
  bot: { position: "absolute", left: 0, top: 10 },
  name: { marginHorizontal: INDENT },
  /** Under the name, level with the top of what it stands over. */
  person: {
    position: "absolute",
    left: -COLUMN - INDENT,
    top: "100%",
    marginTop: 4,
  },
});
