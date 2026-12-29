import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { hostChoiceOwner } from "@/components/settings/host-scope/host-choice-consequence";
import { hostRowReady } from "@/components/settings/host-scope/host-choice-model";
import { hostOptionPickerGroup } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { dispatchRefusesHost } from "@/hooks/host/use-pool-computer-unavailable";

/**
 * The one order for the host a new bot starts on, while neither the caller
 * nor the person named one:
 *
 * 1. the host the person last started a bot of this task on;
 * 2. a computer: the serving one, this machine, the person's others, the
 *    team's;
 * 3. an awake sandbox, one with a chat in this task first;
 * 4. none, which a composer answers with "New sandbox".
 *
 * `useNewBotHost` and `readNewBotHost` gather the same facts for it, in a
 * render and at a press; `useNewTaskHost` and `readNewTaskHost` do so for the
 * first bot of a new task.
 */

/** The team that owns the task, by its access list. */
export type NewBotTaskTeam =
  | { readonly kind: "read"; readonly teamId: string | null }
  /** Asked, and not answered yet. */
  | { readonly kind: "pending" }
  /** Refused, failed, or nobody to ask. */
  | { readonly kind: "unknown" };

export interface NewBotHostFacts {
  readonly hosts: readonly HostScopeOption[];
  readonly viewerId: string | null;
  /** The computers list has answered or failed: an owner it left out stays unknown. */
  readonly ownersRead: boolean;
  readonly servingHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly returnWatchHostIds: readonly string[];
  readonly localHostId: string | null;
  /** This machine's first start since launch is still being waited for. */
  readonly thisComputerStarting: boolean;
  readonly lastUsedHostId: string | null;
  /** The task's chats have answered, failed, or cannot be asked. */
  readonly chatsRead: boolean;
  /** Every host a chat of the task is on. */
  readonly taskHostIds: ReadonlySet<string>;
  /** `null` for a new task: it takes the team of the host it starts on. */
  readonly team: NewBotTaskTeam | null;
  readonly sandboxList: "read" | "pending" | "failed";
  /** Sandboxes this window created and has not finished setting up. */
  readonly unfinishedSandboxHostIds: ReadonlySet<string>;
  /** Hosts whose Traycer must be updated before anything starts there. */
  readonly olderHostIds: ReadonlySet<string>;
  /** A sandbox the person staged takes the send, ahead of any host. */
  readonly stagedAhead: boolean;
}

export type NewBotHostTier = "last-used" | "effective" | "computer" | "sandbox";

export interface NewBotHostAnswer {
  readonly hostId: string | null;
  readonly tier: NewBotHostTier | null;
  /**
   * False for this machine while its owner is being read, and for a person's
   * host while the task's is: Send waits.
   */
  readonly ownerRead: boolean;
  /** A draft with a folder or a model of this host may hold it at once. */
  readonly holdable: boolean;
  /** Nothing still unread could change the answer, so any draft may hold it. */
  readonly settled: boolean;
  /**
   * No host can take the bot, and nothing still unread could change that. A
   * staged sandbox does not change it: the offer to start one stays.
   */
  readonly none: boolean;
  /** The answer, or `null`, is a sandbox: its folders are its own. */
  readonly onSandbox: boolean;
  /** This machine may take the task's bots, as far as is known. */
  readonly thisComputerAllowed: boolean;
  /**
   * This machine, once it is known to be a team's and the task is known not
   * to be on that team. A draft holds it no longer.
   */
  readonly foreignHostId: string | null;
  /** This machine, while its owner or the task's is still being read. */
  readonly ownerUnreadHostId: string | null;
}

interface Candidate {
  readonly host: HostScopeOption;
  readonly tier: NewBotHostTier;
}

/** `owner-unread` waits for the host's or the task's owner, `team-unread` is passed over. */
type Allowed = "yes" | "no" | "owner-unread" | "team-unread";

export function newBotHost(facts: NewBotHostFacts): NewBotHostAnswer {
  const ordered = firstInOrder(facts);
  if (!facts.stagedAhead) return ordered;
  // Any other host here would take what the person sends to the sandbox.
  return {
    ...ordered,
    hostId: facts.servingHostId,
    tier: facts.servingHostId === null ? null : "effective",
    ownerRead: true,
    holdable: false,
    settled: false,
    onSandbox: false,
  };
}

