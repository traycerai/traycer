import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { ChatSearchMessageHit } from "@traycer/protocol/host/chat-search/schemas";
import { CHAT_POWERS_ROW_LINE } from "@/lib/bots-in-tasks/chat-powers";
import { NOT_UPDATED_ROW_LINE } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { collaboratorComputer } from "@/lib/chats/collaborator-reference";
import { formatMatchCount } from "@/lib/chat-search/chat-search-results";
import { useAppearance } from "../appearance";
import { ProviderMark } from "../chat/pickers/ProviderMark";
import type { MenuItem } from "../shell/bar";
import { AppText, Symbol } from "../shell/controls";
import { ContextMenu } from "../shell/menu";
import { SwipeRow, swipeAccessibility, type SwipeAction } from "../shell/rows";
import { WorkingDots } from "./beat";
import { Face } from "./Face";
import type { ChatLine, Line } from "./lists";
import { Found, Matches } from "./Matches";
import { useNameOf, type NameOf } from "./published/names";
import type { OpenedChats } from "./opened";

/** What a row can do. It keeps its identity, so rows skip unrelated changes. */
export interface RowActions {
  /** `hit` is the message to open it at, or null for where it was left. */
  open(line: ChatLine, hit: ChatSearchMessageHit | null): void;
  restore(line: ChatLine): void;
  menu(line: ChatLine): readonly MenuItem[];
  swipe(line: ChatLine): {
    readonly leading: readonly SwipeAction[];
    readonly trailing: readonly SwipeAction[];
  };
}

export const LineRow = memo(function LineRow({
  line,
  first,
  last,
  selected,
  opened,
  actions,
}: {
  line: Line;
  /** Whether it opens or closes its rounded group. */
  first: boolean;
  last: boolean;
  selected: boolean;
  /** The search's opened out chats, or null outside one. */
  opened: OpenedChats | null;
  actions: RowActions;
}) {
  const { colors } = useAppearance();
  const nameOf = useNameOf();
  if (line.type === "heading")
    return (
      <AppText
        kind="footnote"
        tone="muted"
        accessibilityRole="header"
        style={styles.heading}
      >
        {line.count === null ? line.title : `${line.title}  ${line.count}`}
      </AppText>
    );
  const { leading, trailing } = actions.swipe(line);
  const detail = detailOf(line, whereOf(line, nameOf));
  const { found } = line;
  // An archived chat opens only at a message a search found in it.
  const opens = !line.archived || found !== null;
  const expandable =
    found !== null && found.matchCount > 1 && line.powers !== "set-aside";
  const indent = 16 + line.depth * 22 + (line.role === "bot" ? 44 : 32);
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: colors.row },
        first && styles.top,
        last && styles.bottom,
      ]}
    >
      <SwipeRow leading={leading} trailing={trailing}>
        <ContextMenu items={actions.menu(line)}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={spoken(line, detail)}
            accessibilityState={{ selected, disabled: !opens }}
            {...swipeAccessibility([...leading, ...trailing])}
            disabled={!opens}
            onPress={() => actions.open(line, found?.best ?? null)}
            style={({ pressed }) => [
              styles.row,
              line.role === "thread" && line.under === null && styles.short,
              {
                paddingLeft: 16 + line.depth * 22,
                backgroundColor:
                  pressed || selected ? colors.selected : colors.row,
              },
            ]}
          >
            {line.unread && (
              <View
                style={[styles.unread, { backgroundColor: colors.accent }]}
              />
            )}
            <Mark line={line} />
            <View style={styles.words}>
              <AppText
                kind="body"
                numberOfLines={1}
                weight={line.unread ? "600" : undefined}
                tone={line.archived ? "muted" : undefined}
              >
                {line.title}
              </AppText>
              <Detail line={line} text={detail} />
              {found !== null && (
                <View style={styles.found}>
                  <Found
                    hit={found.best}
                    note={
                      found.matchCount > 1 && !expandable
                        ? formatMatchCount(found.matchCount)
                        : null
                    }
                  />
                </View>
              )}
            </View>
            <Marks line={line} restore={actions.restore} />
          </Pressable>
        </ContextMenu>
      </SwipeRow>
      {expandable && opened !== null && (
        <Matches
          match={found}
          opened={opened}
          indent={indent}
          onOpen={(hit) => actions.open(line, hit)}
        />
      )}
      {!last && (
        <View
          style={[
            styles.divider,
            { backgroundColor: colors.border, marginLeft: indent },
          ]}
        />
      )}
    </View>
  );
});

function Mark({ line }: { line: ChatLine }) {
  const { colors } = useAppearance();
  if (line.role === "bot")
    return (
      <View style={line.archived && styles.faded}>
        <Face chatId={line.mascotId} appearance={line.appearance} size={32} />
      </View>
    );
  if (line.role === "thread")
    return <Symbol name="bubble.left" size={16} color={colors.muted} />;
  return line.harness === null ? (
    <Symbol name="cpu" size={16} color={colors.muted} />
  ) : (
    <View accessible={false} pointerEvents="none">
      <ProviderMark id={line.harness} size={20} />
    </View>
  );
}

