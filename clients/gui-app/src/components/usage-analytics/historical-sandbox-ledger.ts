import type {
  SandboxCost,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { ReadProps } from "@/components/usage-analytics/historical-sandbox-target";
import { sandboxDetailsEntry } from "@/lib/sandboxes/sandbox-details-provider";
import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import { formatSandboxCost } from "@/lib/sandboxes/sandbox-strings";
import { formatSandboxMillicredits as amount } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

export interface Ledger {
  readonly created: string;
  readonly charges: string;
  readonly history: readonly string[];
  readonly exact: readonly string[];
}

// Ownership cuts can truncate the last interval or leave gaps between intervals.
function ledger(
  cost: SandboxCost,
  summary: SandboxSummary,
  props: ReadProps,
): Ledger | null {
  const { charged, pendingMillicredits: pending, history, segments } = cost;
  if (
    history.length === 0 ||
    history.some((line, i) => {
      const next = history.at(i + 1);
      return (
        (line.untilAt !== null && line.untilAt < line.at) ||
        (next !== undefined &&
          (line.untilAt === null || line.untilAt > next.at))
      );
    })
  )
    return null;
  const events = sandboxDetailsEntry({
    summary,
    cost,
    personal: props.personal,
    // The ledger is of the past, whoever pays now.
    payerLost: false,
    viewerUserId: props.viewer,
    now: Date.now(),
    wakeString: null,
  }).history;
  const stamp = (time: number) => new Date(time).toISOString();
  const compute = charged.computeMillicredits,
    storage = charged.storageMillicredits;
  const shown = (mc: number) => (mc === 0 ? amount(0) : formatSandboxCost(mc));
  return {
    created: formatSandboxDate(charged.sinceCreatedAt, true),
    charges: `Charged for compute ${shown(compute)} · Storage ${shown(storage)} · Pending ${shown(pending)}`,
    history: events.map((e) =>
      [e.at === null ? null : formatSandboxDate(e.at, true), e.label, e.value]
        .filter(Boolean)
        .join(" "),
    ),
    exact: [
      `Created ${stamp(charged.sinceCreatedAt)}`,
      `Compute ${amount(compute)} · Storage ${amount(storage)} · Pending ${amount(pending)}`,
      "By operation",
      ...history.map(
        ({ at, untilAt, fromState, state, millicredits }) =>
          `${stamp(at)}${untilAt === null ? "" : " – " + stamp(untilAt)} · ${fromState} → ${state} · ${amount(millicredits)}`,
      ),
      ...(segments.length ? ["By segment (same charges as above)"] : []),
      ...segments.map(
        ({ fromAt, toAt, state, millicredits }) =>
          `${stamp(fromAt)} – ${stamp(toAt)} · ${state} · ${amount(millicredits)}`,
      ),
    ],
  };
}

export async function readLedger(props: ReadProps, current: () => boolean) {
  const { auth, sandboxId, environmentId, label } = props;
  if (environmentId === null || !current()) return null;
  const result = await auth.getSandbox(sandboxId);
  if (!current() || result.kind !== "ok") return null;
  const row = result.sandbox;
  if (
    row.id !== sandboxId ||
    row.state !== "destroyed" ||
    row.displayName !== label ||
    row.environmentId !== environmentId
  )
    return null;
  const answer = await auth.getSandboxCost(sandboxId, getViewerTimeZone());
  if (!current() || answer.kind !== "ok") return null;
  const cost = answer.cost;
  if (
    cost.sandboxId !== sandboxId ||
    cost.state !== "destroyed" ||
    cost.charged.sinceCreatedAt !== row.createdAt
  )
    return null;
  return ledger(cost, row, props);
}
