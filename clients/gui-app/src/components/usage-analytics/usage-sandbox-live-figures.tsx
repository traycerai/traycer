import { memo, useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { useSandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  useHostReadTurns,
  useSandboxRowHostRead,
} from "@/hooks/sandboxes/use-sandbox-row-host-read";
import type { HostReadTurns } from "@/lib/sandboxes/host-read-turns";
import {
  SANDBOX_ROW_FILTER_NONE,
  sandboxRowAwake,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  resolveOwnerLiveSandboxes,
  type UsageSandboxLiveFigures,
} from "@/lib/usage-analytics/usage-sandbox-live-figures";
import {
  createSandboxRowFactsStore,
  usePublishSandboxRowReads,
  type SandboxRowFactsStore,
} from "@/stores/sandboxes/sandbox-row-facts-store";
import { requestSandboxesPageConfiguration } from "@/stores/sandboxes/sandboxes-page-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

const NO_SANDBOXES: readonly SandboxSummary[] = [];

const AwakeSandboxIdleProbe = memo(function AwakeSandboxIdleProbe(props: {
  readonly summary: SandboxSummary;
  readonly turns: HostReadTurns;
  readonly facts: SandboxRowFactsStore;
}): ReactNode {
  const { nothingRunning } = useSandboxRowHostRead(
    props.summary,
    false,
    props.turns,
  );
  usePublishSandboxRowReads(props.facts, props.summary.id, {
    awake: sandboxRowAwake(props.summary),
    nothingRunning,
  });
  return null;
});

/**
 * Resolves the two live figures ("Awake now" and "Awake with nothing running")
 * for the picked Usage owner, mounting headless turn-taking host probes for
 * awake sandboxes. Must only be mounted beneath `<HostRuntimeProvider>`.
 */
export function UsageSandboxLiveFiguresProvider(props: {
  readonly owner: UsageOwnerScope;
  readonly sandboxes: readonly SandboxSummary[] | null;
  readonly renderBody: (live: UsageSandboxLiveFigures | null) => ReactNode;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const resolved = useMemo(
    () =>
      resolveOwnerLiveSandboxes({
        owner: props.owner,
        sandboxes: props.sandboxes,
        configurations,
      }),
    [props.owner, props.sandboxes, configurations],
  );
  const awakeRows = useMemo(
    () =>
      resolved === null ? NO_SANDBOXES : resolved.rows.filter(sandboxRowAwake),
    [resolved],
  );
  const turns = useHostReadTurns(awakeRows.length > 0);
  const [facts] = useState(createSandboxRowFactsStore);
  const published = useStore(facts);
  const { openSettings } = useSystemTabModalActions();
  let live: UsageSandboxLiveFigures | null = null;
  if (resolved !== null) {
    const allAnswered = awakeRows.every(
      (row) => typeof published.get(row.id)?.nothingRunning === "boolean",
    );
    const nothingRunning = allAnswered
      ? awakeRows.filter(
          (row) => published.get(row.id)?.nothingRunning === true,
        ).length
      : null;
    const { configuration } = resolved;
    live = {
      awake: awakeRows.length,
      total: resolved.rows.length,
      nothingRunning,
      onReview: () => {
        requestSandboxesPageConfiguration({
          kind: "filter",
          configuration,
          filter: { ...SANDBOX_ROW_FILTER_NONE, nothingRunning: true },
        });
        openSettings({
          section: "sandboxes",
          resetToGeneral: false,
          tab: null,
          draft: null,
          hostId: null,
        });
      },
    };
  }
  // Keep one stable Fragment position whether live figures are resolved or
  // null so configuration/list transitions never remount the report body or
  // drop keyboard focus.
  return (
    <>
      {awakeRows.map((row) => (
        <AwakeSandboxIdleProbe
          key={row.id}
          summary={row}
          turns={turns}
          facts={facts}
        />
      ))}
      {props.renderBody(live)}
    </>
  );
}