/** The second line of a bot, a worker, and a thread shown away from its bot. */
function Detail({ line, text }: { line: ChatLine; text: string }) {
  const { colors } = useAppearance();
  if (line.role === "thread" && line.under === null) return null;
  const working = line.activity === "working" && !line.archived;
  return (
    <View style={styles.detail}>
      {working && <WorkingDots />}
      {shut(line) && <Symbol name="lock" size={11} color={colors.muted} />}
      <AppText
        kind="footnote"
        tone={line.unread && !working ? "text" : "muted"}
        numberOfLines={1}
        style={styles.shrink}
      >
        {text}
      </AppText>
    </View>
  );
}

/** Whether it takes no message from here. */
const shut = (line: ChatLine) => line.locked || line.powers !== "full";

/** The computer that keeps it, where the row should say so. */
function whereOf(line: ChatLine, nameOf: NameOf): string | null {
  return line.teammate && line.place === null
    ? collaboratorComputer(nameOf(line.ownerId))
    : line.place;
}

function detailOf(line: ChatLine, where: string | null): string {
  if (line.archived)
    return line.archivedThreads
      ? `${line.archivedThreads} thread${line.archivedThreads === 1 ? "" : "s"}`
      : line.time;
  const state = stateOf(line);
  return [line.under, state, state === "Working" ? null : line.time, where]
    .filter((part) => part !== null)
    .join(" · ");
}

function stateOf(line: ChatLine): string | null {
  if (line.teammate) return line.unlabelled ? NOT_UPDATED_ROW_LINE : null;
  if (line.powers !== "full") return CHAT_POWERS_ROW_LINE[line.powers];
  if (line.activity === "working") return "Working";
  if (line.activity === "waiting") return "Waiting";
  if (line.away !== null) return line.away;
  return line.unread ? "Replied" : "Idle";
}

function spoken(line: ChatLine, detail: string): string {
  const kind =
    line.role === "bot" ? "bot" : line.role === "thread" ? "thread" : "worker";
  return [
    line.title,
    line.archived ? `archived ${kind}` : kind,
    line.unread ? "unread" : null,
    line.asks === null || line.powers !== "full"
      ? null
      : `needs you: ${line.asks}`,
    line.failed ? "failed" : null,
    detail,
    line.locked ? "opens read-only" : null,
    line.found === null ? null : line.found.best.snippet.text,
  ]
    .filter((part) => part !== null)
    .join(", ");
}

function Marks({
  line,
  restore,
}: {
  line: ChatLine;
  restore: (line: ChatLine) => void;
}) {
  const { colors } = useAppearance();
  if (line.archived)
    return (
      line.manageable && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Restore ${line.title}`}
          hitSlop={8}
          onPress={() => restore(line)}
          style={({ pressed }) => [
            styles.restore,
            { backgroundColor: colors.fill },
            pressed && styles.faded,
          ]}
        >
          <AppText kind="subhead" weight="500">
            Restore
          </AppText>
        </Pressable>
      )
    );
  const short = line.role === "thread" && line.under === null;
  return (
    <View style={styles.marks}>
      {line.asks !== null && line.powers === "full" && (
        <View style={[styles.chip, { backgroundColor: colors.notice + "26" }]}>
          <AppText kind="caption" tone="notice" weight="600">
            Needs you
          </AppText>
        </View>
      )}
      {line.failed && (
        <Symbol
          name="exclamationmark.triangle.fill"
          size={15}
          color={colors.error}
        />
      )}
      {short && shut(line) && (
        <Symbol name="lock" size={12} color={colors.muted} />
      )}
      {short && line.activity === "working" ? (
        <WorkingDots />
      ) : short ? (
        <AppText kind="footnote" tone="muted">
          {line.activity === "waiting" ? "Waiting" : line.time}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { paddingHorizontal: 32, paddingTop: 22, paddingBottom: 7 },
  card: { marginHorizontal: 16, overflow: "hidden" },
  top: { borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  bottom: { borderBottomLeftRadius: 24, borderBottomRightRadius: 24 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 60,
    paddingRight: 16,
    paddingVertical: 9,
  },
  short: { minHeight: 46 },
  words: { flex: 1, gap: 1 },
  detail: { flexDirection: "row", alignItems: "center", gap: 6 },
  shrink: { flexShrink: 1 },
  found: { marginTop: 3 },
  unread: {
    position: "absolute",
    left: 5,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  marks: { flexDirection: "row", alignItems: "center", gap: 8 },
  chip: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  restore: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 16,
  },
  divider: { height: StyleSheet.hairlineWidth },
  faded: { opacity: 0.5 },
});
