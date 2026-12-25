import type { SFSymbol } from "expo-symbols";
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewNoteIsLong,
  a2aReviewReason,
  type A2aReviewReason,
} from "@/lib/a2a-review/a2a-review-desk";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
  a2aReviewShortId,
} from "@/lib/a2a-review/a2a-review-names";
import {
  A2A_REVIEW_ROW_MARK_LABEL,
  type A2aReviewRowMark,
} from "@/lib/a2a-review/a2a-review-outcomes";
import {
  a2aReviewPrincipalLabel,
  type A2aReviewBodyState,
} from "@/lib/a2a-review/a2a-review-rows";
import { common, useAppearance } from "../appearance";
import { AppText, IconButton, Symbol } from "../parts";
import type { Names } from "./names";

const REASON_SYMBOLS: Record<A2aReviewReason["kind"], SFSymbol | null> = {
  flagged: "flag.fill",
  unchecked: "circle.slash",
  other: null,
};

/** Why a message waits, and what the latest decision could not settle. */
export function Reason({
  reason,
  mark,
}: {
  reason: A2aReviewReason | null;
  mark: A2aReviewRowMark | null;
}) {
  const { colors } = useAppearance();
  if (reason === null && mark === null) return null;
  const symbol = reason && REASON_SYMBOLS[reason.kind];
  const flagged = reason?.kind === "flagged";
  return (
    <View style={styles.reason}>
      {mark === null ? null : (
        <AppText kind="footnote" tone="notice" weight="600">
          {A2A_REVIEW_ROW_MARK_LABEL[mark]}
        </AppText>
      )}
      {symbol ? (
        <Symbol
          name={symbol}
          size={12}
          color={flagged ? colors.notice : colors.muted}
        />
      ) : null}
      {reason === null ? null : (
        <AppText kind="footnote" tone={flagged ? "notice" : "muted"}>
          {reason.label}
        </AppText>
      )}
    </View>
  );
}

/** One message in full: who sent it to whom, why it waits, and its words. */
export function MessageDetail({
  review,
  names: { naming, environments },
  mark,
  body,
  onRetry,
}: {
  review: A2aReviewSummary;
  names: Names;
  mark: A2aReviewRowMark | null;
  body: A2aReviewBodyState | undefined;
  onRetry: () => void;
}) {
  const { sender, target, reviewNote } = review;
  const environment =
    environments.get(sender.environmentId) ??
    `Environment ${a2aReviewShortId(naming, sender.environmentId)}`;
  const reason = a2aReviewReason(review.reviewReason);
  return (
    <View style={styles.detail}>
      <View style={styles.parties}>
        <Party
          label="From"
          name={a2aReviewSenderName(review, naming)}
          detail={`Agent ${a2aReviewShortId(naming, sender.agentId)} · ${environment}`}
        />
        <Party
          label="To"
          name={a2aReviewBotName(review, naming)}
          detail={`Task ${a2aReviewShortId(naming, target.taskId)}`}
        />
      </View>
      <Reason reason={reason} mark={mark} />
      {reviewNote === null ? null : <ScreeningNote text={reviewNote} />}
      <AppText kind="footnote" tone="muted" accessibilityRole="header">
        Message as sent
      </AppText>
      <Body state={body} onRetry={onRetry} />
      <Identifiers review={review} />
    </View>
  );
}

function Party({
  label,
  name,
  detail,
}: {
  label: string;
  name: string;
  detail: string;
}) {
  return (
    <View accessible style={styles.party}>
      <AppText kind="subhead" tone="muted" style={styles.label}>
        {label}
      </AppText>
      <View style={common.fill}>
        <AppText kind="subhead" weight="600">
          {name}
        </AppText>
        <AppText kind="footnote" tone="muted">
          {detail}
        </AppText>
      </View>
    </View>
  );
}

function ScreeningNote({ text }: { text: string }) {
  const long = a2aReviewNoteIsLong(text);
  const [whole, setWhole] = useState(false);
  return (
    <View>
      <AppText
        kind="subhead"
        tone="muted"
        selectable
        numberOfLines={long && !whole ? 3 : undefined}
      >
        {text}
      </AppText>
      {long ? (
        <Disclosure
          label={whole ? "Show less" : "Show more"}
          open={whole}
          onPress={() => setWhole(!whole)}
        />
      ) : null}
    </View>
  );
}

