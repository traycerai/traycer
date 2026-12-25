import { memo, useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type {
  ChatSearchChatMark,
  ChatSearchChatMatch,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import {
  chatSearchGroupKey,
  chatSearchLineageLabel,
  chatSearchRoleLabels,
  chatSearchSnippetWindow,
  collapseIdenticalSnippets,
  formatMatchCount,
  type ChatSearchTask,
} from "@/lib/chat-search/chat-search-results";
import { displayTitle } from "@/lib/display-title";
import { useAppearance } from "../appearance";
import { age, AppText, haptic, Symbol } from "../parts";
import { Face } from "../task/Face";
import type { Remote, SearchBase, SearchState, Section } from "./run";
import { useMatches } from "./useSearch";
import { Marked } from "./words";

export interface Hit {
  readonly epicId: string;
  readonly chatId: string;
  /** Null opens the chat where the person left it. */
  readonly message: ChatSearchMessageHit | null;
}

/** One line of a result list, so any list on the page can draw the results. */
export type ResultRow =
  | { readonly kind: "heading"; readonly key: string; readonly title: string }
  | {
      readonly kind: "chat";
      readonly key: string;
      readonly match: ChatSearchChatMatch;
    }
  | {
      readonly kind: "messages";
      readonly key: string;
      readonly match: ChatSearchMessageMatch;
    }
  | {
      readonly kind: "more";
      readonly key: string;
      readonly section: Section;
      readonly label: string;
      readonly failed: boolean;
      readonly busy: boolean;
    }
  | { readonly kind: "note"; readonly key: string; readonly text: string };

export function resultRows(state: SearchState | null): readonly ResultRow[] {
  if (state?.kind !== "ready") return [];
  const { chatMatches, chatNextCursor, messageMatches, messageNextCursor } =
    state.results;
  const rows: ResultRow[] = [];
  const section = (
    name: Section,
    title: string,
    matches: readonly ResultRow[],
    cursor: string | null,
    label: string,
  ) => {
    const failed = state.moreError === name;
    if (!matches.length && !cursor && !failed) return;
    rows.push({ kind: "heading", key: `heading:${name}`, title }, ...matches);
    if (!matches.length)
      rows.push({
        kind: "note",
        key: `note:${name}`,
        text: "Nothing found so far.",
      });
    if (cursor || failed)
      rows.push({
        kind: "more",
        key: `more:${name}`,
        section: name,
        label,
        failed,
        busy: state.loadingMore,
      });
  };
  section(
    "chats",
    "Agents",
    chatMatches.map((match) => ({
      kind: "chat",
      key: `chat:${chatSearchGroupKey(match)}`,
      match,
    })),
    chatNextCursor,
    "Show more agents",
  );
  section(
    "messages",
    "Matches in messages",
    messageMatches.map((match) => ({
      kind: "messages",
      key: `messages:${chatSearchGroupKey(match)}`,
      match,
    })),
    messageNextCursor,
    "Show more matches",
  );
  return rows;
}

export interface ResultContext {
  readonly remote: Remote | null;
  readonly base: SearchBase | null;
  readonly tasks: ReadonlyMap<string, ChatSearchTask>;
  readonly open: (hit: Hit) => void;
  readonly more: (section: Section) => void;
}

export const Result = memo(function Result({
  row,
  context,
}: {
  row: ResultRow;
  context: ResultContext;
}) {
  switch (row.kind) {
    case "heading":
      return <Heading title={row.title} />;
    case "note":
      return (
        <AppText kind="footnote" tone="muted" style={styles.note}>
          {row.text}
        </AppText>
      );
    case "more":
      return (
        <More
          label={row.failed ? "Couldn’t load more. Try again" : row.label}
          failed={row.failed}
          busy={row.busy}
          onPress={() => context.more(row.section)}
        />
      );
    case "chat":
      return <ChatMatch match={row.match} context={context} />;
    case "messages":
      return <MessageMatch match={row.match} context={context} />;
  }
});

export function Heading({ title }: { title: string }) {
  return (
    <AppText
      kind="footnote"
      tone="muted"
      weight="600"
      accessibilityRole="header"
      style={styles.heading}
    >
      {title}
    </AppText>
  );
}

function More({
  label,
  failed,
  busy,
  onPress,
}: {
  label: string;
  failed: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [styles.more, (pressed || busy) && styles.dim]}
    >
      <AppText kind="subhead" tone={failed ? "error" : "accent"}>
        {label}
      </AppText>
    </Pressable>
  );
}

const titleKinds = { bot: "bot", thread: "thread", agent: "agent" } as const;
function titleOf(match: ChatSearchChatMatch | ChatSearchMessageMatch) {
  return displayTitle(
    match.title.trim() ? match.title : "",
    match.mark ? titleKinds[match.mark.chatKind] : "chat",
  );
}

/** A bot's face, or what kind of chat it is. */
function Mark({ mark }: { mark: ChatSearchChatMark | null }) {
  const { colors } = useAppearance();
  if (mark?.bot)
    return (
      <View style={styles.mark}>
        <Face
          chatId={mark.bot.chatId}
          appearance={mark.bot.appearance}
          size={24}
        />
        {mark.chatKind === "thread" && (
          <View style={[styles.badge, { backgroundColor: colors.background }]}>
            <Symbol
              name="bubble.left.and.bubble.right.fill"
              size={9}
              color={colors.muted}
            />
          </View>
        )}
      </View>
    );
  return (
    <View style={styles.mark}>
      <Symbol
        name={
          mark?.chatKind === "agent"
            ? "cpu"
            : mark?.chatKind === "thread"
              ? "bubble.left.and.bubble.right"
              : "bubble.left"
        }
        size={17}
        color={colors.muted}
      />
    </View>
  );
}

function details(
  match: ChatSearchChatMatch | ChatSearchMessageMatch,
  tasks: ResultContext["tasks"],
) {
  return [
    chatSearchLineageLabel(match.mark),
    tasks.get(match.epicId)?.title,
    match.lifecycleState === "archived" ? "Archived" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function ChatMatch({
  match,
  context,
}: {
  match: ChatSearchChatMatch;
  context: ResultContext;
}) {
  const [expanded, setExpanded] = useState(false);
  const title = titleOf(match);
  const detail = details(match, context.tasks);
  return (
    <View style={styles.result}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[title, detail, age(match.updatedAt)]
          .filter(Boolean)
          .join(", ")}
        onPress={() =>
          context.open({
            epicId: match.epicId,
            chatId: match.chatId,
            message: null,
          })
        }
        style={({ pressed }) => [styles.head, pressed && styles.dim]}
      >
        <Mark mark={match.mark} />
        <View style={styles.words}>
          <AppText kind="callout" weight="600" numberOfLines={1}>
            <Marked
              text={title}
              ranges={title === match.title ? match.titleHighlights : []}
            />
          </AppText>
          {!!detail && (
            <AppText kind="footnote" tone="muted" numberOfLines={1}>
              {detail}
            </AppText>
          )}
        </View>
        <Time at={match.updatedAt} />
      </Pressable>
      {match.messageMatchCount > 0 && (
        <Toggle
          count={match.messageMatchCount}
          expanded={expanded}
          onPress={() => setExpanded(!expanded)}
        />
      )}
      {expanded && context.base && (
        <Matches
          base={context.base}
          context={context}
          match={match}
          best={null}
          count={match.messageMatchCount}
        />
      )}
    </View>
  );
}

function MessageMatch({
  match,
  context,
}: {
  match: ChatSearchMessageMatch;
  context: ResultContext;
}) {
  const [expanded, setExpanded] = useState(false);
  const { best, chatId, epicId } = match;
  const title = titleOf(match);
  const detail = details(match, context.tasks);
  const { open } = context;
  const openMessage = useCallback(
    (message: ChatSearchMessageHit) => open({ epicId, chatId, message }),
    [open, epicId, chatId],
  );
  return (
    <View style={styles.result}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[`Open ${title} at its best match`, detail]
          .filter(Boolean)
          .join(", ")}
        onPress={() => openMessage(best)}
        style={({ pressed }) => [styles.head, pressed && styles.dim]}
      >
        <Mark mark={match.mark} />
        <View style={styles.words}>
          <AppText kind="callout" weight="600" numberOfLines={1}>
            {title}
          </AppText>
          {!!detail && (
            <AppText kind="footnote" tone="muted" numberOfLines={1}>
              {detail}
            </AppText>
          )}
        </View>
      </Pressable>
      {expanded && context.base ? (
        <Matches
          base={context.base}
          context={context}
          match={match}
          best={best}
          count={match.matchCount}
        />
      ) : (
        <Snippet hit={best} repeated={1} onOpen={openMessage} />
      )}
      {match.matchCount > 1 && (
        <Toggle
          count={match.matchCount}
          expanded={expanded}
          onPress={() => setExpanded(!expanded)}
        />
      )}
    </View>
  );
}

function Matches({
  base,
  context,
  match,
  best,
  count,
}: {
  base: SearchBase;
  context: ResultContext;
  match: ChatSearchChatMatch | ChatSearchMessageMatch;
  best: ChatSearchMessageHit | null;
  count: number;
}) {
  const { chatId, epicId } = match;
  const { open, remote } = context;
  const { state, more } = useMatches(remote, base, epicId, chatId);
  const openMessage = useCallback(
    (message: ChatSearchMessageHit) => open({ epicId, chatId, message }),
    [open, epicId, chatId],
  );
  const messages = state.kind === "ready" ? state.messages : null;
  const snippets = useMemo(
    () =>
      collapseIdenticalSnippets([...(best ? [best] : []), ...(messages ?? [])]),
    [best, messages],
  );
  const total = state.kind === "ready" ? (state.matchCount ?? count) : count;
  const loaded = snippets.reduce((sum, snippet) => sum + snippet.count, 0);
  return (
    <>
      {snippets.map(({ representative, count: repeated }) => (
        <Snippet
          key={`${representative.messageId}:${representative.tier}`}
          hit={representative}
          repeated={repeated}
          onOpen={openMessage}
        />
      ))}
      {state.kind === "loading" && (
        <AppText kind="footnote" tone="muted" style={styles.indent}>
          Loading matches…
        </AppText>
      )}
      {state.kind === "error" && (
        <AppText kind="footnote" tone="error" style={styles.indent}>
          {state.message}
        </AppText>
      )}
      {state.kind === "ready" && (
        <>
          <AppText kind="caption" tone="muted" style={styles.indent}>
            {loaded < total
              ? `${loaded} of ${total} matches`
              : `${loaded} matches`}
          </AppText>
          {(state.nextCursor !== null || state.moreError) && (
            <View style={styles.indentRow}>
              <More
                label={
                  state.moreError
                    ? "Couldn’t load more. Try again"
                    : "Show more matches"
                }
                failed={state.moreError}
                busy={state.loadingMore}
                onPress={more}
              />
            </View>
          )}
        </>
      )}
    </>
  );
}

const SNIPPET_CHARS = 120;

const Snippet = memo(function Snippet({
  hit,
  repeated,
  onOpen,
}: {
  hit: ChatSearchMessageHit;
  repeated: number;
  onOpen: (hit: ChatSearchMessageHit) => void;
}) {
  const { colors } = useAppearance();
  const role = chatSearchRoleLabels(hit);
  const shown = useMemo(() => {
    // A line break inside a snippet would spend its two lines on one word.
    const text = hit.snippet.text.replace(/\s/g, " ");
    return {
      length: text.length,
      ...chatSearchSnippetWindow(text, hit.snippet.highlights, SNIPPET_CHARS),
    };
  }, [hit]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${role.full}, ${age(hit.createdAt)}: ${hit.snippet.text}`}
      onPress={() => onOpen(hit)}
      style={({ pressed }) => [
        styles.snippet,
        { backgroundColor: pressed ? colors.selected : colors.fill },
      ]}
    >
      <View style={styles.by}>
        <AppText kind="caption" tone="muted" weight="600">
          {role.short}
        </AppText>
        {repeated > 1 && (
          <AppText kind="caption" tone="muted">
            ×{repeated}
          </AppText>
        )}
        <View style={styles.words} />
        <Time at={hit.createdAt} />
      </View>
      <AppText kind="subhead" numberOfLines={2}>
        {shown.start > 0 && "…"}
        <Marked text={shown.text} ranges={shown.highlights} />
        {shown.end < shown.length && "…"}
      </AppText>
    </Pressable>
  );
});

function Toggle({
  count,
  expanded,
  onPress,
}: {
  count: number;
  expanded: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      hitSlop={{ top: 6, bottom: 6 }}
      onPress={() => {
        haptic("selection");
        onPress();
      }}
      style={({ pressed }) => [styles.toggle, pressed && styles.dim]}
    >
      <AppText kind="footnote" tone="accent">
        {expanded ? "Show less" : formatMatchCount(count)}
      </AppText>
      <Symbol
        name={expanded ? "chevron.up" : "chevron.down"}
        size={10}
        weight="semibold"
        color={colors.accent}
      />
    </Pressable>
  );
}

function Time({ at }: { at: number }) {
  return (
    <AppText kind="caption" tone="muted" style={styles.time}>
      {age(at)}
    </AppText>
  );
}

const styles = StyleSheet.create({
  heading: { paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6 },
  note: { paddingHorizontal: 16, paddingVertical: 8 },
  more: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16 },
  dim: { opacity: 0.5 },
  result: { paddingVertical: 6 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  mark: { width: 24, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", right: -4, bottom: -4, borderRadius: 8 },
  words: { flex: 1, gap: 1 },
  by: { flexDirection: "row", alignItems: "center", gap: 6 },
  snippet: {
    marginLeft: 52,
    marginRight: 16,
    marginTop: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 3,
    borderRadius: 12,
    borderCurve: "continuous",
  },
  indent: { marginLeft: 52, marginRight: 16, paddingVertical: 8 },
  indentRow: { marginLeft: 36 },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 3,
    minHeight: 32,
    marginLeft: 52,
  },
  time: { fontVariant: ["tabular-nums"] },
});
