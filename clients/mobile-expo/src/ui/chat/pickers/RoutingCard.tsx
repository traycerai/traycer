import type { FallbackActionOutcome } from "@traycer/protocol/host/chat-fallback";
import type {
  PendingFallback,
  PendingReturn,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { SFSymbol } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import {
  CHOOSE_ANOTHER_MODEL_LABEL,
  DECIDING_LABEL,
  describeFallbackOutcome,
  fallbackReasonLabelFor,
  hostUnreachableLabel,
  joinCostClauses,
  queuedReturningClause,
  queuedWaitingClause,
  RECONNECTING_LABEL,
  ROUTING_SETTINGS_LABEL,
  STOP_WAITING_LABEL,
  SWITCH_BACK_LABEL,
  SWITCH_NOW_LABEL,
} from "@/components/chat/fallback/fallback-copy";
import {
  fallbackTupleIdentity,
  pendingFallbackOffersSignIn,
} from "@/components/chat/fallback/fallback-identity";
import type { FallbackReturnLowUsage } from "@/components/chat/fallback/fallback-return-low-usage";
import {
  countdownRefusalLabel,
  fallbackWaitingCardVisible,
  routingCountdownCountClauses,
  routingCountdownPlan,
  type RoutingCountdownPlan,
} from "@/components/chat/fallback/fallback-state";
import {
  routeSegmentEmphasis,
  routeTupleOf,
  routeTupleSegments,
  routeTupleText,
  type RouteTuple,
} from "@/components/chat/fallback/route-tuple";
import {
  formatResetCountdown,
  formatWaitTime,
  GRACE_COUNTDOWN_IMMINENT,
  useGraceCountdownState,
  useSampledNow,
} from "@/lib/relative-time";
import { call, type Remote, remoteOf } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { AppText, haptic, IconButton, Symbol, toast } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { titleKind } from "../composer/access";
import { useNames } from "../segments/cards/names";
import { useRouteChooser } from "../segments/cards/RouteChooser";
import { useTranscript } from "../segments/context";
import { BannerButton, bannerStyles } from "./Banner";
import { hostOf } from "./catalog";
import { openProviderSettings } from "./problems";
import { ProviderMark } from "./ProviderMark";
import { countdownHeadline, endName, returnReason } from "./routing-words";

/** What happens to a message its model could not run, while it is undecided. */
export function RoutingCard({
  pending,
  canAct,
}: {
  pending: PendingFallback;
  canAct: boolean;
}) {
  return fallbackWaitingCardVisible(pending) ? (
    <WaitingCard pending={pending} canAct={canAct} />
  ) : (
    <CountdownCard pending={pending} canAct={canAct} />
  );
}

function CountdownCard({
  pending,
  canAct,
}: {
  pending: PendingFallback;
  canAct: boolean;
}) {
  const { computer } = useTranscript();
  const { remote } = computer;
  const go = useNavigator();
  const choose = useRouteChooser();
  const { busy, cancel, proceed } = useAnswers(pending);
  const plan = routingCountdownPlan(pending);
  const destination = plan.kind === "switch" ? plan.destination : null;
  const { failedTuple } = pending;
  const names = useNames(
    destination === null ? [failedTuple] : [failedTuple, destination],
  );
  const failed = fallbackTupleIdentity(
    failedTuple,
    names.labelFor,
    names.modelLabelFor,
  );
  const from = routeTupleOf(failedTuple, names);
  const to = destination === null ? null : routeTupleOf(destination, names);
  const committed = pending.state === "switching";
  const off = busy !== null || !canAct || committed || plan.kind === "deciding";
  const open = () => choose({ kind: "countdown", pending });
  const signIn = () =>
    openProviderSettings(go, {
      hostId: hostOf(remote),
      harnessId: failedTuple.harnessId,
      profileId: failedTuple.profileId,
      tab: "usage",
      signIn: true,
    });
  const window = `${pending.traversalId}:${pending.impendingAction?.planId ?? "none"}`;
  return (
    <Frame
      symbol="exclamationmark.triangle.fill"
      tone="notice"
      cause={fallbackReasonLabelFor(pending.reason)}
      subject={`${failed.providerLabel} · ${failed.profileLabel}`}
      settings
      top={<Drain key={window} pending={pending} />}
      costs={joinCostClauses(routingCountdownCountClauses(pending, plan))}
      headline={
        <CountdownHeadline key={window} pending={pending} plan={plan} />
      }
      route={
        <Route
          from={from}
          to={to}
          change={canAct && !committed ? open : null}
        />
      }
      note={
        !canAct
          ? RECONNECTING_LABEL
          : !committed && plan.kind === "deciding"
            ? DECIDING_LABEL
            : null
      }
    >
      {plan.kind === "wait" && (
        <BannerButton
          primary
          label={CHOOSE_ANOTHER_MODEL_LABEL}
          disabled={off}
          onPress={open}
        />
      )}
      {plan.kind === "switch" &&
        (remote?.unaryVersion("chat.fallback.proceed") ?? null) !== null && (
          <BannerButton
            primary
            label={SWITCH_NOW_LABEL}
            busy={busy === "proceed"}
            disabled={off}
            onPress={proceed}
          />
        )}
      <BannerButton
        label={countdownRefusalLabel(pending, plan)}
        busy={busy === "cancel"}
        disabled={off}
        onPress={() =>
          cancel(pendingFallbackOffersSignIn(pending) ? signIn : null)
        }
      />
    </Frame>
  );
}

/** Alone in the card to draw again each second. */
function CountdownHeadline({
  pending,
  plan,
}: {
  pending: PendingFallback;
  plan: RoutingCountdownPlan;
}) {
  const { state, deadline } = pending;
  const left = useGraceCountdownState(state === "hold" ? deadline : null);
  const now = useSampledNow();
  return (
    <AppText kind="subhead" weight="600" style={styles.headline}>
      {countdownHeadline(
        state,
        plan,
        left?.label ?? GRACE_COUNTDOWN_IMMINENT,
        plan.kind === "wait" && plan.resumesAt !== null
          ? formatWaitTime(plan.resumesAt, now)
          : null,
      )}
    </AppText>
  );
}

/**
 * The time left, along the card's top edge. The computer sends when the window
 * ends and not how long it is, so it counts as full when the card first shows.
 */
function Drain({ pending }: { pending: PendingFallback }) {
  const { colors } = useAppearance();
  const { state, deadline, graceRemainingMs } = pending;
  const left = useSharedValue(1);
  const full = useRef(0);
  useEffect(() => {
    const remaining =
      state === "hold" && deadline !== null
        ? Math.max(0, deadline - Date.now())
        : state === "choosing"
          ? graceRemainingMs
          : null;
    if (remaining === null) return;
    full.current = Math.max(full.current, remaining);
    left.set(full.current === 0 ? 0 : remaining / full.current);
    if (state === "hold")
      left.set(
        withTiming(0, {
          duration: remaining,
          easing: Easing.linear,
          // A clock, not a flourish: standing still it would say nothing.
          reduceMotion: ReduceMotion.Never,
        }),
      );
    return () => cancelAnimation(left);
  }, [state, deadline, graceRemainingMs, left]);
  const fill = useAnimatedStyle(() => ({
    transform: [{ scaleX: left.get() }],
  }));
  return state === "switching" ||
    (state === "hold" && deadline === null) ? null : (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.track, { backgroundColor: colors.fill }]}
    >
      <Animated.View
        style={[styles.fill, { backgroundColor: colors.notice }, fill]}
      />
    </View>
  );
}

