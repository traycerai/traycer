import { useCallback, type ReactNode } from "react";
import type { AgentActivityCoverage } from "@/lib/agent-activity";
import { useMeterStatusAnimation } from "@/lib/animation/status-animation-clock";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { cn } from "@/lib/utils";
import type { RailBadgeKind } from "./rail-badge-kind";
import { sideTabAgentsAreFloor } from "./side-tab-live-agents";
import {
  PIP_FILL,
  type MeterPip,
  SIDE_TAB_METER_CLASS,
  SIDE_TAB_METER_MORE_CLASS,
  SIDE_TAB_METER_PIP_CLASS,
} from "./side-strip-tokens";

/**
 * A task's live agents by tier, from `useEpicAgentActivity`, and whether the
 * activity plane reaches every machine they could be on. Under `unserved` the
 * counts are what is known, a floor, and the meter says so.
 */
export interface SideTabLiveAgents {
  readonly turn: number;
  readonly background: number;
  readonly coverage: AgentActivityCoverage;
}

/** The most pips a meter draws; the rest become "+N". */
const METER_MAX_PIPS = 4;
/** The breathing pips' 1.6 s period and stagger, so a run of them reads as a wave. */
const BREATHE_CYCLE_MS = 1600;
const BREATHE_HALF_CYCLE_MS = BREATHE_CYCLE_MS / 2;
const BREATHE_STAGGER_MS = 250;
const BREATHE_MIN_OPACITY = 0.35;
const BREATHE_OPACITY_SPAN = 1 - BREATHE_MIN_OPACITY;

/** CSS `ease-in-out` (`cubic-bezier(0.42, 0, 0.58, 1)`) solved for progress `x` in `[0, 1]`. */
function cssEaseInOut(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let step = 0; step < 10; step += 1) {
    const bx = ((0.52 * t - 0.78) * t + 1.26) * t - x;
    if (Math.abs(bx) < 1e-9) break;
    if (bx < 0) lo = t;
    else hi = t;
    const dbx = (1.56 * t - 1.56) * t + 1.26;
    const next = t - bx / dbx;
    t = next > lo && next < hi ? next : 0.5 * (lo + hi);
  }
  return (3 - 2 * t) * t * t;
}

function pipBreathOpacity(elapsedMs: number, slot: number): number {
  const shifted = elapsedMs - slot * BREATHE_STAGGER_MS;
  const cycleMs =
    ((shifted % BREATHE_CYCLE_MS) + BREATHE_CYCLE_MS) % BREATHE_CYCLE_MS;
  const halfProgress =
    cycleMs <= BREATHE_HALF_CYCLE_MS
      ? cycleMs / BREATHE_HALF_CYCLE_MS
      : (BREATHE_CYCLE_MS - cycleMs) / BREATHE_HALF_CYCLE_MS;
  return (
    BREATHE_MIN_OPACITY + BREATHE_OPACITY_SPAN * cssEaseInOut(halfProgress)
  );
}

function formatPipOpacity(opacity: number): string {
  return String(Math.round(opacity * 10_000) / 10_000);
}

function clearPipOpacity(element: HTMLSpanElement): void {
  element.style.opacity = "";
}

function MeterPipDot(props: {
  readonly kind: MeterPip;
  readonly slot: number;
  readonly size: "tile" | "row";
  readonly breathing: boolean;
}): ReactNode {
  const { kind, slot, size, breathing } = props;
  const write = useCallback(
    (element: HTMLSpanElement, elapsedMs: number) => {
      element.style.opacity = formatPipOpacity(
        pipBreathOpacity(elapsedMs, slot),
      );
    },
    [slot],
  );
  const ref = useMeterStatusAnimation(write, clearPipOpacity);
  return (
    <span
      ref={breathing ? ref : undefined}
      data-pip={kind}
      data-breathing={breathing ? true : undefined}
      className={cn(
        "block shrink-0",
        SIDE_TAB_METER_PIP_CLASS[size],
        PIP_FILL[kind],
      )}
    />
  );
}

