import { HOST_FROZEN_WORD } from "@traycer/protocol/host/host-status";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostChoiceOwner,
  hostChoiceWakeTermsKey,
} from "./host-choice-consequence";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostOptionStatusWord,
  isSleepingSandboxPick,
  type HostRowSurfaceState,
} from "./host-option-model";
import { formatPlatform, type HostScopeOption } from "./host-scope-model";
import { hostNameFromLabel } from "@/lib/host/host-name";

export interface HostChoice {
  readonly hostId: string;
  readonly name: string;
  readonly kind: "computer" | "sandbox" | "agent-sandbox";
  readonly ownerKey: string;
  readonly ownerLabel: string;
  readonly ready: boolean;
  readonly offline: boolean;
  readonly local: boolean;
  readonly inTask: boolean;
  readonly disabled: boolean;
  readonly immediate: boolean;
  readonly detail: string | null;
  readonly consequence: string | null;
  readonly wakeTermsKey?: string | null;
  /** A confirmed, wakeable sandbox can fill an otherwise empty shortlist. */
  readonly sleeping?: boolean;
  /** Human cues for names that collide within the permitted inventory. */
  readonly qualifiers?: {
    readonly platform: string | null;
    readonly lastSeenAt: string | null;
    readonly registeredAt: string | null;
  };
}

type ChoiceFlags = Pick<
  HostChoice,
  "inTask" | "disabled" | "immediate" | "consequence"
> & { readonly surfaceState?: HostRowSurfaceState };

function choiceOwner(host: HostScopeOption): {
  readonly ownerKey: string;
  readonly ownerLabel: string;
  readonly caption: string | null;
} {
  const owner = hostChoiceOwner(host);
  if (owner.kind === "team" && owner.id !== null) {
    return {
      ownerKey: `team:${owner.id}`,
      ownerLabel: owner.name ?? "Team",
      caption: owner.name ?? "Team",
    };
  }
  if (owner.kind === "user") {
    return {
      ownerKey: owner.id === null ? "personal" : `user:${owner.id}`,
      ownerLabel: "Personal",
      caption: host.sandbox === null ? null : "Personal",
    };
  }
  // A legacy team name can identify the row to a person, but cannot key its filter.
  return {
    ownerKey: "unknown",
    ownerLabel: "Owner unknown",
    caption:
      owner.name ??
      (host.isLocalMachine && host.sandbox === null ? null : "Owner unknown"),
  };
}

function joinDetail(parts: readonly (string | null)[]): string {
  return parts.filter((part) => part !== null).join(" · ");
}

function choiceKind(host: HostScopeOption): HostChoice["kind"] {
  if (host.sandbox === null) return "computer";
  return host.sandbox.summary?.burst ? "agent-sandbox" : "sandbox";
}

/** Readiness only ranks the caller's permitted rows. */
function choiceAvailability(
  host: HostScopeOption,
): Pick<HostChoice, "offline" | "ready" | "sleeping"> {
  const { sandbox } = host;
  const reachable =
    host.connectable &&
    !host.settingUp &&
    (host.health.state === "online" ||
      host.health.state === "reported-reachable");
  if (sandbox === null) {
    return {
      offline: host.health.state === "offline",
      ready: reachable,
      sleeping: false,
    };
  }
  return {
    offline: false,
    ready:
      reachable &&
      sandbox.summary !== null &&
      sandbox.state === "awake" &&
      !sandbox.frozen,
    sleeping: sandbox.summary !== null && isSleepingSandboxPick(host),
  };
}

function identityCues(
  host: HostScopeOption,
): NonNullable<HostChoice["qualifiers"]> {
  const status =
    host.item?.status ??
    (host.entry !== null && isRemoteHostDirectoryEntry(host.entry)
      ? host.entry.remoteStatus
      : null);
  return {
    platform: formatPlatform(host.platform),
    lastSeenAt: status?.lastSeenAt ?? null,
    registeredAt: host.item?.createdAt ?? null,
  };
}

/** Adapt a row the caller already admitted, retaining its action contract. */
export function hostChoice(
  host: HostScopeOption,
  flags: ChoiceFlags,
): HostChoice {
  const { surfaceState = AVAILABLE_HOST_ROW_SURFACE_STATE, ...action } = flags;
  const owner = choiceOwner(host);
  const kind = choiceKind(host);
  const availability = choiceAvailability(host);
  const qualifiers = identityCues(host);
  const local = host.isLocalMachine;
  const descriptions = {
    computer: local ? "This computer" : "Remote computer",
    sandbox: "Sandbox",
    "agent-sandbox": "Agent sandbox",
  };
  const inert = surfaceState.kind === "inert";
  const showOffline = availability.offline && !inert;
  return {
    ...action,
    ownerKey: owner.ownerKey,
    ownerLabel: owner.ownerLabel,
    ...availability,
    hostId: host.hostId,
    name: hostNameFromLabel(host.name.trim(), host.hostId),
    kind,
    local,
    detail: joinDetail([
      owner.caption,
      descriptions[kind],
      showOffline ? qualifiers.platform : null,
      hostOptionStatusWord(host, surfaceState),
      showOffline ? dateCue("Last seen", qualifiers.lastSeenAt) : null,
      host.sandbox?.frozen && !inert ? HOST_FROZEN_WORD : null,
    ]),
    qualifiers,
    wakeTermsKey: hostChoiceWakeTermsKey(host),
  };
}

export type HostTypeFilter =
  | "all"
  | "computers"
  | "sandboxes"
  | "agent-sandboxes"
  | "offline";

interface ProjectionInput {
  readonly choices: readonly HostChoice[];
  readonly selectedId: string | null;
  readonly recentIds: readonly string[];
  readonly search: string;
  readonly browse: boolean;
  readonly filter: HostTypeFilter;
  readonly ownerKey: string | null;
}