const PART = 4_000;

/** Cut at line ends, since one very long text is slow to lay out. */
function partsOf(text: string): readonly string[] {
  const parts: string[] = [];
  let from = 0;
  while (text.length - from > PART) {
    const line = text.lastIndexOf("\n", from + PART);
    const to = line > from ? line : from + PART;
    parts.push(text.slice(from, to));
    from = line > from ? to + 1 : to;
  }
  parts.push(text.slice(from));
  return parts;
}

function Body({
  state,
  onRetry,
}: {
  state: A2aReviewBodyState | undefined;
  onRetry: () => void;
}) {
  const { colors } = useAppearance();
  const text = state?.kind === "body" ? state.text : null;
  const parts = useMemo(() => (text === null ? [] : partsOf(text)), [text]);
  switch (state?.kind) {
    case undefined:
    case "loading":
      return (
        <ActivityIndicator
          accessibilityLabel="Loading message"
          style={styles.loading}
        />
      );
    case "error":
      return (
        <View style={styles.party}>
          <AppText kind="subhead" tone="error" style={common.fill}>
            Couldn’t load this message.
          </AppText>
          <IconButton label="Try again" tone="accent" onPress={onRetry} />
        </View>
      );
    case "gone":
      return (
        <AppText kind="subhead" tone="muted">
          No longer in this queue
        </AppText>
      );
    case "refused":
      return null;
    case "body":
      return (
        <View style={[styles.body, { backgroundColor: colors.row }]}>
          {parts.map((part, index) => (
            <AppText key={index} kind="body" selectable>
              {part}
            </AppText>
          ))}
        </View>
      );
  }
}

function Identifiers({ review }: { review: A2aReviewSummary }) {
  const [open, setOpen] = useState(false);
  const { sender, target } = review;
  const rows = [
    ["Review", review.reviewId],
    [a2aReviewPrincipalLabel(sender.principal.kind), sender.principal.id],
    ["Agent", sender.agentId],
    ["Environment", sender.environmentId],
    ["Sender task", sender.taskId],
    ["Bot", target.botId],
    ["Bot task", target.taskId],
  ] as const;
  return (
    <View>
      <Disclosure
        label="Identifiers"
        open={open}
        onPress={() => setOpen(!open)}
      />
      {open
        ? rows.map(([label, id]) => (
            <View key={label} style={styles.identifier}>
              <AppText kind="footnote" tone="muted">
                {label}
              </AppText>
              <AppText kind="footnote" selectable style={styles.mono}>
                {id}
              </AppText>
            </View>
          ))
        : null}
    </View>
  );
}

function Disclosure({
  label,
  open,
  onPress,
}: {
  label: string;
  open: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      onPress={onPress}
      style={({ pressed }) => [styles.disclosure, pressed && common.pressed]}
    >
      <AppText kind="footnote" tone="accent">
        {label}
      </AppText>
      <Symbol
        name={open ? "chevron.up" : "chevron.down"}
        size={10}
        color={colors.accent}
      />
    </Pressable>
  );
}

/** A coloured line across the screen: what a decision did, or what failed. */
export function Banner({
  tone,
  text,
  children,
}: {
  tone: "success" | "notice" | "error";
  text: string;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.banner, { backgroundColor: `${colors[tone]}1f` }]}>
      <AppText kind="footnote" tone={tone} weight="600" style={common.fill}>
        {text}
      </AppText>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  reason: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 5,
  },
  detail: { gap: 12 },
  parties: { gap: 10 },
  party: { flexDirection: "row", alignItems: "center", gap: 10 },
  label: { minWidth: 44, alignSelf: "flex-start" },
  loading: { alignSelf: "flex-start", marginVertical: 12 },
  body: { padding: 14, borderRadius: 14, borderCurve: "continuous" },
  identifier: { paddingVertical: 6, gap: 1 },
  mono: { fontFamily: "Menlo" },
  disclosure: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
});