/** Every list that could still name an earlier computer has answered. */
function listsRead(facts: NewBotHostFacts): boolean {
  return facts.chatsRead && facts.ownersRead && facts.sandboxList !== "pending";
}

function firstInOrder(facts: NewBotHostFacts): NewBotHostAnswer {
  const machine = thisComputerFacts(facts);
  const servingUnlisted = servesUnlisted(facts);
  const read = listsRead(facts);
  let waitsForTeam = false;
  for (const { host, tier } of candidatesInOrder(facts)) {
    if (servingUnlisted && tier !== "last-used") break;
    if (barredFromDefault(host, facts)) continue;
    const allowed = allowedForTask(host, facts);
    if (allowed === "team-unread" || facts.team?.kind === "pending")
      waitsForTeam = true;
    if (allowed === "no" || allowed === "team-unread") continue;
    const ownerRead = allowed === "yes";
    const holdable = ownerRead && !wakingSandbox(host);
    return {
      ...machine,
      hostId: host.hostId,
      tier,
      ownerRead,
      holdable,
      settled: holdable && read && !waitsForTeam,
      none: false,
      onSandbox: host.sandbox !== null,
    };
  }
  const unanswered = {
    ...machine,
    holdable: false,
    settled: false,
    onSandbox: false,
  };
  if (servingUnlisted || newTaskStaysOnServing(facts))
    return {
      ...unanswered,
      hostId: facts.servingHostId,
      tier: "effective",
      ownerRead: facts.team === null,
      none: false,
    };
  return {
    ...unanswered,
    hostId: null,
    tier: null,
    ownerRead: true,
    none: facts.sandboxList === "read" && !waitsForTeam,
  };
}

/** The app can name the computer that serves before the list has its row. */
function servesUnlisted(facts: NewBotHostFacts): boolean {
  return (
    facts.servingHostId !== null &&
    !facts.hosts.some((host) => host.hostId === facts.servingHostId)
  );
}

/**
 * With no other host for it, a new task stays on the computer that serves the
 * app, also when that one must be updated first: Send says so there.
 */
function newTaskStaysOnServing(facts: NewBotHostFacts): boolean {
  return facts.team === null && facts.servingHostId !== null;
}

function thisComputerFacts(
  facts: NewBotHostFacts,
): Pick<
  NewBotHostAnswer,
  "thisComputerAllowed" | "foreignHostId" | "ownerUnreadHostId"
> {
  const machine = facts.hosts.find((host) => host.isLocalMachine);
  if (machine === undefined)
    return {
      thisComputerAllowed: true,
      foreignHostId: null,
      ownerUnreadHostId: null,
    };
  const allowed = allowedForTask(machine, facts);
  return {
    thisComputerAllowed: allowed === "yes" || allowed === "owner-unread",
    foreignHostId:
      allowed === "no" && facts.team?.kind === "read" ? machine.hostId : null,
    ownerUnreadHostId: allowed === "owner-unread" ? machine.hostId : null,
  };
}

/** This machine, while its host starts and the app has not given up on it. */
function startingUp(host: HostScopeOption, facts: NewBotHostFacts): boolean {
  return (
    host.isLocalMachine &&
    facts.thisComputerStarting &&
    !facts.leases.some(
      (lease) => lease.hostId === host.hostId && lease.status === "dead",
    )
  );
}

