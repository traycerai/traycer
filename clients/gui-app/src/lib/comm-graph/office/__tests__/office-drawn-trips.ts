/**
 * What a trip through an office takes away, and who came to a place that is not
 * theirs on the way.
 */
import {
  capacityOf,
  openOffice,
  paintedAt,
  peopledHosts,
  type DrawnOffice,
  type OfficeDrawing,
  type Tally,
} from "@/lib/comm-graph/office/__tests__/office-drawn";
import {
  officeDrawnRule,
  type OfficeDrawnKind,
} from "@/lib/comm-graph/office/__tests__/office-drawn-kinds";
import { DesksKept } from "@/lib/comm-graph/office/__tests__/office-drawn-places";
import type {
  OfficeSceneInput,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";

function sum(tally: Tally | undefined): number {
  return [...(tally?.values() ?? [])].reduce((all, count) => all + count, 0);
}

/** An office that was travelled to, and what went missing on the way. */
export interface OfficeTrip {
  readonly office: DrawnOffice;
  /** Every area that has stood in the office, by computer and name. */
  readonly areasStood: ReadonlySet<string>;
  /** What became less though it may not. */
  readonly lost: ReadonlyMap<OfficeDrawnKind, ReadonlyArray<string>>;
  /** Whoever came to another desk than rule 3 gives them. */
  readonly strayed: ReadonlyArray<string>;
  /** Whoever came to another desk for becoming a head, or for being one no more. */
  readonly byRole: ReadonlyArray<string>;
  /** Whether there was a first settle, and whether the height came down on it. */
  readonly firstSettle: "none" | "as high" | "lower";
}

/** An office at one step, and what was painted then: a scene is not kept. */
interface Standing {
  readonly office: DrawnOffice;
  readonly painted: OfficeDrawing;
}

function standingAt(office: DrawnOffice): Standing {
  return { office, painted: paintedAt(office, 2) };
}

interface Step {
  readonly before: Standing;
  readonly after: Standing;
  readonly isFirstSettle: boolean;
}

type Loss = readonly [OfficeDrawnKind, string];

/** Rule 5 on one step: the size and the capacity, computer by computer. */
function shellLosses(step: Step): ReadonlyArray<Loss> {
  const { after, before, isFirstSettle } = step;
  const { layout: now, viewId } = after.office;
  const { input, layout: had } = before.office;
  const losses: Loss[] = [];
  if (now.cols < had.cols || (now.rows < had.rows && !isFirstSettle)) {
    const sizes = `${had.cols}x${had.rows} to ${now.cols}x${now.rows}`;
    losses.push(["size", sizes]);
  }
  // Mission control is one hall, whatever computers its people are on.
  if (viewId !== "mission-control") {
    const hosts = new Set(now.floors.map((floor) => floor.hostId));
    for (const hostId of peopledHosts(input)) {
      if (!hosts.has(hostId)) losses.push(["computers", `${hostId} is gone`]);
    }
  }
  const there = capacityOf(now);
  for (const [measure, tally] of capacityOf(had)) {
    if (officeDrawnRule(viewId, measure) !== "monotone") continue;
    // The quiet stack is none of the capacities rule 5 names.
    if (isFirstSettle && measure === "cubbies there are") continue;
    for (const [host, count] of tally) {
      const left = there.get(measure)?.get(host) ?? 0;
      if (left < count) {
        losses.push([measure, `${count} to ${left} on ${host}`]);
      }
    }
  }
  return losses;
}

/** What is painted of the building itself, less than a step before. */
function paintLosses(step: Step): ReadonlyArray<Loss> {
  const { after, before, isFirstSettle } = step;
  if (isFirstSettle) return [];
  return [...before.painted].flatMap(([kind, tally]): ReadonlyArray<Loss> => {
    if (officeDrawnRule(after.office.viewId, kind) !== "monotone") return [];
    const had = sum(tally);
    const left = sum(after.painted.get(kind));
    return left < had ? [[kind, `${had} to ${left}`]] : [];
  });
}

/**
 * Takes one office through `inputs`, and holds it to rule 5 on each step. Each
 * stop is to be looked at before the next is asked for.
 */
export function* stopsAlong(
  viewId: OfficeViewId,
  inputs: ReadonlyArray<OfficeSceneInput>,
): Generator<OfficeTrip> {
  const sync = openOffice(viewId);
  const lost = new Map<OfficeDrawnKind, string[]>();
  const areasStood = new Set<string>();
  const strayed: string[] = [];
  const byRole: string[] = [];
  const kept = new DesksKept();
  let after = standingAt(sync(inputs[0]));
  let isSettled = inputs[0].feedSettled;
  let firstSettle: OfficeTrip["firstSettle"] = "none";
  kept.look(after.office);
  const tripSoFar = (): OfficeTrip => ({
    office: after.office,
    lost,
    areasStood,
    strayed,
    byRole,
    firstSettle,
  });
  yield tripSoFar();
  for (const [index, input] of inputs.slice(1).entries()) {
    const before = after;
    for (const { areaSigns, hostId } of before.office.layout.floors) {
      for (const { name } of areaSigns) areasStood.add(`${hostId} ${name}`);
    }
    after = standingAt(sync(input));
    const isFirstSettle = input.feedSettled && !isSettled;
    isSettled ||= input.feedSettled;
    if (isFirstSettle) {
      const isLower = after.office.layout.rows < before.office.layout.rows;
      firstSettle = isLower ? "lower" : "as high";
      kept.forget();
    }
    const step: Step = { before, after, isFirstSettle };
    const when = `step ${index + 1}${isFirstSettle ? " (first settle)" : ""}`;
    for (const [kind, text] of [...shellLosses(step), ...paintLosses(step)]) {
      lost.set(kind, [...(lost.get(kind) ?? []), `${when}: ${text}`]);
    }
    const moves = kept.look(after.office);
    strayed.push(...moves.strayed.map((text) => `${when}: ${text}`));
    byRole.push(...moves.byRole);
    yield tripSoFar();
  }
}

/** The office at the end of a trip. */
export function travel(
  viewId: OfficeViewId,
  inputs: ReadonlyArray<OfficeSceneInput>,
): OfficeTrip {
  let end: OfficeTrip | null = null;
  for (const trip of stopsAlong(viewId, inputs)) end = trip;
  if (end === null) throw new Error("expected a trip with a stop");
  return end;
}
