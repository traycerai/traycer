import type {
  MoveRow,
  MoveRowSettingKind,
} from "@traycer/protocol/environment/move-plan";
import type { OnePlanMovePlan } from "@traycer-clients/shared/environment/one-plan-move";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";

/**
 * The review as the move dialog draws it, built only from the rows authn
 * returned, in the prototype's section order. A connector that several
 * providers hold a copy of is one entry, so the counts here can be lower than
 * the plan's rows.
 */

export interface MoveReviewName {
  readonly name: string;
  /** Where a host's own connector is switched off, or that it is the host's own. */
  readonly detail: string | null;
}

/** One line of a list card: a count with the names it stands for, or one setting. */
export interface MoveReviewGroup {
  readonly id: string;
  readonly title: string;
  readonly names: readonly MoveReviewName[];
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
      readonly kind: "lost_skills" | "gain" | "same";
      readonly title: string;
      readonly names: readonly MoveReviewName[];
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
  /** Lines above the sections, which can be empty. */
  readonly intro: readonly string[];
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
  kinds: ["skill"],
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

function plainNames(rows: readonly MoveRow[]): readonly MoveReviewName[] {
  return rows.map((row) => ({ name: row.label, detail: null }));
}

/** The provider holding this row's copy of a host's own connector. */
function copyHolder(row: MoveRow): string | null {
  const copied =
    (row.category === "stay" || row.category === "keep") &&
    row.settingKind === "machine_connector";
  return copied ? row.harnessId : null;
}

/** Whether each provider holding a copy has one switched on, by its label. */
type ProviderCopies = Map<string, boolean>;

function offLine(copies: ProviderCopies): string | null {
  const off = [...copies].filter(([, on]) => !on).map(([label]) => label);
  if (off.length === 0) return null;
  return off.length === copies.size ? "Off" : `Off in ${off.join(", ")}`;
}

/** One entry per name for provider copies, and one per row for the rest. */
function reviewNames(rows: readonly MoveRow[]): readonly MoveReviewName[] {
  const entries: { name: string; copies: ProviderCopies | null }[] = [];
  const copiesByName = new Map<string, ProviderCopies>();
  const plain = new Set<string>();
  for (const row of rows) {
    const harnessId = copyHolder(row);
    if (harnessId === null) {
      entries.push({ name: row.label, copies: null });
      plain.add(row.label);
      continue;
    }
    const off = row.before === "Off";
    const name = off ? row.label.replace(/ · Off$/u, "") : row.label;
    let copies = copiesByName.get(name);
    if (copies === undefined) {
      copies = new Map();
      copiesByName.set(name, copies);
      entries.push({ name, copies });
    }
    const label = harnessLabel(harnessId);
    copies.set(label, copies.get(label) === true || !off);
  }
  return entries.map(({ name, copies }) => {
    if (copies === null) return { name, detail: null };
    // A shared one can carry the same name; this is the host's own.
    const own = plain.has(name) ? "Installed on this host" : null;
    const parts = [own, offLine(copies)].filter((part) => part !== null);
    return { name, detail: parts.length === 0 ? null : parts.join(" · ") };
  });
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
      const names = reviewNames(matched);
      groups.push({
        id: entry.kinds[0] ?? entry.one,
        title: countWord(names.length, entry.one, entry.many),
        names,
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

/** What the groups show: each named entry, and each setting on its own line. */
function shownCount(groups: readonly MoveReviewGroup[]): number {
  return groups.reduce(
    (total, group) => total + Math.max(group.names.length, 1),
    0,
  );
}

/** The moves the review lists; a store of another version may name others. */
function listedMoves(plan: OnePlanMovePlan): readonly MoveRow[] {
  return rowsIn(plan, "move").filter((row) =>
    MOVES_ORDER.some((entry) => entry.kinds.includes(row.settingKind)),
  );
}

/** How many moves the review promised, as its subtitle counts them. */
export function plannedMoveCount(plan: OnePlanMovePlan): number {
  return listedMoves(plan).length;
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

/** What a move to Personal does and leaves alone; no other destination has it. */
export function personalMoveIntro(
  destinationKind: MoveReviewDestination["kind"],
): readonly string[] {
  return destinationKind === "personal"
    ? [
        "Computers in Personal share your settings. Your chats still run on the same computers.",
      ]
    : [];
}

interface MoveReviewBase {
  readonly title: string;
  readonly intro: readonly string[];
  readonly footer: string;
  readonly confirmLabel: string;
}

function isSkill(row: MoveRow): boolean {
  return row.settingKind === "skill";
}

/**
 * What the computer loses. Both sides can have a skill of their own by one
 * name: that name stands once, under what the computer gets ({@link gainNames}).
 */
function lossesIn(
  plan: OnePlanMovePlan,
  category: "replaced" | "depart",
): readonly MoveRow[] {
  const got = new Set(
    rowsIn(plan, "gain")
      .filter(isSkill)
      .map((row) => row.label),
  );
  return rowsIn(plan, category).filter(
    (row) => !isSkill(row) || !got.has(row.label),
  );
}

function gainNames(
  plan: OnePlanMovePlan,
  sourceLabel: string,
): readonly MoveReviewName[] {
  const had = new Set(
    [...rowsIn(plan, "replaced"), ...rowsIn(plan, "depart")]
      .filter(isSkill)
      .map((row) => row.label),
  );
  return rowsIn(plan, "gain").map((row) => ({
    name:
      isSkill(row) && had.has(row.label)
        ? `${row.label} · instead of ${sourceLabel}'s`
        : row.label,
    detail: null,
  }));
}

function namesSection(
  kind: "lost_skills" | "gain" | "same",
  title: string,
  names: readonly MoveReviewName[],
): MoveReviewSection {
  return { kind, title: `${title} · ${String(names.length)}`, names };
}

function buildLocalMoveReview(input: {
  readonly plan: OnePlanMovePlan;
  readonly hostName: string;
  readonly gains: readonly MoveReviewName[];
  readonly base: MoveReviewBase;
  readonly sections: MoveReviewSection[];
}): MoveReview {
  const { plan, hostName, gains, base, sections } = input;
  if (plan.direction === "team_to_local") {
    sections.push({
      kind: "depart",
      heading: CLEARED_ON_DEPARTURE,
      groups: groupsOf(lossesIn(plan, "depart"), OWN_ORDER),
      note: plan.summary.offlineWipePending
        ? clearedWhenOnline(hostName)
        : null,
    });
    if (gains.length > 0)
      sections.push(namesSection("gain", "From Personal", gains));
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
  /** Whose settings and skills the computer uses now: a team's name, or "Personal", also while it is Local. */
  readonly sourceLabel: string;
  readonly destination: MoveReviewDestination;
}): MoveReview {
  const { plan, hostName, sourceLabel, destination } = input;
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
    intro: personalMoveIntro(destination.kind),
    footer: plan.summary.footerNote,
    confirmLabel: `Move to ${dn}`,
  };

  const gains = gainNames(plan, sourceLabel);
  if (destination.kind === "local") {
    return buildLocalMoveReview({ plan, hostName, gains, base, sections });
  }

  const losses = lossesIn(plan, "replaced");
  const lostSkills = losses.filter(isSkill);
  const replaced = losses.filter((row) => !isSkill(row));
  const stays = groupsOf(rowsIn(plan, "stay"), OWN_ORDER);
  const stayCount = shownCount(stays);
  const moves = listedMoves(plan);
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
  if (lostSkills.length > 0)
    sections.push(
      namesSection(
        "lost_skills",
        `Skills not in ${dn}`,
        plainNames(lostSkills),
      ),
    );
  if (gains.length > 0)
    sections.push(namesSection("gain", `From ${dn}`, gains));
  if (stays.length > 0)
    sections.push({
      kind: "stay",
      heading: `Stays on this host only · ${countWord(stayCount, "item", "items")}`,
      description: `These stay local to this host and aren't shared with ${dn}.`,
      groups: stays,
    });
  if (moves.length > 0)
    sections.push({
      kind: "move",
      heading: MOVES_HEADING,
      groups: groupsOf(moves, MOVES_ORDER),
      note: null,
    });
  if (same.length > 0)
    sections.push(namesSection("same", "Already the same", plainNames(same)));
  return {
    ...base,
    intro:
      destination.kind === "personal" &&
      sections.length === 0 &&
      rowsIn(plan, "move").length === 0
        ? [...base.intro, "There are no settings to move."]
        : base.intro,
    subtitle: cloudReviewSubtitle({
      destinationKind: destination.kind,
      moveCount: moves.length,
      stayCount,
      replacedCount: replaced.length,
      sameCount: same.length,
    }),
    sections,
  };
}
