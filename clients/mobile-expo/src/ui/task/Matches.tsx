import { useCallback, useMemo, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type {
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import {
  chatSearchRoleLabels,
  chatSearchSnippetWindow,
  collapseIdenticalSnippets,
  formatMatchCount,
} from "@/lib/chat-search/chat-search-results";
import { useAppearance } from "../appearance";
import { Marked } from "../search/words";
import { AppText, haptic, Symbol } from "../shell/controls";
import type { OpenedChats } from "./opened";

const SHOWN_CHARS = 120;

/** One message a search found, with its words marked. */
export function Found({
  hit,
  note,
}: {
  hit: ChatSearchMessageHit;
  /** Follows who wrote it, or null. */
  note: string | null;
}) {
  const { text, length, start, end, highlights } = useMemo(() => {
    // A line break would spend the two lines on one word.
    const whole = hit.snippet.text.replace(/\s/g, " ");
    return {
      length: whole.length,
      ...chatSearchSnippetWindow(whole, hit.snippet.highlights, SHOWN_CHARS),
    };
  }, [hit]);
  return (
    <AppText kind="footnote" numberOfLines={2}>
      <AppText kind="footnote" tone="muted">
        {chatSearchRoleLabels(hit).short}
        {note === null ? "" : ` · ${note}`}
        {": "}
      </AppText>
      {start > 0 && "…"}
      <Marked text={text} ranges={highlights} />
      {end < length && "…"}
    </AppText>
  );
}

/**
 * Under a chat whose best match the row shows: the rest of its matches,
 * behind a toggle.
 */
export function Matches({
  match,
  opened,
  indent,
  onOpen,
}: {
  match: ChatSearchMessageMatch;
  opened: OpenedChats;
  indent: number;
  onOpen: (hit: ChatSearchMessageHit) => void;
}) {
  const { colors } = useAppearance();
  const { chatId, best, matchCount } = match;
  const state = useSyncExternalStore(
    opened.subscribe,
    useCallback(() => opened.get(chatId), [opened, chatId]),
  );
  const messages = state?.kind === "ready" ? state.messages : null;
  const snippets = useMemo(
    () => collapseIdenticalSnippets([best, ...(messages ?? [])]),
    [best, messages],
  );
  const loaded = snippets.reduce((sum, { count }) => sum + count, 0);
  const total =
    state?.kind === "ready" ? (state.matchCount ?? matchCount) : matchCount;
  return (
    <View style={{ paddingLeft: indent, paddingBottom: 4 }}>
      {state !== null &&
        snippets.slice(1).map(({ representative: hit, count }) => (
          <Pressable
            key={`${hit.messageId}:${hit.tier}`}
            accessibilityRole="button"
            accessibilityLabel={`${chatSearchRoleLabels(hit).full}: ${hit.snippet.text}`}
            onPress={() => onOpen(hit)}
            style={({ pressed }) => [
              styles.match,
              { borderColor: colors.border },
              pressed && styles.dim,
            ]}
          >
            <Found hit={hit} note={count > 1 ? `×${count}` : null} />
          </Pressable>
        ))}
      {state?.kind === "loading" && (
        <AppText kind="footnote" tone="muted" style={styles.note}>
          Loading matches…
        </AppText>
      )}
      {state?.kind === "error" && (
        <AppText kind="footnote" tone="error" style={styles.note}>
          {state.message}
        </AppText>
      )}
      {state?.kind === "ready" && (
        <>
          <AppText kind="caption" tone="muted" style={styles.note}>
            {loaded < total
              ? `${loaded} of ${total} matches`
              : formatMatchCount(loaded)}
          </AppText>
          {(state.nextCursor !== null || state.moreError) && (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ busy: state.loadingMore }}
              disabled={state.loadingMore}
              onPress={() => opened.more(chatId)}
              style={({ pressed }) => [
                styles.toggle,
                (pressed || state.loadingMore) && styles.dim,
              ]}
            >
              <AppText kind="footnote" tone="accent">
                {state.moreError
                  ? "Couldn’t load more. Try again"
                  : "Show more matches"}
              </AppText>
            </Pressable>
          )}
        </>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: state !== null }}
        onPress={() => {
          haptic("selection");
          opened.toggle(chatId);
        }}
        style={({ pressed }) => [styles.toggle, pressed && styles.dim]}
      >
        <AppText kind="footnote" tone="accent">
          {state === null ? formatMatchCount(matchCount) : "Show less"}
        </AppText>
        <Symbol
          name={state === null ? "chevron.down" : "chevron.up"}
          size={10}
          weight="semibold"
          color={colors.accent}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  match: {
    minHeight: 44,
    justifyContent: "center",
    paddingRight: 16,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  note: { paddingRight: 16, paddingVertical: 6 },
  toggle: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    paddingRight: 16,
  },
  dim: { opacity: 0.5 },
});
