import type { StagePrice } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

type SandboxWakeRate = Pick<
  SandboxSummary,
  "id" | "hostId" | "environmentId" | "priceMcPerHour"
>;

/** The terms shown before a first action, retained when a pending send takes over. */
export type SandboxWakeQuote = SandboxWakeRate & {
  readonly teamId: string | null;
};

export function sandboxWakeQuote(
  { id, hostId, environmentId, priceMcPerHour }: SandboxSummary,
  teamId: string | null,
): SandboxWakeQuote {
  return { id, hostId, environmentId, priceMcPerHour, teamId };
}

/** Compare the unrounded quote, including both ends of an elastic offer. */
export function sameWakeRate(
  shown: SandboxWakeRate,
  current: SandboxWakeRate,
): boolean {
  const a = shown.priceMcPerHour;
  const b = current.priceMcPerHour;
  return (
    shown.id === current.id &&
    shown.hostId === current.hostId &&
    shown.environmentId === current.environmentId &&
    a?.awakeMc === b?.awakeMc &&
    a?.offer?.startAwakeMc === b?.offer?.startAwakeMc &&
    a?.offer?.ceilingAwakeMc === b?.offer?.ceilingAwakeMc
  );
}

export function sameStageRate(
  a: StagePrice | undefined | null,
  b: StagePrice | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.awakeMcPerHour === b.awakeMcPerHour &&
    a.offer?.startAwakeMc === b.offer?.startAwakeMc &&
    a.offer?.ceilingAwakeMc === b.offer?.ceilingAwakeMc
  );
}