function WaitingCard({
  pending,
  canAct,
}: {
  pending: PendingFallback;
  canAct: boolean;
}) {
  const choose = useRouteChooser();
  const { busy, cancel } = useAnswers(pending);
  const { failedTuple } = pending;
  const names = useNames([failedTuple]);
  const failed = fallbackTupleIdentity(
    failedTuple,
    names.labelFor,
    names.modelLabelFor,
  );
  return (
    <Frame
      symbol="clock"
      tone="muted"
      cause={fallbackReasonLabelFor(pending.reason)}
      subject={`${failed.providerLabel} · ${failed.profileLabel}`}
      settings
      top={null}
      costs={joinCostClauses([queuedWaitingClause(pending.queuedItemsMoving)])}
      headline={<WaitingHeadline deadline={pending.deadline} />}
      route={
        <Route
          from={routeTupleOf(failedTuple, names)}
          to={null}
          change={null}
        />
      }
      note={canAct ? null : RECONNECTING_LABEL}
    >
      <BannerButton
        primary
        label={CHOOSE_ANOTHER_MODEL_LABEL}
        disabled={busy !== null || !canAct}
        onPress={() => choose({ kind: "waiting", pending })}
      />
      <BannerButton
        label={STOP_WAITING_LABEL}
        busy={busy === "cancel"}
        disabled={!canAct}
        onPress={() => cancel(null)}
      />
    </Frame>
  );
}

