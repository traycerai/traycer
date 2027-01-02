import {
  githubConnectorLabel,
  githubKeyInPlan,
} from "@/components/settings/move/connector-labels";
import { classifyCredential } from "@traycer/protocol/environment/credential-rule";
import {
  MODEL_KEY_ROW_PREFIX,
  MOVE_UNSET_TEXT,
  moveNotInDestinationText,
  type MoveRow,
} from "@traycer/protocol/environment/move-plan";
import type { HostEffectiveSettingsSnapshot } from "@traycer/protocol/host/environment/effective-settings-contracts";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { packIdForHarness } from "@traycer/protocol/host/provider-pack-map";
import { PROVIDER_ID_VALUES } from "@traycer/protocol/host/provider-ids";
import type { OnePlanMovePlan } from "@traycer-clients/shared/environment/one-plan-move";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import { DEFAULT_ENABLED_HARNESS_IDS } from "@/hooks/environment/use-provider-environment-items";

export const PLAN_CHANGED_NOTICE =
  "Settings changed while this review was open — review the updated plan before confirming.";

export type MoveReviewDestination =
  | { readonly kind: "local" }
  | { readonly kind: "personal"; readonly label?: string }
  | { readonly kind: "team"; readonly label: string };

export function destinationLabel(destination: MoveReviewDestination): string {
  switch (destination.kind) {
    case "local":
      return "Local";
    case "personal":
      return destination.label ?? "Personal";
    case "team":
      return destination.label;
  }
}

export function personalMoveIntro(
  kind: MoveReviewDestination["kind"],
): readonly string[] {
  return kind === "personal"
    ? [
        "Computers in Personal share your settings. Your chats still run on the same computers.",
      ]
    : [];
}

export function plannedMoveCount(plan: OnePlanMovePlan): number {
  return plan.rows.filter((row) => row.category === "move").length;
}

export interface MoveReviewGroup {
  readonly id: string;
  readonly title: string;
  readonly lines: readonly string[];
  readonly variables: readonly string[];
  readonly connectors: readonly string[];
  readonly models: readonly string[];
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
      readonly kind: "choices";
      readonly destination: string;
      readonly computer: string;
      readonly rows: readonly MoveReviewReplacedRow[];
    }
  | {
      readonly kind: "replaced";
      readonly heading: string;
      readonly rows: readonly MoveReviewReplacedRow[];
    }
  | {
      readonly kind: "lost_skills" | "gain";
      readonly title: string;
      readonly names: readonly string[];
    }
  | {
      readonly kind: "stay" | "move" | "keep" | "depart" | "received";
      readonly heading: string;
      readonly groups: readonly MoveReviewGroup[];
      readonly note: string | null;
    };

export interface MoveReview {
  readonly title: string;
  readonly subtitle: string | null;
  readonly intro: readonly string[];
  readonly sections: readonly MoveReviewSection[];
  readonly footer: string;
  readonly confirmLabel: string;
}

function isVariable(row: MoveRow): boolean {
  return row.settingKind === "variable" || row.settingKind === "provider_env";
}

// Only authn can distinguish a missing value from a literal "Unset".
export function choosableRows(plan: OnePlanMovePlan): MoveRow[] {
  const personal =
    plan.direction === "local_to_personal" ||
    plan.direction === "team_to_personal";
  const ids = new Set(plan.choosableRowIds);
  return plan.rows.filter(
    (row) =>
      row.category === "replaced" &&
      (row.id.startsWith(MODEL_KEY_ROW_PREFIX) ||
        (personal && isVariable(row))) &&
      ids.has(row.id),
  );
}

function variableName(row: MoveRow): string {
  if (row.settingKind === "variable") return row.label;
  const prefix = `penv:${row.harnessId ?? ""}::`;
  return row.key.startsWith(prefix) ? row.key.slice(prefix.length) : row.label;
}