/**
 * What a meter's last pip can say. Never an unread reply: the row says that
 * with its bold title.
 */
type MeterAttention = Exclude<RailBadgeKind, "unread">;

const ATTENTION_PIP: Readonly<Record<MeterAttention, MeterPip>> = {
  approval: "waiting",
  reply: "waiting",
  failed: "failed",
};

/**
 * "2 running, 1 background, waiting for you" - the meter's accessible name.
 * A floor says "2+ running", the account row's "N+" language.
 */
function sideTabMeterLabel(
  agents: SideTabLiveAgents,
  attention: MeterAttention | null,
): string {
  const floor = sideTabAgentsAreFloor(agents) ? "+" : "";
  const parts: string[] = [];
  if (agents.turn > 0) parts.push(`${String(agents.turn)}${floor} running`);
  if (agents.background > 0) {
    parts.push(`${String(agents.background)}${floor} background`);
  }
  if (attention !== null) parts.push(ATTENTION_LABEL[attention]);
  return parts.join(", ");
}

const ATTENTION_LABEL: Readonly<Record<MeterAttention, string>> = {
  approval: "waiting for your approval",
  reply: "waiting for your reply",
  failed: "failed",
};

/**
 * The meter: one pip per live agent - a breathing pip for a turn, a
 * hollow one for background work - then one coloured pip for the task's
 * attention state, which is never the one cut. At most four pips; the agents
 * that do not fit become "+N". A trailing "+" marks known agents on a plane
 * that misses a machine: two pips and "+" read as the account row's "2+".
 * Static when motion is off.
 *
 * The tile always mounts it, empty or not, so the monogram above it stays put;
 * the row mounts it only when it has something to say.
 */
export function SideTabMeter(props: {
  readonly agents: SideTabLiveAgents;
  readonly attention: MeterAttention | null;
  readonly size: "tile" | "row";
}): ReactNode {
  const motionEnabled = useMotionEnabled();
  const { agents, attention, size } = props;
  const agentCount = agents.turn + agents.background;
  const attentionSlots = attention === null ? 0 : 1;
  const shownAgents = Math.min(agentCount, METER_MAX_PIPS - attentionSlots);
  // A pip's slot is its identity: the order is the meaning.
  const pips: { readonly kind: MeterPip; readonly slot: number }[] = [];
  for (let slot = 0; slot < shownAgents; slot += 1) {
    pips.push({ kind: slot < agents.turn ? "turn" : "background", slot });
  }
  if (attention !== null) {
    pips.push({ kind: ATTENTION_PIP[attention], slot: pips.length });
  }
  const more = agentCount - shownAgents;
  const floor = sideTabAgentsAreFloor(agents);
  const label = sideTabMeterLabel(agents, attention);
  return (
    <span
      data-testid="side-tab-meter"
      role={pips.length === 0 ? undefined : "img"}
      aria-label={pips.length === 0 ? undefined : label}
      className={cn("flex shrink-0 items-center", SIDE_TAB_METER_CLASS[size])}
    >
      {pips.map((pip) => (
        <MeterPipDot
          key={pip.slot}
          kind={pip.kind}
          slot={pip.slot}
          size={size}
          breathing={pip.kind === "turn" && motionEnabled}
        />
      ))}
      {more > 0 ? (
        <span
          data-testid="side-tab-meter-more"
          className={cn(
            "text-muted-foreground tabular-nums",
            SIDE_TAB_METER_MORE_CLASS[size],
          )}
        >
          +{more}
        </span>
      ) : null}
      {floor ? (
        <span
          aria-hidden
          data-testid="side-tab-meter-floor"
          className={cn(
            "text-muted-foreground",
            SIDE_TAB_METER_MORE_CLASS[size],
          )}
        >
          +
        </span>
      ) : null}
    </span>
  );
}
