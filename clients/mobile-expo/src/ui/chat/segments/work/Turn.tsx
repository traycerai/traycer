import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { isFastModeEnabled } from "@/components/home/data/landing-options";
import { RETIREMENT_HOLD_SHORT } from "@/components/chat/composer/chat-retirement-hold-context";
import { isWorkerSkillSegment } from "@/components/chat/segments/worker-skills";
import { pickWorkingVerb } from "@/components/chat/working-verb";
import { collectAssistantReplyText } from "@/lib/chat/collect-assistant-reply-text";
import { formatUsd, pickElapsedVerb } from "@/lib/chat/turn-footer-format";
import { formatWorkedFor } from "@/lib/format-duration";
import { formatMessageTimeWithSeconds } from "@/lib/relative-time";
import { segmentsShownInTranscript } from "@/stores/chats/hidden-transcript-notices";
import type {
  AssistantTurnMeta,
  ChatMessage,
} from "@/stores/composer/chat-store";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { isSilentBackground } from "./background";
import {
  Breathing,
  CopyButton,
  LiveClock,
  ProviderMark,
  styles as shared,
} from "./parts";
import { useSession } from "./session";

/** How a finished turn ended: how long it took, and what is behind it. */
export const TurnFooter = memo(function TurnFooter({
  message,
}: {
  message: ChatMessage;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const pauseReason = useSession(
    (state) => state.queuePauseReasonProtocolSupported,
  );
  const { assistantMeta, completedAt, stopped } = message;
  if (stopped !== null && !stopped.turnHadOutput)
    return (
      <View style={styles.row}>
        <Symbol name="stop.circle" size={13} color={colors.error} />
        <AppText kind="footnote" tone="error">
          Stopped before responding
        </AppText>
      </View>
    );
  if (completedAt === null || !showsEnding(message, pauseReason)) return null;
  const elapsed = formatWorkedFor(
    completedAt - startOf(message) - (message.pausedDurationMs ?? 0),
  );
  const reply = collectAssistantReplyText(
    message.segments.length === 0 && stopped !== null
      ? stopped.turnReplySegments
      : message.segments,
  );
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Shows the turn’s details"
        hitSlop={8}
        onPress={() =>
          navigator.present({
            title: "Turn details",
            detents: "fit",
            render: () => <DetailRows rows={turnRows(message)} />,
          })
        }
        style={({ pressed }) => [styles.press, pressed && shared.pressed]}
      >
        {stopped === null ? (
          <ProviderMark harnessId={assistantMeta?.provider ?? null} />
        ) : (
          <Symbol name="stop.circle" size={13} color={colors.error} />
        )}
        <AppText kind="footnote" tone="muted">
          {stopped === null ? (
            `${pickElapsedVerb(message.id)} for ${elapsed}`
          ) : (
            <>
              <AppText kind="footnote" tone="error">
                Stopped
              </AppText>
              {` · ${elapsed}`}
            </>
          )}
        </AppText>
      </Pressable>
      {reply === "" ? null : <CopyButton label="Copy reply" text={reply} />}
    </View>
  );
});

function startOf(message: ChatMessage): number {
  return message.elapsedStartedAt ?? message.createdAt;
}

/** A turn that ended in an error says so itself, and a silent one in its card. */
function showsEnding(
  message: ChatMessage,
  pauseReason: boolean | null,
): boolean {
  if (
    message.runState !== null ||
    message.showCompletionFooter === false ||
    isSilentBackground(message)
  )
    return false;
  if (message.stopped !== null) return true;
  const last = segmentsShownInTranscript(
    message.segments,
    pauseReason,
  ).findLast(
    (segment) =>
      segment.id !== message.routingSettledNoticeId &&
      !isWorkerSkillSegment(segment),
  );
  return last?.kind !== "error";
}

/** Who answered a turn, what it cost and when it ran. */
export function turnRows(
  message: ChatMessage,
): readonly (readonly [string, string])[] {
  const { completedAt, stopped, assistantMeta } = message;
  const now = Date.now();
  const rows: (readonly [string, string])[] = [
    ...(assistantMeta === null ? [] : agentRows(assistantMeta)),
    ["Started", formatMessageTimeWithSeconds(startOf(message), now)],
  ];
  if (stopped !== null)
    rows.push([
      "Stopped at",
      formatMessageTimeWithSeconds(stopped.stoppedAt, now),
    ]);
  else if (completedAt !== null)
    rows.push(["Finished", formatMessageTimeWithSeconds(completedAt, now)]);
  if (stopped?.reason) rows.push(["Reason", stopped.reason]);
  return rows;
}

