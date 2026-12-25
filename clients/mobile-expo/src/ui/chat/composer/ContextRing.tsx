import { memo, useMemo } from "react";
import { Pressable, StyleSheet, Switch, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import type { TokenUsage } from "@traycer/protocol/persistence/epic/foundation";
import {
  buildContextUsageRows,
  computeEffectiveContextUsage,
  DESTRUCTIVE_PERCENT_LEFT,
  formatContextUsageRowValue,
  formatContextWindowTokens,
} from "@/components/chat/context-usage";
import { useRegionShown, useRegionValue } from "@/lib/layout-overrides";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  isWindowedTranscript,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import type { ChatSession } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, Group, haptic, Row, Symbol } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { Surface } from "../Chrome";
import { useChatState, useSession } from "../segments/cards/session";
import { useCarryTranscript } from "../segments/context";

const SIZE = 20;
const WIDTH = 3;
const RADIUS = (SIZE - WIDTH) / 2;
const LENGTH = 2 * Math.PI * RADIUS;

/** The running turn's reading, else the last one a reply came with. */
function usageOf(state: ChatSessionState): TokenUsage | null {
  if (state.liveTurnUsage !== null) return state.liveTurnUsage;
  if (isWindowedTranscript(state))
    return state.transcriptDerived.latestAssistantUsage;
  for (let index = state.messages.length - 1; index >= 0; index--) {
    const message = state.messages[index];
    if (message.role === "assistant" && message.usage !== null)
      return message.usage;
  }
  return null;
}

const percentOf = (state: ChatSessionState) =>
  computeEffectiveContextUsage(usageOf(state))?.percentLeft ?? null;

function shadeOf(left: number): "danger" | "notice" | "muted" {
  if (left <= DESTRUCTIVE_PERCENT_LEFT) return "danger";
  return left <= 25 ? "notice" : "muted";
}

const pin = (pinBreakdown: boolean) =>
  useLayoutStore.getState().setRegionValues("contextUsage", { pinBreakdown });

/** How much of the context window is left. Nothing where it isn't reported. */
export const ContextRing = memo(function ContextRing({
  session,
}: {
  session: ChatSession | null;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  const shown = useRegionShown("contextUsage");
  const pinned = useRegionValue("contextUsage", "pinBreakdown");
  const numbered = useRegionValue("contextUsage", "style") === "ring";
  const left = useChatState(session, percentOf, null);
  if (!shown || pinned || left === null) return null;
  const color = colors[shadeOf(left)];
  return (
    <Surface style={styles.ring} interactive>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Context window, ${left}% left`}
        hitSlop={5}
        onPress={() => {
          haptic("tap");
          navigator.present({
            title: "Context window",
            detents: "fit",
            render: () => carry(<Breakdown />),
          });
        }}
        style={styles.press}
      >
        <Svg width={SIZE} height={SIZE}>
          <Circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            stroke={colors.fill}
            strokeWidth={WIDTH}
            fill="none"
          />
          <Circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            stroke={color}
            strokeWidth={WIDTH}
            strokeLinecap="round"
            strokeDasharray={[LENGTH, LENGTH]}
            strokeDashoffset={LENGTH * (1 - left / 100)}
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            fill="none"
          />
        </Svg>
        {numbered && (
          <AppText
            kind="caption"
            weight="600"
            maxFontSizeMultiplier={1}
            style={[styles.number, { color }]}
          >
            {left}
          </AppText>
        )}
      </Pressable>
    </Surface>
  );
});

/** The reading in words under the folders, once the person pinned it there. */
export const PinnedContext = memo(function PinnedContext({
  session,
}: {
  session: ChatSession | null;
}) {
  const { colors } = useAppearance();
  const shown = useRegionShown("contextUsage");
  const pinned = useRegionValue("contextUsage", "pinBreakdown");
  const fields = useRegionValue("contextUsage", "pinnedFields");
  const usage = useChatState(
    session,
    (state) => (shown && pinned ? usageOf(state) : null),
    null,
  );
  const effective = useMemo(() => computeEffectiveContextUsage(usage), [usage]);
  if (effective === null) return null;
  return (
    <Surface style={styles.pinned}>
      <AppText
        kind="footnote"
        weight="500"
        style={{ color: colors[shadeOf(effective.percentLeft)] }}
      >
        {`Context ${effective.percentLeft}% left`}
      </AppText>
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={1}
        style={styles.used}
      >
        {fields.includes("used")
          ? `${formatContextWindowTokens(effective.used)} / ${formatContextWindowTokens(effective.window)} used`
          : ""}
      </AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Unpin context usage breakdown"
        hitSlop={12}
        onPress={() => {
          haptic("selection");
          pin(false);
        }}
      >
        <Symbol name="pin.slash" size={13} color={colors.muted} />
      </Pressable>
    </Surface>
  );
});

function Breakdown() {
  const pinned = useRegionValue("contextUsage", "pinBreakdown");
  const usage = useChatState(useSession(), usageOf, null);
  const effective = useMemo(() => computeEffectiveContextUsage(usage), [usage]);
  if (usage === null || effective === null) return null;
  return (
    <View style={styles.sheet}>
      <AppText kind="title">{`${effective.percentLeft}% left`}</AppText>
      <Group>
        {buildContextUsageRows(usage, effective).map((row) => (
          <Row
            key={row.key}
            title={row.label}
            value={formatContextUsageRowValue(row)}
          />
        ))}
      </Group>
      <Group>
        <Row
          title="Pin breakdown"
          trailing={<Switch value={pinned} onValueChange={pin} />}
        />
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: { borderRadius: 18, width: 36, height: 36 },
  press: { flex: 1, alignItems: "center", justifyContent: "center" },
  number: { position: "absolute", fontSize: 8, lineHeight: 10 },
  pinned: {
    minHeight: 34,
    borderRadius: 17,
    marginBottom: 8,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  used: { flex: 1 },
  sheet: { padding: 16, gap: 12 },
});
