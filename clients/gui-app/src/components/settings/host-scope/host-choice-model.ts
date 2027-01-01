import { HOST_SANDBOX_STATE_WORDS } from "@traycer/protocol/host/host-status";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostChoiceOwner,
  hostChoiceWakeLabel,
  hostChoiceWakeTermsKey,
  type HostChoiceMode,
} from "./host-choice-consequence";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  hostFrozenWord,
  hostOptionStatusWord,
  isSleepingSandboxPick,
  type HostRowSurfaceState,
} from "./host-option-model";
import { formatPlatform, type HostScopeOption } from "./host-scope-model";
import { hostNameFromLabel } from "@/lib/host/host-name";

const WAKE_CUE = "Wake";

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
  /** One visible cue. Full detail and consequence remain available to search and assistive tech. */
  readonly compactLabel?: string | null;
  /** Immediate wake terms take precedence over a status or identity cue. */
  readonly wakeLabel?: string | null;
  /** What the row shows for a wake. The terms stay in `wakeLabel`, for the card and assistive tech. */
  readonly wakeCue?: string | null;
  /** Reuse the scoped row. Only the inspected choice needs its facts formatted. */
  readonly info?: {
    readonly host: HostScopeOption;
    readonly mode: HostChoiceMode | undefined;
    readonly stageWakeHint: string | null;
    readonly surfaceState: HostRowSurfaceState;
    readonly baseDetail: string;
    readonly offlineDetail?: string;
  };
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
> & {
  readonly surfaceState?: HostRowSurfaceState;
  readonly mode?: HostChoiceMode;
  readonly stageWakeHint?: string | null;
};