function clearedOnHost(
  row: MoveRow,
  snapshot: HostEffectiveSettingsSnapshot | null,
): boolean {
  if (row.settingKind === "variable") {
    return (
      snapshot?.telemetry.maskedVariableNames?.includes(row.label) === true &&
      !Object.hasOwn(snapshot.declarative.variables, row.label)
    );
  }
  if (row.settingKind !== "provider_env" || row.harnessId === null)
    return false;
  const values = snapshot?.declarative.providerEnvOverrides;
  const name = variableName(row);
  const canonical = values?.[row.harnessId]?.[name];
  if (canonical !== undefined) return canonical === null;
  return row.harnessId === "claude" && values?.["claude-code"]?.[name] === null;
}

function clearedAtDestination(row: MoveRow): boolean {
  return (
    row.settingKind === "variable" &&
    row.after === null &&
    row.afterDetail === MOVE_UNSET_TEXT
  );
}

function comparison(
  row: MoveRow,
  snapshot: HostEffectiveSettingsSnapshot | null,
): MoveReviewReplacedRow {
  const shown = (value: string | null) => {
    if (value === null) return "";
    return isVariable(row) &&
      classifyCredential({ name: variableName(row), value }).credentialLike
      ? "•••"
      : value;
  };
  // The directory can still have the team's old name when the plan arrives.
  const after = row.after?.startsWith(moveNotInDestinationText(""))
    ? row.after
    : shown(row.after);
  const cleared = clearedAtDestination(row);
  return {
    id: row.id,
    label: row.label,
    before: clearedOnHost(row, snapshot) ? MOVE_UNSET_TEXT : shown(row.before),
    after: cleared ? MOVE_UNSET_TEXT : after,
    beforeDetail: row.beforeDetail,
    afterDetail: cleared ? null : row.afterDetail,
  };
}

interface ReviewContext {
  readonly enabledAfter: ReadonlyMap<string, boolean>;
  readonly changingVariables: readonly MoveRow[];
  readonly snapshot: HostEffectiveSettingsSnapshot | null;
  readonly computer: string;
}

const providerOrder: readonly string[] =
  PROVIDER_ID_VALUES.map(harnessIdOfProvider);

function installedCli(id: string, context: ReviewContext): string {
  return `the ${harnessLabel(id)} installed on ${context.computer}`;
}

function removedCliLine(
  value: string,
  id: string,
  context: ReviewContext,
): string {
  if (value === "PATH") return `No longer uses ${installedCli(id, context)}`;
  if (value === "Managed" || value === "Managed · Latest")
    return "No longer uses the managed version";
  if (value.startsWith("Managed · "))
    return `No longer uses version ${value.slice("Managed · ".length)}`;
  return `No longer uses ${value}`;
}

function cliLine(
  row: MoveRow,
  id: string,
  context: ReviewContext,
): string | null {
  const value = row.after ?? row.before;
  if (row.category === "depart" && value !== null)
    return removedCliLine(value, id, context);
  if (value === "Managed") return null;
  // A PATH-only provider has no managed alternative to call out.
  if (
    value === "PATH" &&
    (row.category === "same" || row.category === "keep") &&
    packIdForHarness(id) === null
  )
    return null;
  const installed =
    context.snapshot?.declarative.cliSelections[id]?.selection === "path";
  if (
    value === "PATH" ||
    (installed && (row.category === "stay" || row.category === "keep"))
  )
    return `Uses ${installedCli(id, context)}`;
  return value === null ? row.label : `Uses ${value}`;
}

function providerStatesAfterMove(
  snapshot: HostEffectiveSettingsSnapshot | null,
  rows: readonly MoveRow[],
): ReadonlyMap<string, boolean> {
  const states = new Map(
    snapshot === null
      ? []
      : Object.entries(snapshot.declarative.providerEnabled),
  );
  for (const row of rows) {
    if (
      row.settingKind === "provider_enabled" &&
      row.harnessId !== null &&
      row.after !== null
    )
      states.set(row.harnessId, row.after === "On");
  }
  return states;
}

// The snapshot names the source of a connection, but not the name of the
// variable. Only claim continuity when the move preserves that source.
function keepsEnvironmentConnection(
  harnessId: string,
  model: string,
  context: ReviewContext,
): boolean {
  if (context.enabledAfter.get(harnessId) === false) return false;
  const local = context.snapshot?.declarative.providerEnvOverrides[harnessId];
  return !context.changingVariables.some((change) => {
    if (change.harnessId !== null && change.harnessId !== harnessId)
      return false;
    const name = variableName(change);
    if (model === "openai" && name !== "OPENAI_API_KEY") return false;
    return change.harnessId !== null || local?.[name] === undefined;
  });
}

