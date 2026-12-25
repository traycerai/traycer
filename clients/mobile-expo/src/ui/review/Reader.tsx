import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import {
  AccessibilityInfo,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { A2aReviewSummary } from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewCommentLabel,
  a2aReviewSelectedSenderCount,
  isA2aReviewCommentOverLimit,
} from "@/lib/a2a-review/a2a-review-comment";
import {
  a2aReviewNotableReason,
  a2aReviewSelectionHint,
} from "@/lib/a2a-review/a2a-review-desk";
import {
  a2aReviewBotName,
  a2aReviewSenderName,
} from "@/lib/a2a-review/a2a-review-names";
import type { ComputerClient } from "../../client";
import { common, Loading, useAppearance } from "../appearance";
import {
  AppText,
  EmptyState,
  haptic,
  IconButton,
  PrimaryButton,
  Symbol,
} from "../parts";
import { useBar } from "../shell/bar";
import { useNavigator } from "../shell/navigator";
import type { Decision, DeskSnapshot, ReviewDesk } from "./desk";
import { useNames, type Names } from "./names";
import { Banner, MessageDetail, Reason } from "./parts";

function titleOf({ desk, state }: DeskSnapshot): string {
  if (desk.holding || desk.mode === "inspect") return "Message";
  if (desk.shown.length === 0) return "Queue clear";
  if (desk.mode === "selection") return `${state.picked.length} selected`;
  const index = desk.shown.findIndex((row) => row.reviewId === desk.currentId);
  return index === -1 ? "Message" : `${index + 1} of ${desk.shown.length}`;
}

/**
 * One message read in full, or the selection, with the decision pinned under
 * it. After a decision it moves to the next message by itself.
 */
export function Reader({
  desk: owner,
  computer,
}: {
  desk: ReviewDesk;
  computer: ComputerClient;
}) {
  const go = useNavigator();
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot);
  const names = useNames(computer, snapshot);
  const { view, desk, state, bodies, pending } = snapshot;
  const { mode, shown, currentId, holding } = desk;
  const index = shown.findIndex((row) => row.reviewId === currentId);
  const reading = mode === "single" && index !== -1;
  const show = (to: number) => {
    const row = shown.at(to);
    if (row === undefined) return;
    haptic("selection");
    owner.dispatch({
      type: "open",
      reviewId: row.reviewId,
      index: to,
      focusReader: true,
    });
  };
  useBar({
    title: titleOf(snapshot),
    right: reading
      ? [
          {
            label: "Previous message",
            symbol: "chevron.up",
            disabled: index === 0,
            onPress: () => show(index - 1),
          },
          {
            label: "Next message",
            symbol: "chevron.down",
            disabled: index === shown.length - 1,
            onPress: () => show(index + 1),
          },
        ]
      : [],
  });

  const { receipt } = state;
  useEffect(() => {
    if (receipt === null) return;
    haptic(receipt.tone);
    AccessibilityInfo.announceForAccessibility(receipt.text);
  }, [receipt]);
  // Another message starts at its top.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const pane = mode === "selection" ? "selection" : currentId;
  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [pane]);

  // The list under this screen says why the queue stopped answering.
  const left = view.kind !== "ready";
  const leave = useRef(go.back);
  useEffect(() => {
    if (left) leave.current();
  }, [left]);

  const empty = shown.length === 0 && !holding;
  return (
    <View style={common.fill}>
      {receipt === null ? null : (
        <Banner
          tone={receipt.tone === "success" ? "success" : "notice"}
          text={receipt.text}
        >
          {null}
        </Banner>
      )}
      <ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.page}
      >
        {empty ? (
          <EmptyState
            symbol="checkmark.circle"
            title="Nothing waiting"
            action={{ label: "Done", onPress: go.back }}
          />
        ) : mode === "selection" ? (
          <Selection desk={owner} snapshot={snapshot} names={names} />
        ) : desk.current === undefined ? (
          <Loading label="Loading message…" />
        ) : (
          <MessageDetail
            key={desk.current.reviewId}
            review={desk.current}
            names={names}
            mark={desk.marks.get(desk.current.reviewId) ?? null}
            body={bodies.get(desk.current.reviewId)}
            onRetry={() => owner.retryBody(desk.current?.reviewId ?? "")}
          />
        )}
      </ScrollView>
      {mode === "inspect" ? (
        <BackToSelection
          count={state.picked.length}
          onPress={() => owner.dispatch({ type: "review" })}
        />
      ) : !empty && desk.draftKey !== null ? (
        <DecisionBar
          key={desk.draftKey}
          scope={desk.draftKey}
          snapshot={snapshot}
          pending={pending}
          desk={owner}
        />
      ) : null}
    </View>
  );
}