function choiceOwner(host: HostScopeOption): {
  readonly ownerKey: string;
  readonly ownerLabel: string;
  readonly caption: string | null;
  readonly teamName: string | null;
} {
  const owner = hostChoiceOwner(host);
  if (owner.kind === "team" && owner.id !== null) {
    return {
      ownerKey: `team:${owner.id}`,
      ownerLabel: owner.name ?? "Team",
      caption: owner.name ?? "Team",
      teamName: owner.name,
    };
  }
  if (owner.kind === "user") {
    return {
      ownerKey: owner.id === null ? "personal" : `user:${owner.id}`,
      ownerLabel: "Personal",
      caption: host.sandbox === null ? null : "Personal",
      teamName: null,
    };
  }
  // A legacy team name can identify the row to a person, but cannot key its filter.
  return {
    ownerKey: "unknown",
    ownerLabel: "Owner unknown",
    teamName: owner.name,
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

/** Whether work could start on `host` now, as its picker row reads it. */
export function hostRowReady(host: HostScopeOption): boolean {
  return choiceAvailability(host).ready;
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

function compactStatus(
  host: HostScopeOption,
  flags: ChoiceFlags,
  status: string | null,
  teamName: string | null,
): string | null {
  const surface = flags.surfaceState;
  if (surface?.kind === "inert") return null;
  if (surface?.kind === "refused") return surface.word;
  const frozenWord = hostFrozenWord(host);
  if (frozenWord !== null) return frozenWord;
  if (
    flags.mode === "stage" &&
    !flags.disabled &&
    flags.consequence !== null &&
    isSleepingSandboxPick(host)
  )
    return "Stays asleep";
  if (status !== null && status !== HOST_SANDBOX_STATE_WORDS.awake)
    return status.charAt(0).toUpperCase() + status.slice(1);
  if (flags.disabled) return "Unavailable";
  return host.isLocalMachine && host.sandbox === null
    ? "This computer"
    : teamName;
}

/** Adapt a row the caller already admitted, retaining its action contract. */
export function hostChoice(
  host: HostScopeOption,
  flags: ChoiceFlags,
): HostChoice {
  const {
    surfaceState = AVAILABLE_HOST_ROW_SURFACE_STATE,
    inTask,
    disabled,
    immediate,
    consequence,
  } = flags;
  const status = hostOptionStatusWord(host, surfaceState);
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
  const detailFor = (word: string | null) =>
    joinDetail([
      owner.caption,
      descriptions[kind],
      showOffline ? qualifiers.platform : null,
      word,
      showOffline
        ? dateCue(dateTime, "Last seen", qualifiers.lastSeenAt)
        : null,
      inert ? null : hostFrozenWord(host),
    ]);
  const detail = detailFor(status);
  const wakeLabel =
    immediate && !disabled && consequence !== null
      ? hostChoiceWakeLabel(host)
      : null;
  return {
    inTask,
    disabled,
    immediate,
    consequence,
    ownerKey: owner.ownerKey,
    ownerLabel: owner.ownerLabel,
    ...availability,
    hostId: host.hostId,
    name: hostNameFromLabel(host.name.trim(), host.hostId),
    kind,
    local,
    compactLabel: compactStatus(
      host,
      flags,
      status,
      availability.ready ? owner.teamName : null,
    ),
    wakeLabel,
    wakeCue: wakeLabel === null ? null : WAKE_CUE,
    detail,
    info: {
      host,
      mode: flags.mode,
      stageWakeHint: flags.stageWakeHint ?? null,
      surfaceState,
      baseDetail: detail,
      ...(host.health.offlineCause === "unreached" &&
      status === host.health.label
        ? { offlineDetail: detailFor("offline") }
        : {}),
    },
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

/** A generated cue can be someone else's real name. Reserve both before numbering. */
export function distinctHostCaptions(
  captions: ReadonlyMap<string, string>,
  reserved: readonly string[],
): ReadonlyMap<string, string> {
  const groups = Map.groupBy(captions, ([, text]) => normalize(text));
  const fixed = new Set(reserved.map(normalize));
  const taken = new Set([...fixed, ...groups.keys()]);
  const result = new Map(captions);
  for (const [caption, rows] of groups) {
    if (rows.length === 1 && !fixed.has(caption)) continue;
    let index = 1;
    for (const [id, text] of rows.sort(([a], [b]) => a.localeCompare(b))) {
      while (taken.has(`${caption} (${index})`)) index++;
      result.set(id, `${text} (${index})`);
      index++;
    }
  }
  return result;
}

function alphabetical(a: HostChoice, b: HostChoice): number {
  return a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId);
}

const KIND_ORDER: Record<HostChoice["kind"], number> = {
  computer: 0,
  sandbox: 1,
  "agent-sandbox": 2,
};

/**
 * Task rows in the caller's order, then this computer, other computers and
 * sandboxes by name. The current pick and recents decide which rows are listed,
 * never where: choosing a host must not move the rows.
 */
function sortForShortlist(
  rows: readonly HostChoice[],
  choices: readonly HostChoice[],
): HostChoice[] {
  const taskRows = choices.filter((row) => row.inTask && rows.includes(row));
  const others = rows
    .filter((row) => !row.inTask)
    .sort(
      (a, b) =>
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        Number(b.local) - Number(a.local) ||
        alphabetical(a, b),
    );
  return [...taskRows, ...others];
}

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: "short" });

function dateCue(
  format: Intl.DateTimeFormat,
  label: string,
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? `${label} ${format.format(timestamp)}`
    : null;
}

const duplicateCues: readonly ((row: HostChoice) => string | null)[] = [
  (row) => row.qualifiers?.platform ?? null,
  (row) => dateCue(dateTime, "Last seen", row.qualifiers?.lastSeenAt),
  (row) => dateCue(dateTime, "Registered", row.qualifiers?.registeredAt),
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

const compactCues: readonly ((row: HostChoice) => string | null)[] = [
  (row) => row.ownerLabel,
  (row) => row.qualifiers?.platform ?? null,
  (row) => dateCue(shortDate, "Seen", row.qualifiers?.lastSeenAt),
  (row) => dateCue(shortDate, "Added", row.qualifiers?.registeredAt),
];

/** Hidden detail can differ even when two visible rows still look identical. */
function distinguishCompact(
  rows: HostChoice[],
  labels: Map<HostChoice, string>,
): void {
  if (rows.length < 2) return;
  for (const cue of compactCues) {
    for (const [label, matches] of Map.groupBy(rows, cue)) {
      if (label !== null && matches.length === 1 && !labels.has(matches[0]))
        labels.set(matches[0], label);
    }
    if (rows.every((row) => labels.has(row))) break;
  }
  // Names can match another row’s platform or date. Use stable ordinals
  // when the chosen cues do not distinguish the entire group.
  const cues = new Set(rows.map((row) => normalize(labels.get(row) ?? "")));
  if (cues.size === rows.length && !cues.has("")) return;
  rows.sort((a, b) => a.hostId.localeCompare(b.hostId));
  for (const [index, row] of rows.entries()) {
    labels.set(row, `${index + 1} of ${rows.length}`);
  }
}

function compactCaption(row: HostChoice, label: string | undefined): string {
  if (label === undefined) return row.wakeLabel ?? row.compactLabel ?? "";
  if (row.wakeLabel) return joinDetail([row.wakeLabel, label]);
  const status = row.ready && !row.disabled ? null : (row.compactLabel ?? null);
  return joinDetail([label, status]);
}

function qualifyCompactGroup(
  group: HostChoice[],
  replacements: Map<HostChoice, HostChoice>,
): void {
  const labels = new Map<HostChoice, string>();
  const byLabel = Map.groupBy(group, (row) =>
    normalize(row.wakeCue ?? row.compactLabel ?? ""),
  );
  for (const collision of byLabel.values())
    distinguishCompact(collision, labels);
  const final = distinctHostCaptions(
    new Map(
      group.map((row) => [row.hostId, compactCaption(row, labels.get(row))]),
    ),
    [],
  );
  for (const row of group) {
    const label = final.get(row.hostId);
    if (!label || label === (row.wakeLabel ?? row.compactLabel)) continue;
    replacements.set(
      row,
      row.wakeLabel
        ? {
            ...row,
            wakeLabel: label,
            wakeCue: label.startsWith(row.wakeLabel)
              ? `${WAKE_CUE}${label.slice(row.wakeLabel.length)}`
              : label,
          }
        : { ...row, compactLabel: label },
    );
  }
}

/** Only the directory's wording can change during a press. Keep any
 * disambiguating cues added to the detail part of the comparison. */
export function choiceActionDetail(
  row: HostChoice,
  detail: string | null,
): string | null {
  const info = row.info;
  const offlineDetail = info?.offlineDetail;
  if (!info || offlineDetail === undefined || detail === null) return detail;
  return detail.replace(info.baseDetail, () => offlineDetail);
}

/** Qualify against the whole permitted set so typing never changes a row's identity. */
function qualifiedChoices(choices: readonly HostChoice[]): HostChoice[] {
  const details = new Map<HostChoice, string>();
  const replacements = new Map<HostChoice, HostChoice>();
  for (const group of Map.groupBy(choices, (row) =>
    normalize(row.name),
  ).values()) {
    if (group.length < 2) continue;
    qualifyCompactGroup(group, replacements);
    for (const row of group) {
      const parts = row.detail?.split(" · ") ?? [];
      if (!parts.includes(row.ownerLabel)) parts.unshift(row.ownerLabel);
      details.set(row, parts.join(" · "));
    }
    const byDetail = Map.groupBy(group, (row) =>
      normalize(choiceActionDetail(row, details.get(row) ?? null) ?? ""),
    );
    for (const collision of byDetail.values()) {
      distinguish(collision, details, 0);
    }
  }
  return choices.map((row) => {
    const detail = details.get(row);
    const qualified = replacements.get(row) ?? row;
    return detail === undefined || detail === row.detail
      ? qualified
      : { ...qualified, detail };
  });
}

function shortlist(
  choices: readonly HostChoice[],
  input: ProjectionInput,
): HostChoice[] {
  const byId = new Map(choices.map((choice) => [choice.hostId, choice]));
  // An agent-created sandbox is listed only when browsing, unless it is the
  // current pick or already in this task.
  const listed = choices.filter(
    (row) => row.kind !== "agent-sandbox" || row.inTask,
  );
  const listedIds = new Set(listed.map((row) => row.hostId));
  const ready = listed.filter((row) => row.ready && !row.disabled);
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
    const row = listedIds.has(id) ? byId.get(id) : undefined;
    if (row?.ready && !row.disabled) picks.add(row);
  }
  for (const row of computers) picks.add(row);
  if (computers.length === 0) {
    for (const row of ready.sort(alphabetical)) picks.add(row);
  }
  if (selected === undefined && ready.length === 0) {
    const sleeping = listed.filter((row) => row.sleeping && !row.disabled);
    for (const row of sleeping.sort(alphabetical)) picks.add(row);
  }
  return sortForShortlist(
    [...picks].slice(0, HOST_CHOICE_SHORTLIST_LIMIT),
    choices,
  );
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

/**
 * Every row by name, agent-created sandboxes after all other hosts. A search
 * keeps the two parts and ranks the names within each.
 */
function sortForBrowsing(rows: HostChoice[], query: string): void {
  rows.sort(
    (a, b) =>
      Number(a.kind === "agent-sandbox") - Number(b.kind === "agent-sandbox") ||
      (query ? nameRank(a, query) - nameRank(b, query) : 0) ||
      alphabetical(a, b),
  );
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
        row.compactLabel,
        row.info?.offlineDetail,
        row.wakeLabel,
      ].join(" "),
    );
    return terms.every((term) => searchable.includes(term));
  });
  sortForBrowsing(rows, query);
  return { rows, hasMore: false };
}