function modelLine(
  row: MoveRow,
  label: string,
  context: ReviewContext,
): string {
  const model = label.replace(/ · Hidden$/u, "");
  const name = model === "openai" ? "OpenAI" : model;
  if ((row.after ?? row.before) === "Hidden") return `${name} · Hidden`;
  if (row.category === "depart" || row.category === "gain") return name;
  const source = context.snapshot?.declarative.modelProviders.find(
    (entry) =>
      entry.harnessId === row.harnessId && entry.modelProviderId === model,
  );
  if (!source || source.hidden) return name;
  // Configuration alone is not evidence of a connection.
  return source.sourceKind === "oauth" ||
    source.sourceKind === "api_key" ||
    (source.sourceKind === "env" &&
      keepsEnvironmentConnection(source.harnessId, model, context))
    ? `Connected to ${name}`
    : name;
}

function accountAndStatus(
  id: string,
  rows: readonly MoveRow[],
  context: ReviewContext,
): string[] {
  const accounts = rows.filter((row) => row.settingKind === "provider_account");
  const lines: string[] = [];
  if (accounts.length > 0) {
    const names = accounts.flatMap((row) => {
      const name = row.after ?? row.before ?? row.label;
      // Move has one joined row per provider. The source still has the
      // individual profiles, including multiple folders with the same name.
      if (row.category === "move") {
        const profiles = context.snapshot?.declarative.providerAccounts?.filter(
          (account) => account.harnessId === id,
        );
        if (profiles?.length) return profiles.map((account) => account.label);
      }
      return [name];
    });
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    const labels = [...counts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, count]) => (count === 1 ? name : `${name} (${count})`));
    // The destination supplies a single, already sorted list for gain and same.
    const plural =
      names.length > 1 ||
      accounts.some(
        (row) =>
          (row.category === "gain" || row.category === "same") &&
          row.after?.includes(", "),
      );
    lines.push(`${plural ? "Accounts" : "Account"}: ${labels.join(", ")}`);
  }
  const enabled = rows.find((row) => row.settingKind === "provider_enabled");
  if (enabled)
    lines.push(
      (enabled.after ?? enabled.before) === "Off" ? "Turned off" : "Turned on",
    );
  else if (
    !DEFAULT_ENABLED_HARNESS_IDS.has(id) &&
    rows.some((row) => row.category === "keep") &&
    context.snapshot?.declarative.providerEnabled[id] === true
  )
    lines.push("Turned on");
  return lines;
}

function settingLine(
  row: MoveRow,
  label: string,
  id: string,
  context: ReviewContext,
): string | null {
  if (row.settingKind === "cli") return cliLine(row, id, context);
  const value = row.after ?? row.before;
  if (row.settingKind === "provider_auto_judge" && value === "Traycer's judge")
    return null;
  if (value === null) return label;
  return row.settingKind === "provider_options"
    ? `${label} · ${value}`
    : `Permissions · ${value}`;
}

function providerSettingLabel(title: string, label: string): string {
  const prefix = `${title} · `;
  return label.startsWith(prefix) ? label.slice(prefix.length) : label;
}

function providerGroup(
  id: string,
  rows: readonly MoveRow[],
  context: ReviewContext,
): MoveReviewGroup {
  const title = harnessLabel(id);
  const lines = accountAndStatus(id, rows, context);
  const cleared: string[] = [];
  const variables: string[] = [];
  const connectors: string[] = [];
  const disabled: string[] = [];
  const models: string[] = [];
  for (const row of rows) {
    const label = providerSettingLabel(title, row.label);
    switch (row.settingKind) {
      case "provider_account":
      case "provider_enabled":
        break;
      case "cli":
      case "provider_auto_judge":
      case "provider_options": {
        const line = settingLine(row, label, id, context);
        if (line !== null) lines.push(line);
        break;
      }
      case "provider_env": {
        const name = variableName(row);
        if (staysCleared(row, context)) cleared.push(`${name} stays cleared`);
        else variables.push(name);
        break;
      }
      case "connector":
      case "machine_connector":
        if ((row.after ?? row.before) === "Off")
          disabled.push(connectorName(row, label));
        else connectors.push(connectorName(row, label));
        break;
      case "machine_model_provider":
      case "model_provider":
        models.push(modelLine(row, label, context));
        break;
      default:
        lines.push(label);
    }
  }
  return {
    id,
    title,
    lines: [...lines, ...cleared],
    variables,
    connectors: [...connectors, ...disabled],
    models,
  };
}

