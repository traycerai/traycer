import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  stageConfigurationCopy,
  type StageConfiguration,
  type StagePrice,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  SANDBOX_NOT_STARTED_UNPRICED,
  SANDBOX_NOT_STARTED_YET,
  awakeHourlyRate,
  costLine,
  sandboxPriceUnknownLine,
} from "@/lib/sandboxes/sandbox-strings";

export type SandboxWakeSubject = Pick<
  SandboxSummary,
  "id" | "hostId" | "kind" | "priceMcPerHour"
>;

/** What waking a sandbox costs, as a press on it brings it up. */
export interface SandboxWakeCost {
  /** Changes with the sandbox, its payer and its price. */
  readonly key: string;
  readonly priced: boolean;
  readonly cost: string;
  readonly next: string;
}

/** What a staged sandbox's start costs, under the price line its surface shows. */
export function stagedStartCost(
  target: unknown,
  configuration: StageConfiguration,
  price: StagePrice | null,
  costLine: string,
): SandboxWakeCost {
  const priced = price !== null;
  return {
    key: JSON.stringify([target, price]),
    priced,
    cost: priced
      ? costLine
      : sandboxPriceUnknownLine(stageConfigurationCopy(configuration)),
    next: priced ? SANDBOX_NOT_STARTED_YET : SANDBOX_NOT_STARTED_UNPRICED,
  };
}

/**
 * `null` where the wake costs nothing: a person's own Automations pod, which
 * the server leaves unpriced only while it does not charge for it. Any other
 * sandbox with no price, or not read yet, is paid at a price not known here.
 */
export function sandboxWakeCost(
  sandbox: SandboxWakeSubject | null,
  configuration: StageConfiguration | null,
): SandboxWakeCost | null {
  const price = sandbox?.priceMcPerHour ?? null;
  const payer =
    configuration === null ? null : stageConfigurationCopy(configuration);
  const key = JSON.stringify([sandbox?.id, payer, price]);
  if (price === null) {
    if (sandbox?.kind === "automation" && payer?.kind === "personal")
      return null;
    return {
      key,
      priced: false,
      cost: sandboxPriceUnknownLine(payer),
      next: SANDBOX_NOT_STARTED_UNPRICED,
    };
  }
  const offer = price.offer ?? null;
  return {
    key,
    priced: true,
    cost:
      payer === null
        ? `${awakeHourlyRate(price.awakeMc, offer)} while awake`
        : costLine(price.awakeMc, offer, payer),
    next: SANDBOX_NOT_STARTED_YET,
  };
}