/** Every host that could take the bot now or is on its way, best first. */
function candidatesInOrder(facts: NewBotHostFacts): readonly Candidate[] {
  const { hosts } = facts;
  const ready = (host: HostScopeOption): boolean =>
    hostRowReady(host) &&
    !dispatchRefusesHost(facts, host.hostId, () => facts.localHostId);
  const restarting = (host: HostScopeOption): boolean =>
    facts.leases.some(
      (lease) =>
        lease.hostId === host.hostId && lease.status === "restarting-expected",
    );
  const readyOrReturning = (host: HostScopeOption): boolean =>
    ready(host) || restarting(host) || startingUp(host, facts);
  const others = hosts
    .filter((host) => host.sandbox === null && !host.isLocalMachine)
    .sort(ownBeforeTeamThenName);
  const sandboxes = hosts
    .filter(
      (host) =>
        host.sandbox !== null &&
        !facts.unfinishedSandboxHostIds.has(host.hostId),
    )
    .sort(
      (left, right) =>
        Number(facts.taskHostIds.has(right.hostId)) -
          Number(facts.taskHostIds.has(left.hostId)) ||
        ownBeforeTeamThenName(left, right),
    );
  const from =
    (tier: NewBotHostTier) =>
    (host: HostScopeOption): Candidate => ({ host, tier });
  return [
    ...hosts
      .filter(
        (host) =>
          host.hostId === facts.lastUsedHostId &&
          !facts.unfinishedSandboxHostIds.has(host.hostId) &&
          readyOrReturning(host),
      )
      .map(from("last-used")),
    // The app's word that a computer serves stands through a reconnect.
    ...hosts
      .filter(
        (host) =>
          host.hostId === facts.servingHostId &&
          !facts.unfinishedSandboxHostIds.has(host.hostId),
      )
      .map(from("effective")),
    ...hosts
      .filter(
        (host) =>
          host.sandbox === null &&
          host.isLocalMachine &&
          readyOrReturning(host),
      )
      .map(from("computer")),
    ...others.filter(ready).map(from("computer")),
    ...others.filter(restarting).map(from("computer")),
    ...sandboxes.filter(ready).map(from("sandbox")),
    ...sandboxes.filter(wakingSandbox).map(from("sandbox")),
  ];
}

/**
 * An agent's sandbox ends with the work it was made for, and the Automations
 * host refuses chats. A person can still pick the first.
 */
function neverByItself(host: HostScopeOption): boolean {
  const group = hostOptionPickerGroup(host, false);
  return group === "agent-sandbox" || group === "hidden";
}

/** Never the default, whoever owns the task. */
function barredFromDefault(
  host: HostScopeOption,
  facts: NewBotHostFacts,
): boolean {
  return neverByItself(host) || facts.olderHostIds.has(host.hostId);
}

/** The computer that serves the app, or this one while it is about to. */
function servesOrWill(host: HostScopeOption, facts: NewBotHostFacts): boolean {
  return (
    host.hostId === facts.servingHostId ||
    (facts.servingHostId === null && startingUp(host, facts))
  );
}

/** The team known to own the task; `null` for a person's, or not known. */
function knownTaskTeamId({ team }: NewBotHostFacts): string | null {
  return team?.kind === "read" ? team.teamId : null;
}

/** The viewer's own host, for any task but one a team owns. */
function personsHostAllowed(
  ownerId: string | null,
  facts: NewBotHostFacts,
): Allowed {
  if (knownTaskTeamId(facts) !== null) return "no";
  if (ownerId !== null && ownerId !== facts.viewerId) return "no";
  return facts.team?.kind === "pending" ? "owner-unread" : "yes";
}

/** A person's task takes the person's hosts, a team's task that team's. */
function allowedForTask(
  host: HostScopeOption,
  facts: NewBotHostFacts,
): Allowed {
  if (facts.team === null && servesOrWill(host, facts)) return "yes";
  const owner = hostChoiceOwner(host);
  switch (owner.kind) {
    case "user":
      return personsHostAllowed(owner.id, facts);
    case "team":
      if (facts.team?.kind === "pending") return "team-unread";
      return owner.id !== null && knownTaskTeamId(facts) === owner.id
        ? "yes"
        : "no";
    case "unknown":
      if (!host.isLocalMachine) return "no";
      return facts.ownersRead ? "yes" : "owner-unread";
  }
}

/** On its way to being awake: a second one would be billed for nothing. */
function wakingSandbox(host: HostScopeOption): boolean {
  const { sandbox } = host;
  return (
    sandbox !== null &&
    !sandbox.frozen &&
    (sandbox.state === "starting" || sandbox.state === "resuming")
  );
}

function ownBeforeTeamThenName(
  left: HostScopeOption,
  right: HostScopeOption,
): number {
  const team = (host: HostScopeOption): number =>
    hostChoiceOwner(host).kind === "team" ? 1 : 0;
  return (
    team(left) - team(right) ||
    left.name.localeCompare(right.name) ||
    left.hostId.localeCompare(right.hostId)
  );
}