export function DetailRows({
  rows,
}: {
  rows: readonly (readonly [string, string])[];
}) {
  const { colors } = useAppearance();
  return (
    <View style={styles.details}>
      {rows.map(([label, value], index) => (
        <View
          key={label}
          accessible
          style={[
            styles.detail,
            index > 0 && {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.border,
            },
          ]}
        >
          <AppText kind="body">{label}</AppText>
          <AppText kind="body" tone="muted" selectable style={styles.value}>
            {value}
          </AppText>
        </View>
      ))}
    </View>
  );
}

function agentRows(meta: AssistantTurnMeta): (readonly [string, string])[] {
  const { costEstimated, costUsd, envCredentialVar, profileLabel } = meta;
  const rows: (readonly [string, string])[] = [
    ["Provider", meta.providerLabel],
  ];
  if (envCredentialVar !== null)
    rows.push([
      "Profile",
      profileLabel === null
        ? `env: ${envCredentialVar} (sign-in bypassed)`
        : `${profileLabel} (bypassed — env: ${envCredentialVar})`,
    ]);
  else if (profileLabel !== null) rows.push(["Profile", profileLabel]);
  if (meta.modelLabel !== null) rows.push(["Model", meta.modelLabel]);
  if (meta.reasoningEffortLabel !== null)
    rows.push(["Reasoning", meta.reasoningEffortLabel]);
  if (isFastModeEnabled(meta.serviceTier))
    rows.push(["Speed", meta.serviceTierLabel ?? meta.serviceTier ?? ""]);
  if (costUsd !== null && costUsd > 0) {
    const cost = formatUsd(costUsd);
    rows.push([
      costEstimated ? "Est. cost" : "Cost",
      costEstimated && !cost.startsWith("<") ? `~${cost}` : cost,
    ]);
  }
  return rows;
}

/** The turn in progress. Its clock stops while the agent waits for a person. */
export const WorkingRow = memo(function WorkingRow({
  message,
}: {
  message: ChatMessage;
}) {
  const navigator = useNavigator();
  const held = useSession(
    ({ retirementHold }) => retirementHold?.kind === "previous_run",
  );
  const { assistantMeta, runState } = message;
  if (runState === null) return null;
  const waiting = held === true && runState !== "stopping";
  const explained = assistantMeta !== null || waiting;
  return (
    <Pressable
      accessibilityRole={explained ? "button" : undefined}
      accessibilityState={{ busy: true }}
      disabled={!explained}
      hitSlop={6}
      onPress={() =>
        navigator.present({
          title: "Turn details",
          detents: "fit",
          render: () => (
            <>
              {waiting ? (
                <AppText kind="body" style={styles.reason}>
                  {RETIREMENT_HOLD_SHORT}
                </AppText>
              ) : null}
              {assistantMeta === null ? null : (
                <DetailRows rows={agentRows(assistantMeta)} />
              )}
            </>
          ),
        })
      }
      style={({ pressed }) => [styles.row, pressed && shared.pressed]}
    >
      <ProviderMark harnessId={assistantMeta?.provider ?? null} />
      <Breathing active>
        <AppText kind="footnote" tone="muted">
          {runState === "stopping"
            ? "Stopping…"
            : waiting
              ? "Waiting…"
              : `${pickWorkingVerb(message.workingVerbSeed ?? message.id)}…`}
        </AppText>
      </Breathing>
      <LiveClock
        from={startOf(message)}
        pausedMs={message.pausedDurationMs ?? 0}
        pausedSince={message.pausedSinceMs ?? null}
      />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 32,
  },
  press: { flexDirection: "row", alignItems: "center", gap: 7 },
  reason: { paddingHorizontal: 16, paddingVertical: 11 },
  details: { paddingHorizontal: 16, paddingBottom: 12 },
  detail: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 16,
    paddingVertical: 11,
  },
  value: { flexShrink: 1, textAlign: "right" },
});
