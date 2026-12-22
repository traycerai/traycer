import type {
  MoveRow,
  MoveRowSettingKind,
} from "@traycer/protocol/environment/move-plan";
import type { OnePlanMovePlan } from "@traycer-clients/shared/environment/one-plan-move";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";

/**
 * The review as the move dialog draws it, built only from the rows authn
 * returned, in the prototype's section order. Provider prefixes distinguish
 * otherwise identical machine entries without changing the plan.
 */

/** One line of a list card: a count with the names it stands for, or one setting. */
export interface MoveReviewGroup {
  readonly id: string;
  readonly title: string;
  readonly names: readonly string[];
  /** A detected version, under a CLI path. */
  readonly detail: string | null;
}

export interface MoveReviewReplacedRow {
  readonly id: string;
  readonly label: string;
  readonly before: string;
  readonly beforeDetail: string | null;
  readonly after: string;
  readonly afterDetail: string | null;
}

export type MoveReviewSection =
  | {
      readonly kind: "remote_access";
      readonly before: string;
      readonly after: string;
    }
  | {
      readonly kind: "replaced";
      readonly heading: string;
      readonly description: string;
      readonly rows: readonly MoveReviewReplacedRow[];
    }
  | {
      readonly kind: "gain" | "same";
      readonly title: string;
      readonly names: readonly string[];
    }
  | {
      readonly kind: "stay";
      readonly heading: string;
      readonly description: string;
      readonly groups: readonly MoveReviewGroup[];
    }
  | {
      readonly kind: "move" | "keep" | "depart";
      readonly heading: string;
      readonly groups: readonly MoveReviewGroup[];
      /** Under "Cleared on departure" while the host is offline. */
      readonly note: string | null;
    };

export interface MoveReview {
  readonly title: string;
  readonly subtitle: string | null;
  readonly sections: readonly MoveReviewSection[];
  readonly footer: string;
  readonly confirmLabel: string;
}

export const MOVES_HEADING = "Moves · shared with every host in Personal";
export const REPLACED_SETTING_COLUMN = "Setting";
export const REPLACED_CURRENT_COLUMN = "Current";
export const AFTER_THE_MOVE = "After move";
export const CLEARED_ON_DEPARTURE = "Cleared on departure";
export const PLAN_CHANGED_NOTICE =
  "Settings changed while this review was open — review the updated plan before confirming.";

export function keptAsOwnHeading(hostName: string): string {
  return `Kept as ${hostName}'s own`;
}

/** The owner's words, shown only while the host is offline. */
export function clearedWhenOnline(hostName: string): string {
  return `Cleared when ${hostName} is next online`;
}