export const HOST_CHOICE_SHORTLIST_LIMIT = 4;

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/\s+/gu, " ");
}

function alphabetical(a: HostChoice, b: HostChoice): number {
  return a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId);
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

function dateCue(
  label: string,
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? `${label} ${dateTime.format(timestamp)}`
    : null;
}

const duplicateCues: readonly ((row: HostChoice) => string | null)[] = [
  (row) => row.qualifiers?.platform ?? null,
  (row) => dateCue("Last seen", row.qualifiers?.lastSeenAt),
  (row) => dateCue("Registered", row.qualifiers?.registeredAt),
];

function distinguish(
  collision: HostChoice[],
  details: Map<HostChoice, string>,
  cueIndex: number,
): void {
  if (collision.length < 2) return;
  if (cueIndex === duplicateCues.length) {
    // Older directory-only rows can have identical names and no dated facts.
    collision.sort((a, b) => a.hostId.localeCompare(b.hostId));
    for (const [index, row] of collision.entries()) {
      details.set(
        row,
        joinDetail([
          details.get(row) ?? null,
          `${index + 1} of ${collision.length}`,
        ]),
      );
    }
    return;
  }
  const groups = Map.groupBy(collision, duplicateCues[cueIndex]);
  for (const [label, rows] of groups) {
    if (groups.size > 1 && label !== null) {
      for (const row of rows)
        details.set(row, joinDetail([details.get(row) ?? null, label]));
    }
    distinguish(rows, details, cueIndex + 1);
  }
}

/** Qualify against the whole permitted set so typing never changes a row's identity. */
function qualifiedChoices(choices: readonly HostChoice[]): HostChoice[] {
  const details = new Map<HostChoice, string>();
  for (const group of Map.groupBy(choices, (row) =>
    normalize(row.name),
  ).values()) {
    if (group.length < 2) continue;
    for (const row of group) {
      const parts = row.detail?.split(" · ") ?? [];
      if (!parts.includes(row.ownerLabel)) parts.unshift(row.ownerLabel);
      details.set(row, parts.join(" · "));
    }
    const byDetail = Map.groupBy(group, (row) =>
      normalize(details.get(row) ?? ""),
    );
    for (const collision of byDetail.values()) {
      distinguish(collision, details, 0);
    }
  }
  return choices.map((row) => {
    const detail = details.get(row);
    return detail === undefined || detail === row.detail
      ? row
      : { ...row, detail };
  });
}

function shortlist(
  choices: readonly HostChoice[],
  input: ProjectionInput,
): HostChoice[] {
  const byId = new Map(choices.map((choice) => [choice.hostId, choice]));
  const ready = choices.filter((row) => row.ready && !row.disabled);
  const computers = ready
    .filter((row) => row.kind === "computer")
    .sort((a, b) => Number(b.local) - Number(a.local) || alphabetical(a, b));
  const picks = new Set<HostChoice>();
  const selected =
    input.selectedId === null ? undefined : byId.get(input.selectedId);
  if (selected !== undefined) picks.add(selected);
  // Callers with task order supply their in-task rows in that order.
  for (const row of ready) if (row.inTask) picks.add(row);
  for (const id of input.recentIds) {
    const row = byId.get(id);
    if (row?.ready && !row.disabled) picks.add(row);
  }
  for (const row of computers) picks.add(row);
  if (computers.length === 0) {
    for (const row of ready.sort(alphabetical)) picks.add(row);
  }
  if (input.selectedId === null && ready.length === 0) {
    const sleeping = choices.filter((row) => row.sleeping && !row.disabled);
    for (const row of sleeping.sort(alphabetical)) picks.add(row);
  }
  return [...picks].slice(0, HOST_CHOICE_SHORTLIST_LIMIT);
}

function matchesFilter(row: HostChoice, input: ProjectionInput): boolean {
  if (input.ownerKey !== null && row.ownerKey !== input.ownerKey) return false;
  switch (input.filter) {
    case "computers":
      return row.kind === "computer";
    case "sandboxes":
      return row.kind !== "computer";
    case "agent-sandboxes":
      return row.kind === "agent-sandbox";
    case "offline":
      return row.kind === "computer" && row.offline;
    case "all":
      return true;
  }
}

function nameRank(row: HostChoice, query: string): number {
  const name = normalize(row.name);
  if (name === query) return 0;
  return name.startsWith(query) ? 1 : 2;
}

export function projectHostChoices(input: ProjectionInput): {
  readonly rows: readonly HostChoice[];
  readonly hasMore: boolean;
} {
  const byId = new Map<string, HostChoice>();
  for (const row of input.choices) {
    if (!byId.has(row.hostId)) byId.set(row.hostId, row);
  }
  const choices = qualifiedChoices([...byId.values()]);
  const query = normalize(input.search);
  if (
    !input.browse &&
    !query &&
    input.filter === "all" &&
    input.ownerKey === null
  ) {
    const rows = shortlist(choices, input);
    return { rows, hasMore: rows.length < choices.length };
  }
  const terms = query.split(" ");
  const rows = choices.filter((row) => {
    if (!matchesFilter(row, input)) return false;
    if (!query) return true;
    const searchable = normalize(
      [
        row.name,
        row.ownerLabel,
        row.kind.replace("-", " "),
        row.detail,
        row.consequence,
      ].join(" "),
    );
    return terms.every((term) => searchable.includes(term));
  });
  rows.sort(
    query
      ? (a, b) => nameRank(a, query) - nameRank(b, query) || alphabetical(a, b)
      : alphabetical,
  );
  return { rows, hasMore: false };
}