function staysCleared(row: MoveRow, context: ReviewContext): boolean {
  return (
    (row.category === "stay" && row.after === MOVE_UNSET_TEXT) ||
    (row.category === "keep" && clearedOnHost(row, context.snapshot))
  );
}

function connectorName(row: MoveRow, label: string): string {
  const state = row.after ?? row.before;
  const display = row.category === "depart" ? label : row.label;
  if (!state?.startsWith("Off")) return display;
  // The planner appends the state to shared move/keep labels and to
  // disabled machine connectors, but gain and same carry only the name.
  const suffix = ` · ${state}`;
  const name = display.endsWith(suffix)
    ? display.slice(0, -suffix.length)
    : display;
  return `${name} (off${state.slice(3)})`;
}

function groupsOf(
  rows: readonly MoveRow[],
  context: ReviewContext,
): MoveReviewGroup[] {
  const providers = new Map<string, MoveRow[]>();
  const shared = new Map<string, MoveRow[]>();
  for (const row of rows) {
    const groups = row.harnessId === null ? shared : providers;
    const key = row.harnessId ?? row.settingKind;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const groups: MoveReviewGroup[] = [];
  for (const id of new Set([...providerOrder, ...providers.keys()])) {
    const entries = providers.get(id);
    if (!entries) continue;
    const group = providerGroup(id, entries, context);
    // An ordinary managed CLI or default permission is implicit in the provider.
    if (
      [group.lines, group.variables, group.connectors, group.models].some(
        (items) => items.length > 0,
      )
    )
      groups.push(group);
  }
  for (const [kind, entries] of shared) {
    const names = entries.map((row) => row.label);
    const base = {
      id: `shared:${kind}`,
      models: [],
      variables: [],
      connectors: [],
      lines: [],
    };
    if (kind === "variable")
      groups.push({
        ...base,
        title: "Variables",
        variables: entries.map((row) =>
          clearedOnHost(row, context.snapshot) ||
          clearedAtDestination(row) ||
          row.beforeDetail === MOVE_UNSET_TEXT
            ? `${row.label} · ${MOVE_UNSET_TEXT}`
            : row.label,
        ),
      });
    else if (kind === "connector")
      groups.push({
        ...base,
        title: "Connectors",
        connectors: entries.map((row) => connectorName(row, row.label)),
      });
    else if (kind === "skill")
      groups.push({ ...base, title: "Skills", lines: names });
    else if (kind === "shell")
      groups.push({
        ...base,
        title: "Shell",
        lines: entries.map((row) => row.after ?? row.before ?? row.label),
      });
    else
      for (const row of entries)
        groups.push({ ...base, id: row.id, title: row.label });
  }
  return groups;
}

function reviewSubtitle(
  destination: MoveReviewDestination,
  direction: OnePlanMovePlan["direction"],
  hostName: string,
  removed: readonly MoveRow[],
): string | null {
  if (destination.kind === "team")
    return `This computer will use ${destination.label}'s settings.`;
  if (direction === "personal_to_local" && removed.length === 0)
    return `${hostName} keeps what it uses now.`;
  return null;
}

export function buildMoveReview(input: {
  readonly plan: OnePlanMovePlan;
  readonly hostName: string;
  readonly sourceLabel: string;
  readonly destination: MoveReviewDestination;
  readonly snapshot?: HostEffectiveSettingsSnapshot | null;
  readonly keptRowIds?: ReadonlySet<string>;
  readonly githubLogins?: ReadonlyMap<string, string>;
}): MoveReview {
  const { plan, hostName, sourceLabel, destination, snapshot = null } = input;
  const dn = destinationLabel(destination);
  const computer = snapshot?.hostOs === "macos" ? "this Mac" : "this computer";
  const sections: MoveReviewSection[] = [];
  const displayRows = plan.rows.map((row) => {
    const key = githubKeyInPlan(row);
    return key === undefined
      ? row
      : {
          ...row,
          label: row.label.replace(key, () =>
            githubConnectorLabel(key, input.githubLogins),
          ),
        };
  });
  const rowsIn = (category: MoveRow["category"]) =>
    displayRows.filter((row) => row.category === category);
  for (const remote of rowsIn("remote_access")) {
    if (remote.before === remote.after && plan.direction !== "team_to_team")
      continue;
    const reach = (value: string | null) =>
      value === "Your devices" ? "Only you" : (value ?? "");
    sections.push({
      kind: "remote_access",
      before: reach(remote.before),
      after: reach(remote.after),
    });
  }
  const choices = choosableRows(plan);
  if (choices.length)
    sections.push({
      kind: "choices",
      destination: dn,
      computer,
      rows: choices.map((row) => comparison(row, snapshot)),
    });
  const choiceIds = new Set(choices.map((row) => row.id));
  const changes = rowsIn("replaced").filter(
    (row) => row.settingKind !== "skill" && !choiceIds.has(row.id),
  );
  if (changes.length)
    sections.push({
      kind: "replaced",
      heading: `Changes to ${dn}'s settings`,
      rows: changes.map((row) => comparison(row, snapshot)),
    });

  const skills = (category: MoveRow["category"]) =>
    rowsIn(category)
      .filter((row) => row.settingKind === "skill")
      .map((row) => row.label);
  const gained = skills("gain");
  const had = new Set([...skills("replaced"), ...skills("depart")]);
  const got = new Set(gained);
  const lost = skills("replaced").filter((name) => !got.has(name));
  if (lost.length)
    sections.push({
      kind: "lost_skills",
      title: `Skills not in ${dn}`,
      names: lost,
    });

  const enabledAfter = providerStatesAfterMove(snapshot, plan.rows);
  const changingVariables = plan.rows.filter(
    (row) =>
      isVariable(row) &&
      (row.category === "gain" ||
        row.category === "depart" ||
        (row.category === "replaced" && !input.keptRowIds?.has(row.id))),
  );
  const list = (
    kind: "stay" | "move" | "keep" | "depart" | "received",
    heading: string,
    rows: MoveRow[],
  ) => {
    const groups = groupsOf(rows, {
      snapshot,
      computer,
      changingVariables,
      enabledAfter,
    });
    const note =
      kind === "depart" && plan.summary.offlineWipePending
        ? `Removed when ${hostName} is next online`
        : null;
    if (groups.length || note !== null)
      sections.push({ kind, heading, groups, note });
  };
  const removed = rowsIn("depart");
  list(
    "depart",
    `Removed from ${computer}`,
    removed.filter((row) => row.settingKind !== "skill" || !got.has(row.label)),
  );
  const from = `From ${destination.kind === "local" ? "Personal" : dn}`;
  if (gained.length)
    sections.push({
      kind: "gain",
      title: from,
      names: gained.map((name) =>
        had.has(name) ? `${name} · instead of ${sourceLabel}'s` : name,
      ),
    });
  list(
    "received",
    from,
    rowsIn("gain").filter((row) => row.settingKind !== "skill"),
  );
  list("move", "Shared with your computers in Personal", rowsIn("move"));
  list(
    "stay",
    `Stays the same on ${computer}`,
    displayRows.filter(
      (row) => row.category === "stay" || row.category === "same",
    ),
  );
  list("keep", `Kept on ${computer}`, rowsIn("keep"));

  const intro = personalMoveIntro(destination.kind);
  return {
    title: `Move ${hostName} to ${dn}`,
    subtitle: reviewSubtitle(destination, plan.direction, hostName, removed),
    intro:
      destination.kind === "personal" && plan.rows.length === 0
        ? [...intro, "There are no settings to move."]
        : intro,
    sections,
    footer: plan.summary.footerNote.replace(
      `You can move ${hostName} `,
      "You can move it ",
    ),
    confirmLabel: `Move to ${dn}`,
  };
}