function WaitingHeadline({ deadline }: { deadline: number | null }) {
  const now = useSampledNow();
  return (
    <AppText kind="subhead" weight="600">
      {deadline === null || deadline <= now ? (
        "Resuming shortly…"
      ) : (
        <>
          Resuming at {formatWaitTime(deadline, now)}
          <AppText kind="subhead" tone="muted">
            {` · in about ${formatResetCountdown(deadline, now)}`}
          </AppText>
        </>
      )}
    </AppText>
  );
}

/** Offers the account the chat started on, once its limit has reset. */
export function ReturnCard({
  offer,
  low,
  canAct,
}: {
  offer: PendingReturn;
  /** The current account is itself running out. */
  low: FallbackReturnLowUsage | null;
  canAct: boolean;
}) {
  const { busy, giveBack } = useAnswers(offer);
  const { preferredTuple, fallbackTuple } = offer;
  const names = useNames([preferredTuple, fallbackTuple]);
  const [preferred, current] = [preferredTuple, fallbackTuple].map((tuple) =>
    fallbackTupleIdentity(tuple, names.labelFor, names.modelLabelFor),
  );
  const off = busy !== null || !canAct;
  return (
    <Frame
      symbol="checkmark.circle.fill"
      tone="success"
      cause={returnReason(preferred, current, low)}
      subject={null}
      settings={false}
      top={null}
      costs={joinCostClauses([queuedReturningClause(offer.queuedItemsMoving)])}
      headline={
        <AppText kind="subhead" weight="600">
          Switch back to {endName(preferred, current)}?
        </AppText>
      }
      route={
        <Route
          from={routeTupleOf(fallbackTuple, names)}
          to={routeTupleOf(preferredTuple, names)}
          change={null}
        />
      }
      note={canAct ? null : RECONNECTING_LABEL}
    >
      <BannerButton
        primary
        label={SWITCH_BACK_LABEL}
        busy={busy === "switch_back"}
        disabled={off}
        onPress={() => giveBack("switch_back")}
      />
      <BannerButton
        label={`Stay on ${endName(current, preferred)}`}
        busy={busy === "stay"}
        disabled={off}
        onPress={() => giveBack("stay")}
      />
    </Frame>
  );
}