function countWord(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** A counted line: its names, in the order authn wrote the rows. */
type CountedKind = {
  readonly kinds: readonly MoveRowSettingKind[];
  readonly one: string;
  readonly many: string;
};
/** Settings shown one line each, under their own label. */
type EachKind = { readonly kinds: readonly MoveRowSettingKind[] };
type ListEntry = CountedKind | EachKind;

const ACCOUNTS: CountedKind = {
  kinds: ["provider_account"],
  one: "provider account",
  many: "provider accounts",
};
const VARIABLES: CountedKind = {
  kinds: ["variable"],
  one: "variable",
  many: "variables",
};
const SHELL: EachKind = { kinds: ["shell"] };
const PROVIDER_ON: EachKind = { kinds: ["provider_enabled"] };
const CLI: EachKind = { kinds: ["cli"] };
const PERMISSIONS: EachKind = { kinds: ["provider_auto_judge"] };
const OPTIONS: EachKind = { kinds: ["provider_options"] };
const PROVIDER_VARIABLES: CountedKind = {
  kinds: ["provider_env"],
  one: "provider variable",
  many: "provider variables",
};
const MODEL_PROVIDERS: CountedKind = {
  kinds: ["model_provider", "machine_model_provider"],
  one: "model provider",
  many: "model providers",
};
const CONNECTORS: CountedKind = {
  kinds: ["connector", "machine_connector"],
  one: "connector",
  many: "connectors",
};
const SKILLS: CountedKind = {
  kinds: ["skill", "machine_skill"],
  one: "skill",
  many: "skills",
};

/** The prototype's order for what moves into Personal. */
const MOVES_ORDER: readonly ListEntry[] = [
  ACCOUNTS,
  PROVIDER_ON,
  CLI,
  PERMISSIONS,
  OPTIONS,
  VARIABLES,
  SHELL,
  CONNECTORS,
  SKILLS,
  PROVIDER_VARIABLES,
  MODEL_PROVIDERS,
];

/** The prototype's order for what a host keeps as its own, and what leaves it. */
const OWN_ORDER: readonly ListEntry[] = [
  ACCOUNTS,
  VARIABLES,
  SHELL,
  CONNECTORS,
  SKILLS,
  CLI,
  PERMISSIONS,
  OPTIONS,
  MODEL_PROVIDERS,
  PROVIDER_VARIABLES,
];

/** Kinds the prototype leaves out of "Already the same": they are per-provider details. */
const NOT_LISTED_AS_SAME: ReadonlySet<MoveRowSettingKind> = new Set([
  "cli",
  "provider_env",
  "provider_auto_judge",
  "provider_options",
  "model_provider",
  "provider_enabled",
]);

/** Provider copies share a name even when only one is switched off. */
function reviewNames(rows: readonly MoveRow[]): string[] {
  const providers = new Map<string, Set<string>>();
  const copies = rows.map((row) => {
    if (
      (row.category !== "stay" && row.category !== "keep") ||
      (row.settingKind !== "machine_skill" &&
        row.settingKind !== "machine_connector") ||
      row.harnessId === null
    )
      return null;
    const name =
      row.before === "Off" ? row.label.replace(/ · Off$/u, "") : row.label;
    const ids = providers.get(name) ?? new Set<string>();
    ids.add(row.harnessId);
    providers.set(name, ids);
    return ids;
  });
  return rows.map((row, index) =>
    row.harnessId !== null && (copies[index]?.size ?? 0) > 1
      ? `${harnessLabel(row.harnessId)} · ${row.label}`
      : row.label,
  );
}

function groupsOf(
  rows: readonly MoveRow[],
  order: readonly ListEntry[],
): readonly MoveReviewGroup[] {
  const groups: MoveReviewGroup[] = [];
  for (const entry of order) {
    const matched = rows.filter((row) => entry.kinds.includes(row.settingKind));
    if (matched.length === 0) continue;
    if ("one" in entry) {
      groups.push({
        id: entry.kinds[0] ?? entry.one,
        title: countWord(matched.length, entry.one, entry.many),
        names: reviewNames(matched),
        detail: null,
      });
      continue;
    }
    for (const row of matched)
      groups.push({
        id: row.id,
        title: row.label,
        names: [],
        detail: row.afterDetail ?? row.beforeDetail,
      });
  }
  return groups;
}

/** How many moves the review promised, as its subtitle counts them. */
export function plannedMoveCount(plan: OnePlanMovePlan): number {
  return rowsIn(plan, "move").length;
}

function rowsIn(
  plan: OnePlanMovePlan,
  category: MoveRow["category"],
): readonly MoveRow[] {
  return plan.rows.filter((row) => row.category === category);
}

/** Where the review sends the host, as its title and Confirm name it. */
export type MoveReviewDestination =
  | { readonly kind: "local" }
  | { readonly kind: "personal" }
  | { readonly kind: "team"; readonly label: string };

export function destinationLabel(destination: MoveReviewDestination): string {
  switch (destination.kind) {
    case "local":
      return "Local";
    case "personal":
      return "Personal";
    case "team":
      return destination.label;
  }
}

interface MoveReviewBase {
  readonly title: string;
  readonly footer: string;
  readonly confirmLabel: string;
}

function buildLocalMoveReview(
  plan: OnePlanMovePlan,
  hostName: string,
  base: MoveReviewBase,
  sections: MoveReviewSection[],
): MoveReview {
  if (plan.direction === "team_to_local") {
    sections.push({
      kind: "depart",
      heading: CLEARED_ON_DEPARTURE,
      groups: groupsOf(rowsIn(plan, "depart"), OWN_ORDER),
      note: plan.summary.offlineWipePending
        ? clearedWhenOnline(hostName)
        : null,
    });
    return { ...base, subtitle: null, sections };
  }
  sections.push({
    kind: "keep",
    heading: keptAsOwnHeading(hostName),
    groups: groupsOf(rowsIn(plan, "keep"), OWN_ORDER),
    note: null,
  });
  return {
    ...base,
    subtitle: `${hostName} keeps what it uses now`,
    sections,
  };
}

function cloudReviewSubtitle(input: {
  readonly destinationKind: "personal" | "team";
  readonly moveCount: number;
  readonly stayCount: number;
  readonly replacedCount: number;
  readonly sameCount: number;
}): string | null {
  const { destinationKind, moveCount, stayCount, replacedCount, sameCount } =
    input;
  const movePart =
    moveCount > 0
      ? `${countWord(moveCount, "setting", "settings")} ${moveCount === 1 ? "moves" : "move"}`
      : "";
  const stayPart =
    stayCount > 0
      ? `${countWord(stayCount, "item", "items")} ${stayCount === 1 ? "stays" : "stay"} host-only`
      : "";
  const replacedPart =
    replacedCount > 0
      ? `${countWord(replacedCount, "setting", "settings")} replaced`
      : "";
  const samePart =
    sameCount > 0
      ? `${countWord(sameCount, "setting", "settings")} already the same`
      : "";
  const parts =
    destinationKind === "personal"
      ? [movePart, stayPart, replacedPart]
      : [replacedPart, stayPart, samePart];
  const subtitle = parts.filter((part) => part.length > 0).join(" · ");
  return subtitle.length > 0 ? subtitle : null;
}

function remoteAccessChanged(plan: OnePlanMovePlan, remote: MoveRow): boolean {
  return (
    (remote.before ?? "") !== (remote.after ?? "") ||
    plan.direction === "team_to_team"
  );
}

export function buildMoveReview(input: {
  readonly plan: OnePlanMovePlan;
  readonly hostName: string;
  readonly destination: MoveReviewDestination;
}): MoveReview {
  const { plan, hostName, destination } = input;
  const dn = destinationLabel(destination);
  const sections: MoveReviewSection[] = [];
  const remote = rowsIn(plan, "remote_access").at(0);
  if (remote !== undefined && remoteAccessChanged(plan, remote)) {
    sections.push({
      kind: "remote_access",
      before: remote.before ?? "",
      after: remote.after ?? "",
    });
  }
  const base: MoveReviewBase = {
    title: `Move ${hostName} to ${dn}`,
    footer: plan.summary.footerNote,
    confirmLabel: `Move to ${dn}`,
  };

  if (destination.kind === "local") {
    return buildLocalMoveReview(plan, hostName, base, sections);
  }

  const replaced = rowsIn(plan, "replaced");
  const gains = rowsIn(plan, "gain");
  const stays = rowsIn(plan, "stay");
  const moves = rowsIn(plan, "move");
  const same = rowsIn(plan, "same").filter(
    (row) => !NOT_LISTED_AS_SAME.has(row.settingKind),
  );
  if (replaced.length > 0)
    sections.push({
      kind: "replaced",
      heading: `Replaced by ${dn}`,
      description: `${dn}'s values will replace these on this host.`,
      rows: replaced.map((row) => ({
        id: row.id,
        label: row.label,
        before: row.before ?? "",
        beforeDetail: row.beforeDetail,
        after: row.after ?? "",
        afterDetail: row.afterDetail,
      })),
    });
  if (gains.length > 0)
    sections.push({
      kind: "gain",
      title: `From ${dn} · ${String(gains.length)}`,
      names: gains.map((row) => row.label),
    });
  if (stays.length > 0)
    sections.push({
      kind: "stay",
      heading: `Stays on this host only · ${countWord(stays.length, "item", "items")}`,
      description: `These stay local to this host and aren't shared with ${dn}.`,
      groups: groupsOf(stays, OWN_ORDER),
    });
  if (moves.length > 0)
    sections.push({
      kind: "move",
      heading: MOVES_HEADING,
      groups: groupsOf(moves, MOVES_ORDER),
      note: null,
    });
  if (same.length > 0)
    sections.push({
      kind: "same",
      title: `Already the same · ${String(same.length)}`,
      names: same.map((row) => row.label),
    });
  return {
    ...base,
    subtitle: cloudReviewSubtitle({
      destinationKind: destination.kind,
      moveCount: moves.length,
      stayCount: stays.length,
      replacedCount: replaced.length,
      sameCount: same.length,
    }),
    sections,
  };
}
