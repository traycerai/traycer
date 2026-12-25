import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import {
  WORKTREE_TIER_LABEL,
  WORKTREE_TIER_TOOLTIP,
  type WorktreeTier,
} from "@traycer-clients/shared/worktree/classify-worktree";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import { useAppearance } from "../../../appearance";
import { AppText, type Tone } from "../../../parts";
import { useGrouped } from "../../controls";
import { reviewReasons, type WorktreeRow } from "./model";

/** "3h ago", kept current while it is on screen. */
export function useAgo(at: number): string {
  return formatRelativeTimestamp(at, useSampledNow());
}

const tones: Readonly<Record<WorktreeTier, Tone>> = {
  merged: "success",
  "at-base-commit": "success",
  unreferenced: "success",
  review: "notice",
  orphaned: "muted",
  "in-use": "muted",
};

export function stateLabel({ tier, check }: WorktreeRow): string {
  if (tier !== null) return WORKTREE_TIER_LABEL[tier];
  return check === "unknown" ? "Unknown" : "Checking…";
}

/** What the state means for this worktree. */
export function stateDetail(row: WorktreeRow): string {
  const { tier, check } = row;
  if (tier === null)
    return check === "unknown"
      ? "Activity status couldn't be loaded. Refresh to retry."
      : "Still checking this worktree's branch and PR state.";
  const reasons = reviewReasons(row);
  return [
    ...(reasons.length > 0 ? reasons : [WORKTREE_TIER_TOOLTIP[tier]]),
    ...(check === "unavailable"
      ? ["Status couldn't be refreshed; showing the last known tier."]
      : []),
  ].join("\n");
}

export function StatePill({ row }: { row: WorktreeRow }) {
  const { colors } = useAppearance();
  const tone = row.tier === null ? "muted" : tones[row.tier];
  return (
    <View style={[styles.pill, { backgroundColor: colors.fill }]}>
      <AppText kind="caption" tone={tone} weight="600">
        {stateLabel(row)}
      </AppText>
    </View>
  );
}

/** One row of a long list, drawn as part of an inset card. */
export function Card({
  first,
  last,
  children,
}: {
  first: boolean;
  last: boolean;
  children: ReactNode;
}) {
  const { card } = useGrouped();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: card },
        first && styles.first,
        last && styles.last,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    borderRadius: 8,
    borderCurve: "continuous",
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  card: { overflow: "hidden", borderCurve: "continuous" },
  first: { borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  last: { borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
});