function BackToSelection({
  count,
  onPress,
}: {
  count: number;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.bar,
        {
          paddingBottom: Math.max(bottom, 12),
          backgroundColor: colors.background,
          borderTopColor: colors.border,
        },
      ]}
    >
      <PrimaryButton
        kind="secondary"
        label={`Back to ${count} selected`}
        onPress={onPress}
      />
    </View>
  );
}

/** The selected messages, each opening in place. */
function Selection({
  desk: owner,
  snapshot: { desk, state, bodies, pending },
  names,
}: {
  desk: ReviewDesk;
  snapshot: DeskSnapshot;
  names: Names;
}) {
  return (
    <View>
      {desk.selection.map((review) => (
        <SelectedMessage
          key={review.reviewId}
          review={review}
          names={names}
          snapshot={{ desk, bodies }}
          open={state.expanded.includes(review.reviewId)}
          disabled={pending !== null}
          desk={owner}
        />
      ))}
      <AppText kind="footnote" tone="muted" style={styles.hint}>
        {a2aReviewSelectionHint(desk.selection, state.opened)}
      </AppText>
    </View>
  );
}

function SelectedMessage({
  review,
  names,
  snapshot: { desk, bodies },
  open,
  disabled,
  desk: owner,
}: {
  review: A2aReviewSummary;
  names: Names;
  snapshot: Pick<DeskSnapshot, "desk" | "bodies">;
  open: boolean;
  disabled: boolean;
  desk: ReviewDesk;
}) {
  const { colors } = useAppearance();
  const { reviewId } = review;
  const mark = desk.marks.get(reviewId) ?? null;
  const from = a2aReviewSenderName(review, names.naming);
  const to = a2aReviewBotName(review, names.naming);
  return (
    <View style={[styles.selected, { borderBottomColor: colors.border }]}>
      <View style={styles.selectedHead}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${from} to ${to}`}
          accessibilityState={{ expanded: open }}
          onPress={() => owner.dispatch({ type: "expand", reviewId })}
          style={({ pressed }) => [
            styles.selectedName,
            pressed && common.pressed,
          ]}
        >
          <Symbol
            name={open ? "chevron.down" : "chevron.right"}
            size={12}
            color={colors.muted}
          />
          <View style={common.fill}>
            <AppText kind="subhead" weight="600">
              {from} → {to}
            </AppText>
            <Reason
              reason={a2aReviewNotableReason(review.reviewReason)}
              mark={mark}
            />
          </View>
        </Pressable>
        <IconButton
          symbol="xmark"
          size={15}
          tone="muted"
          label={`Remove ${from} to ${to}`}
          disabled={disabled}
          onPress={() => owner.dispatch({ type: "pick", reviewId })}
        />
      </View>
      {open ? (
        <View style={styles.selectedBody}>
          <MessageDetail
            review={review}
            names={names}
            mark={mark}
            body={bodies.get(reviewId)}
            onRetry={() => owner.retryBody(reviewId)}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The comment and the decision for exactly one target, `scope`. It is keyed
 * by that target, so a control drawn for one message never acts on another.
 */
function DecisionBar({
  scope,
  snapshot: { desk, state, bodies, comment },
  pending,
  desk: owner,
}: {
  scope: string;
  snapshot: DeskSnapshot;
  pending: Decision | null;
  desk: ReviewDesk;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const selection = desk.mode === "selection";
  const targets = selection
    ? desk.selection
    : desk.shown.filter((row) => row.reviewId === desk.currentId);
  const label = a2aReviewCommentLabel(
    a2aReviewSelectedSenderCount(
      targets.map((row) => row.reviewId),
      targets,
    ),
  );
  const tooLong = isA2aReviewCommentOverLimit(comment);
  const missing = selection ? desk.selectionMissing : 0;
  const read =
    selection ||
    (desk.currentId !== null && bodies.get(desk.currentId)?.kind === "body");
  const disabled =
    pending !== null ||
    state.cooldown ||
    !state.armed ||
    tooLong ||
    targets.length === 0 ||
    !read ||
    missing > 0;
  const count = selection ? ` ${targets.length}` : "";
  const decide = (decision: Decision) => {
    haptic("tap");
    void owner.decide(decision, scope);
  };
  return (
    <KeyboardStickyView offset={{ closed: 0, opened: bottom }}>
      <View
        style={[
          styles.bar,
          {
            paddingBottom: Math.max(bottom, 12),
            backgroundColor: colors.background,
            borderTopColor: colors.border,
          },
        ]}
      >
        {missing > 0 ? (
          <AppText kind="footnote" tone="notice">
            {`Selection incomplete: ${
              missing === 1
                ? "1 selected message isn’t"
                : `${missing} selected messages aren’t`
            } shown right now.`}
          </AppText>
        ) : state.armed ? null : (
          <View style={styles.hold}>
            <AppText kind="footnote" tone="notice" style={common.fill}>
              {selection
                ? "The selection changed."
                : "The message you were reading left the queue."}
            </AppText>
            <IconButton
              label="Continue"
              tone="accent"
              onPress={() => owner.dispatch({ type: "arm" })}
            />
          </View>
        )}
        <TextInput
          accessibilityLabel={label}
          placeholder={label}
          placeholderTextColor={colors.muted}
          multiline
          value={comment}
          editable={pending === null && missing === 0}
          onChangeText={(text) =>
            owner.dispatch({ type: "draft", key: scope, text })
          }
          style={[
            styles.comment,
            { color: colors.text, backgroundColor: colors.fill },
          ]}
        />
        {tooLong ? (
          <AppText kind="footnote" tone="error" accessibilityRole="alert">
            This comment is too long.
          </AppText>
        ) : null}
        {selection ? (
          <AppText kind="footnote" tone="muted">
            Applies to all selected messages
          </AppText>
        ) : null}
        <View style={styles.buttons}>
          <PrimaryButton
            kind="secondary"
            label={`Reject${count}`}
            busy={pending === "reject"}
            disabled={disabled}
            onPress={() => decide("reject")}
            style={common.fill}
          />
          <PrimaryButton
            label={`Approve${count}`}
            busy={pending === "approve"}
            disabled={disabled}
            onPress={() => decide("approve")}
            style={common.fill}
          />
        </View>
      </View>
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 28 },
  hint: { marginTop: 14 },
  selected: { borderBottomWidth: StyleSheet.hairlineWidth },
  selectedHead: { flexDirection: "row", alignItems: "center" },
  selectedName: {
    flex: 1,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
  },
  selectedBody: { paddingLeft: 24, paddingTop: 4, paddingBottom: 12 },
  bar: {
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  hold: { flexDirection: "row", alignItems: "center", gap: 8 },
  comment: {
    fontSize: 17,
    lineHeight: 22,
    minHeight: 44,
    maxHeight: 132,
    paddingHorizontal: 14,
    paddingTop: 11,
    paddingBottom: 11,
    borderRadius: 14,
    borderCurve: "continuous",
  },
  buttons: { flexDirection: "row", gap: 10 },
});
