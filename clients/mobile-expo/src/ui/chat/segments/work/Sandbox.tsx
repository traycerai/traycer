import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import type { SandboxCreatedSegment } from "@/components/chat/chat-activity-groups";
import { chatAgentSandboxStateCounts } from "@/lib/sandboxes/chat-agent-sandboxes";
import {
  SANDBOX_DESTROYED_PILL,
  SANDBOX_FROZEN_PILL,
  SANDBOX_STATUS_UNAVAILABLE_PILL,
} from "@/lib/sandboxes/sandbox-status-row";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { useCell } from "../../../settings/machine/cell";
import { sandboxServiceOf } from "../../../settings/machine/sandboxes/service";
import {
  SandboxTile,
  useSandboxPresences,
  type SandboxPresence,
} from "../../../tools/sandbox";
import { useTranscript } from "../context";
import { Line } from "./parts";
import { useOpen } from "./store";

/**
 * The sandboxes the agent created, as one line that opens to a tile for each.
 * They outlive the turn, so the line says how they stand now.
 */
export const SandboxGroup = memo(function SandboxGroup({
  segments,
}: {
  segments: readonly SandboxCreatedSegment[];
}) {
  const [open, toggle] = useOpen(segments[0].id);
  const { computer, taskId } = useTranscript();
  const presences = useSandboxPresences(
    computer,
    segments.map(({ sandbox }) => sandbox.sandboxId),
  );
  const count = segments.length;
  const listed = presences.flatMap((presence) =>
    presence.kind === "present" ? [presence.summary] : [],
  );
  // The cost list drops a destroyed sandbox, so a sum without it would
  // leave its cost out.
  const priced = useCell(
    listed.length === count ? sandboxServiceOf(computer).costs : null,
  );
  const cost = priced.failed
    ? null
    : sumToday(
        listed,
        new Map(
          priced.data?.sandboxes.map((row) => [
            row.sandboxId,
            row.todayMillicredits,
          ]),
        ),
      );
  return (
    <Line
      quiet
      symbol="shippingbox"
      title={[
        count === 1 ? "1 sandbox" : `${count} sandboxes`,
        ...stateWords(presences, listed),
        ...(cost === null ? [] : [`${formatSandboxMillicredits(cost)} today`]),
      ].join(" · ")}
      open={open}
      onPress={toggle}
    >
      <View style={styles.tiles}>
        {segments.map(({ id, sandbox }) => (
          <SandboxTile key={id} taskId={taskId} sandbox={sandbox} />
        ))}
      </View>
    </Line>
  );
});

function sumToday(
  sandboxes: readonly SandboxSummary[],
  today: ReadonlyMap<string, number>,
): number | null {
  let total = 0;
  for (const { id } of sandboxes) {
    const cost = today.get(id);
    if (cost === undefined) return null;
    total += cost;
  }
  return total;
}

/** A state all of them share needs no count. */
function stateWords(
  presences: readonly SandboxPresence[],
  listed: readonly SandboxSummary[],
): readonly string[] {
  // The list keeps a destroyed sandbox's row until it is next read.
  const standing = listed.filter(({ state }) => state !== "destroyed");
  const counted = (kind: SandboxPresence["kind"]) =>
    presences.filter((presence) => presence.kind === kind).length;
  return [
    ...chatAgentSandboxStateCounts(standing),
    {
      pill: SANDBOX_DESTROYED_PILL,
      count: counted("ended") + listed.length - standing.length,
    },
    {
      pill: SANDBOX_FROZEN_PILL,
      count: standing.filter(({ frozen }) => frozen).length,
    },
    { pill: SANDBOX_STATUS_UNAVAILABLE_PILL, count: counted("stale") },
  ]
    .filter(({ count }) => count > 0)
    .map(({ pill, count }) =>
      count === presences.length
        ? pill.word
        : `${count} ${pill.word.toLowerCase()}`,
    );
}

const styles = StyleSheet.create({ tiles: { gap: 8 } });
