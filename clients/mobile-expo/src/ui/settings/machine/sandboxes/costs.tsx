import { useEffect } from "react";
import { AppState } from "react-native";
import {
  formatSandboxDay,
  sandboxCardShowsCostView,
} from "@/components/hosts/sandbox-card-model";
import {
  formatRunway,
  sandboxBalanceMc,
  sandboxCostTodayMc,
  sandboxKeptFilesMc,
  sandboxRunwayMinutes,
  sandboxRunwayWarning,
} from "@/lib/sandboxes/sandbox-balance";
import {
  SANDBOX_KEPT_FILES_LABEL,
  awakeHourlyRate,
  formatSandboxChargeRoundedUp,
  formatSandboxCost,
  formatSandboxDollars,
  hourlyRate,
} from "@/lib/sandboxes/sandbox-strings";
import type {
  SandboxCost,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { Group, Note, Row } from "../../controls";
import { useCell, type CellReading } from "../cell";
import { useSandboxService } from "./model";
import { readError } from "./service";

const COSTS_POLL_MS = 60_000;

/** What sandboxes cost, read again each minute while any of them is charged. */
export function useCosts(): CellReading<UserSandboxCost> {
  const { costs } = useSandboxService();
  const reading = useCell(costs);
  const { data, failed, refresh } = reading;
  const moving =
    failed ||
    (data?.sandboxes.some(
      (cost) => cost.frozen || cost.currentRateMillicreditsPerHour > 0,
    ) ??
      false);
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
    }, COSTS_POLL_MS);
    return () => clearInterval(timer);
  }, [moving, refresh]);
  return reading;
}

function chargedSince({ charged }: SandboxCost): string {
  const total = charged.computeMillicredits + charged.storageMillicredits;
  return `${formatSandboxCost(total)} since ${formatSandboxDay(charged.sinceCreatedAt)}`;
}

function balanceLine(
  balanceMc: number,
  burnMcPerHour: number | null,
  frozen: boolean,
): string {
  const balance = formatSandboxDollars(balanceMc);
  if (frozen || burnMcPerHour === null) return balance;
  const minutes = sandboxRunwayMinutes(balanceMc, burnMcPerHour);
  return minutes === null
    ? balance
    : `${balance}, about ${formatRunway(minutes)} at your current burn`;
}

/** What one sandbox costs, and for the person's own what it has cost. */
export function CostGroups({
  row,
  ofTeam,
  now,
}: {
  row: SandboxSummary;
  ofTeam: boolean;
  now: number;
}) {
  const price = row.priceMcPerHour;
  const free = row.kind === "automation" && !ofTeam && price === null;
  const ledger = sandboxCardShowsCostView(ofTeam);
  return (
    <>
      {(free || price !== null) && (
        <Group title="Costs">
          {price === null ? (
            <Row label="Rate" value="Free" />
          ) : (
            <>
              <Row
                label="While awake"
                value={awakeHourlyRate(price.awakeMc, price.offer ?? null)}
              />
              <Row
                label="While suspended or stopped"
                value={hourlyRate(Math.max(price.suspendedMc, price.stoppedMc))}
              />
            </>
          )}
        </Group>
      )}
      {ledger && <Ledger row={row} now={now} />}
    </>
  );
}

function Ledger({ row, now }: { row: SandboxSummary; now: number }) {
  const service = useSandboxService();
  const costs = useCosts();
  const user = useCell(service.user);
  const cost =
    costs.data?.sandboxes.find((item) => item.sandboxId === row.id) ?? null;
  const balance = sandboxBalanceMc(user.data);
  const burn = costs.data?.awakeBurnMillicreditsPerHour ?? null;
  const kept = sandboxKeptFilesMc(cost, row.frozen);
  const warning = sandboxRunwayWarning(balance, burn);
  if (cost === null && costs.failed)
    return (
      <Group footer={readError(costs.error).message}>
        <Row
          label="Couldn't load the cost"
          detail="Try again"
          symbol="arrow.clockwise"
          chevron={false}
          busy={costs.loading}
          onPress={() => void costs.refresh()}
        />
      </Group>
    );
  const shown = (value: (cost: SandboxCost) => string) =>
    cost === null ? (costs.data === null ? "Loading…" : "—") : value(cost);
  return (
    <>
      <Group>
        <Row
          label="Today"
          value={shown((item) =>
            formatSandboxCost(sandboxCostTodayMc(item, now)),
          )}
        />
        <Row label="Charged" detail={shown(chargedSince)} />
        <Row
          label="Compute"
          value={shown((item) =>
            formatSandboxCost(item.charged.computeMillicredits),
          )}
        />
        <Row
          label="Storage"
          value={shown((item) =>
            formatSandboxCost(item.charged.storageMillicredits),
          )}
        />
        {kept !== null && (
          <Row
            label={SANDBOX_KEPT_FILES_LABEL}
            value={formatSandboxChargeRoundedUp(kept)}
          />
        )}
        <Row
          label="Pending"
          value={shown((item) => formatSandboxCost(item.pendingMillicredits))}
        />
        {balance !== null && (
          <Row
            label="Balance"
            detail={balanceLine(balance, burn, row.frozen)}
          />
        )}
      </Group>
      {warning.kind !== "none" && (
        <Note>
          {warning.kind === "critical"
            ? `Credits run out in ${formatRunway(warning.runwayMinutes)} at your sandboxes' current burn. Awake sandboxes freeze when they do; add credits to keep them running.`
            : `Credits cover about ${formatRunway(warning.runwayMinutes)} at your sandboxes' current burn. Add credits to keep them running.`}
        </Note>
      )}
    </>
  );
}