/** The same message going out again to the same account. */
export function RetryLine({ pending }: { pending: PendingFallback }) {
  const { colors } = useAppearance();
  const names = useNames([pending.failedTuple]);
  const { providerLabel, profileLabel } = fallbackTupleIdentity(
    pending.failedTuple,
    names.labelFor,
    names.modelLabelFor,
  );
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      style={[
        bannerStyles.frame,
        styles.retry,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <ActivityIndicator size="small" color={colors.muted} />
      <AppText kind="footnote" tone="muted" style={styles.words}>
        {`Retrying on ${providerLabel} · ${profileLabel}… attempt ${pending.attempt} of ${pending.maxAttempts}`}
      </AppText>
    </View>
  );
}

type Answer = "cancel" | "proceed" | "switch_back" | "stay";

/**
 * Tells the computer what the person chose. The chat's own stream then moves
 * or removes the card, so an answer changes nothing here.
 */
function useAnswers({
  traversalId,
  revision,
}: Pick<PendingFallback, "traversalId" | "revision">) {
  const { computer, taskId, chat } = useTranscript();
  const kind = titleKind(chat);
  const [busy, setBusy] = useState<Answer | null>(null);
  const at = { epicId: taskId, chatId: chat.id, traversalId, revision };
  const answer = (
    name: Answer,
    send: (
      remote: Remote,
    ) => Promise<{ readonly outcome: FallbackActionOutcome }>,
    failed: string,
    applied: (() => void) | null,
  ) => {
    haptic("tap");
    setBusy(name);
    void Promise.resolve()
      .then(() => send(remoteOf(computer)))
      .then(({ outcome }) => {
        const refusal = describeFallbackOutcome(outcome, kind);
        if (refusal !== null) toast({ message: refusal });
        if (outcome === "applied") applied?.();
      })
      .catch(() => toast({ message: failed, tone: "error" }))
      .finally(() => setBusy(null));
  };
  return {
    busy,
    /** `applied` runs only once the routing has really stopped. */
    cancel: (applied: (() => void) | null) =>
      answer(
        "cancel",
        (remote) => call(remote, "chat.fallback.cancel", at, null),
        "Couldn’t stop model routing.",
        applied,
      ),
    proceed: () =>
      answer(
        "proceed",
        (remote) => call(remote, "chat.fallback.proceed", at, null),
        hostUnreachableLabel(kind),
        null,
      ),
    giveBack: (action: "switch_back" | "stay") =>
      answer(
        action,
        (remote) =>
          call(
            remote,
            "chat.fallback.returnToPreferred",
            { ...at, action },
            null,
          ),
        "Couldn’t switch back.",
        null,
      ),
  };
}

function Frame({
  symbol,
  tone,
  cause,
  subject,
  settings,
  top,
  headline,
  route,
  costs,
  note,
  children,
}: {
  symbol: SFSymbol;
  tone: "notice" | "muted" | "success";
  /** What happened, in the card's colour. */
  cause: string | null;
  subject: string | null;
  settings: boolean;
  top: ReactNode;
  headline: ReactNode;
  route: ReactNode;
  costs: string | null;
  /** Why the buttons are off. */
  note: string | null;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const go = useNavigator();
  return (
    <View
      accessibilityRole="alert"
      style={[
        bannerStyles.frame,
        styles.card,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      {top}
      <View style={styles.status}>
        <Symbol name={symbol} size={13} color={colors[tone]} />
        <AppText kind="footnote" tone="muted" style={styles.words}>
          {cause !== null && (
            <AppText kind="footnote" tone={tone} weight="500">
              {cause}
            </AppText>
          )}
          {cause !== null && subject !== null && " · "}
          {subject}
        </AppText>
        {settings && (
          <IconButton
            symbol="gearshape"
            size={15}
            tone="muted"
            label={ROUTING_SETTINGS_LABEL}
            onPress={() => go.openSettings("fallback")}
          />
        )}
      </View>
      {headline}
      {route}
      {costs !== null && (
        <AppText kind="footnote" tone="muted">
          {costs}
        </AppText>
      )}
      <View style={bannerStyles.actions}>
        {children}
        {note !== null && (
          <AppText kind="footnote" tone="muted">
            {note}
          </AppText>
        )}
      </View>
    </View>
  );
}

/** Where the message is, and where it goes. */
function Route({
  from,
  to,
  change,
}: {
  from: RouteTuple;
  to: RouteTuple | null;
  /** Opens the other places it can go, or null when it is settled. */
  change: (() => void) | null;
}) {
  const { colors } = useAppearance();
  if (to === null) return <End tuple={from} peer={null} end="single" />;
  const end = <End tuple={to} peer={from} end="to" />;
  return (
    <View style={styles.route}>
      <End tuple={from} peer={to} end="from" />
      <Symbol name="arrow.right" size={11} color={colors.muted} />
      {change === null ? (
        end
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Change destination: ${routeTupleText(to, from)}`}
          hitSlop={8}
          onPress={change}
          style={({ pressed }) => [
            styles.change,
            { backgroundColor: pressed ? colors.selected : colors.fill },
          ]}
        >
          {end}
          <Symbol name="chevron.down" size={10} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

const weights = { muted: undefined, plain: undefined, strong: "600" } as const;

function End({
  tuple,
  peer,
  end,
}: {
  tuple: RouteTuple;
  peer: RouteTuple | null;
  end: "from" | "to" | "single";
}) {
  return (
    <View style={styles.end}>
      <ProviderMark id={tuple.harnessId} size={14} />
      <AppText kind="footnote" tone="muted" style={styles.endWords}>
        {routeTupleSegments(tuple, peer).map((segment, index) => {
          const emphasis = routeSegmentEmphasis(segment, peer, end);
          return (
            <AppText
              key={segment.kind}
              kind="footnote"
              tone={emphasis === "muted" ? "muted" : "text"}
              weight={weights[emphasis]}
            >
              {index === 0 ? segment.text : ` · ${segment.text}`}
            </AppText>
          );
        })}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "column", gap: 6, overflow: "hidden" },
  track: { position: "absolute", top: 0, left: 0, right: 0, height: 3 },
  fill: { flex: 1, transformOrigin: "left" },
  status: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24 },
  words: { flex: 1 },
  headline: { fontVariant: ["tabular-nums"] },
  route: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  change: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: 4,
    borderRadius: 14,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  end: { flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 6 },
  endWords: { flexShrink: 1 },
  retry: { alignItems: "center" },
});
