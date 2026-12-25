import { prReviewStateTone } from "@/components/epic-canvas/pr/pr-detail-tone";
import {
  partitionThreadsByResolution,
  prReviewThreadAnchor,
  type PrConversationEntry,
} from "@/lib/pr/pr-conversation";
import {
  formatPrActorName,
  formatPrReviewStateLabel,
} from "@/lib/pr/pr-detail-projection";
import {
  buildPrActivityQuote,
  buildPrReviewThreadQuote,
} from "@/lib/pr/pr-quote";
import { buildPrReviewHunkPatch } from "@/lib/pr/pr-review-hunk";
import type {
  PrDetailCore,
  PrReviewState,
  PrReviewThread,
} from "@traycer/protocol/host/pr-schemas";
import type { SFSymbol } from "expo-symbols";
import { memo, useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { common, useAppearance } from "../../appearance";
import { AppText, Chip, Symbol } from "../../parts";
import { DiffRow, lastNumber, useDiffHighlight } from "../diff/DiffRows";
import { parsePatch } from "../diff/lines";
import { gutterWidth, MONO } from "../files/CodeView";
import { useCodeSize } from "../files/preferences";
import { Badge, Face, toneOf, When } from "./look";
import { Body, Card } from "./pieces";
import { QuoteButton, type SendTo } from "./send";

const events: Record<PrReviewState, { says: string; symbol: SFSymbol }> = {
  approved: { says: "approved these changes", symbol: "checkmark" },
  changes_requested: { says: "requested changes", symbol: "xmark" },
  commented: { says: "reviewed", symbol: "eye" },
  dismissed: { says: "dismissed a review", symbol: "xmark" },
  pending: { says: "started a review", symbol: "clock" },
};
const HUNK_LINES = 16;

/** A comment, or a review with what it said on the code. */
export const Entry = memo(function Entry({
  entry,
  core,
  to,
}: {
  entry: PrConversationEntry;
  core: PrDetailCore;
  to: SendTo;
}) {
  const { colors } = useAppearance();
  const { item } = entry;
  const who = formatPrActorName(item.author);
  if (entry.kind === "event") {
    const { says, symbol } = events[entry.item.state];
    return (
      <View style={styles.event}>
        <Symbol
          name={symbol}
          size={13}
          weight="semibold"
          color={colors[toneOf[prReviewStateTone(entry.item.state)]]}
        />
        <Face actor={item.author} size={20} />
        <AppText
          kind="footnote"
          tone="muted"
          numberOfLines={2}
          style={common.fill}
        >
          {`${who} ${says}${entry.repeats > 1 ? ` · ${entry.repeats}×` : ""}`}
        </AppText>
        <When at={item.createdAt} />
      </View>
    );
  }
  const verdict = item.kind === "review" ? item.state : null;
  const tone = verdict === null ? null : toneOf[prReviewStateTone(verdict)];
  return (
    <Card
      tone={tone}
      head={
        <>
          <Face actor={item.author} size={24} />
          <AppText
            kind="subhead"
            weight="600"
            numberOfLines={1}
            style={styles.name}
          >
            {who}
          </AppText>
          {verdict !== null && tone !== null && (
            <Badge
              symbol={null}
              label={formatPrReviewStateLabel(verdict)}
              tone={tone}
              spoken={formatPrReviewStateLabel(verdict)}
            />
          )}
          <View style={common.fill} />
          <When at={item.createdAt} />
          <QuoteButton
            what={`${who}’s ${item.kind}`}
            to={to}
            build={() => buildPrActivityQuote(core, item)}
          />
        </>
      }
    >
      {(item.body.trim() !== "" || entry.threads.length === 0) && (
        <View style={styles.body}>
          <Body text={item.body} empty="No content." />
        </View>
      )}
      {entry.threads.length > 0 && (
        <Threads threads={entry.threads} core={core} to={to} />
      )}
    </Card>
  );
});

/** Comments on the code whose review is too old to be in this answer. */
export function Orphans({
  threads,
  core,
  to,
}: {
  threads: readonly PrReviewThread[];
  core: PrDetailCore;
  to: SendTo;
}) {
  return (
    <Card
      tone={null}
      head={
        <AppText kind="subhead" weight="600">
          Inline comments
        </AppText>
      }
    >
      <Threads threads={threads} core={core} to={to} />
    </Card>
  );
}

function Threads({
  threads,
  core,
  to,
}: {
  threads: readonly PrReviewThread[];
  core: PrDetailCore;
  to: SendTo;
}) {
  const { open, resolved } = partitionThreadsByResolution(threads);
  return (
    <View style={styles.threads}>
      {[...open, ...resolved].map((thread) => (
        <Thread key={thread.id} thread={thread} core={core} to={to} />
      ))}
    </View>
  );
}

function Thread({
  thread,
  core,
  to,
}: {
  thread: PrReviewThread;
  core: PrDetailCore;
  to: SendTo;
}) {
  const { colors } = useAppearance();
  const [open, setOpen] = useState(!thread.isResolved);
  const { label, isOriginal } = prReviewThreadAnchor(thread);
  const hidden = thread.totalCommentCount - thread.comments.length;
  const head = (
    <>
      <Symbol
        name={
          !thread.isResolved
            ? "doc.text"
            : open
              ? "chevron.down"
              : "chevron.right"
        }
        size={12}
        color={colors.muted}
      />
      <AppText
        kind="caption"
        numberOfLines={1}
        ellipsizeMode="head"
        style={[common.fill, styles.code]}
      >
        {label}
      </AppText>
    </>
  );
  return (
    <View
      style={[
        styles.thread,
        { backgroundColor: colors.background, borderColor: colors.border },
        thread.isResolved && styles.resolved,
      ]}
    >
      <View style={styles.threadHead}>
        {thread.isResolved ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Resolved thread on ${label}`}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            style={styles.anchor}
          >
            {head}
          </Pressable>
        ) : (
          <View style={styles.anchor}>{head}</View>
        )}
        {thread.isOutdated && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Outdated"
            hitSlop={10}
            onPress={() =>
              Alert.alert(
                "Outdated",
                isOriginal
                  ? "The line this points at has moved or gone. This is its place in the reviewed commit."
                  : "This thread refers to an earlier version of the file.",
              )
            }
          >
            <Badge
              symbol={null}
              label="Outdated"
              tone="muted"
              spoken="Outdated"
            />
          </Pressable>
        )}
        {thread.isResolved && (
          <Badge
            symbol={null}
            label="Resolved"
            tone="muted"
            spoken="Resolved"
          />
        )}
        {open && (
          <QuoteButton
            what={`the inline comment on ${label}`}
            to={to}
            build={() => buildPrReviewThreadQuote(core, thread)}
          />
        )}
      </View>
      {open && (
        <>
          <Hunk thread={thread} />
          {thread.comments.map((comment) => (
            <View key={comment.id} style={styles.comment}>
              <View style={styles.by}>
                <Face actor={comment.author} size={20} />
                <AppText
                  kind="footnote"
                  weight="600"
                  numberOfLines={1}
                  style={common.fill}
                >
                  {formatPrActorName(comment.author)}
                </AppText>
                <When at={comment.createdAt} />
              </View>
              <Body text={comment.body} empty="No content." />
            </View>
          ))}
          {hidden > 0 && (
            <AppText kind="caption" tone="muted" style={styles.comment}>
              {`${hidden} more ${hidden === 1 ? "reply" : "replies"} on GitHub.`}
            </AppText>
          )}
        </>
      )}
    </View>
  );
}

/** The lines a comment points at. They end at the line it was left on. */
function Hunk({ thread }: { thread: PrReviewThread }) {
  const size = useCodeSize();
  const { colors } = useAppearance();
  const [all, setAll] = useState(false);
  const hunk = useMemo(() => buildPrReviewHunkPatch(thread), [thread]);
  const rows = useMemo(
    () => parsePatch(hunk?.patch ?? "").filter((row) => row.kind !== "hunk"),
    [hunk],
  );
  const spans = useDiffHighlight(rows, thread.path);
  if (hunk === null || rows.length === 0) return null;
  const from = all ? 0 : Math.max(0, rows.length - HUNK_LINES);
  const gutter = gutterWidth(lastNumber(rows), size);
  return (
    <View style={[styles.hunk, { borderColor: colors.border }]}>
      {from > 0 && (
        <View style={styles.earlier}>
          <Chip
            label={`Show ${from} more ${from === 1 ? "line" : "lines"}`}
            tone="muted"
            onPress={() => setAll(true)}
          />
        </View>
      )}
      {rows.slice(from).map((row, index) => (
        <DiffRow
          key={from + index}
          row={row}
          spans={spans?.[from + index]}
          gutter={gutter}
          size={size}
          wrap
          numbers={hunk.lineNumbers}
          matches={undefined}
          current={null}
          onOpenGap={null}
          onLine={null}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  event: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 14,
    paddingHorizontal: 20,
  },
  name: { flexShrink: 1 },
  body: { padding: 14 },
  threads: { gap: 10, padding: 10 },
  thread: {
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  resolved: { opacity: 0.75 },
  threadHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
    paddingLeft: 10,
    paddingRight: 4,
  },
  anchor: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
  },
  code: { fontFamily: MONO },
  hunk: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  earlier: { padding: 8 },
  comment: { gap: 6, padding: 10 },
  by: { flexDirection: "row", alignItems: "center", gap: 8 },
});
