import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  skillName,
  type ListedSkill,
  type SkillHistory,
  type SkillHistoryVersion,
} from "@/lib/skill-store/skill-store-answers";
import {
  agentShown,
  authorNameInLine,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { SkillChangeWorker } from "@/stores/composer/chat-store";
import type { SkillOpened } from "@/stores/tabs/settings-open-intent-store";

/** One of the chat's workers behind a change, and when it made it. */
export interface SkillWorker {
  readonly worker: SkillChangeWorker;
  readonly changedAt: number;
}

/** A change an agent's skill tool made: its stamp, and what that leaves out. */
export interface AgentSkillChange extends ToolCallSkillChange {
  /**
   * It settled what waited on the skill: accepted it, declined it or merged
   * it. The stamp does not tell which, and reads as an update or a removal
   * even for a decline.
   */
  readonly settles: boolean;
  /** The worker that made it, where the line says who did; else `null`. */
  readonly by: SkillWorker | null;
}

/**
 * One of the viewer's environments skill changes are read in, and the Skills
 * page that opens them.
 */
export interface SkillHome {
  /**
   * The environment the changes were made in, rather than another of the
   * viewer's that lists a skill of theirs (another person's change, in a task
   * they shared).
   */
  readonly madeIn: boolean;
  readonly environment: SkillsPickEnvironment;
}

/**
 * What became of a change, as far as the person viewing may know.
 * - `applied`: it did what its stamp says.
 * - `waiting`: an admin has it to decide.
 * - `declined`: an admin settled its wait on something else.
 * - `replaced`: a later change took its place before anyone decided.
 * - `proposed`: it waited, and nothing more can be claimed: the reads that say
 *   where it stands have not answered, never tell this person, or say that its
 *   wait ended and not how.
 * - `declining`: it settled what waited by declining it, and changed nothing.
 * - `deciding`: it settled what waited, and which way is still being read.
 * - `decided`: it settled what waited, and no read tells which way.
 */
export type SkillChangeOutcome =
  | "applied"
  | "waiting"
  | "declined"
  | "replaced"
  | "proposed"
  | "declining"
  | "deciding"
  | "decided";

/** The change an accept took, as far as History says which one it was. */
export interface AcceptedProposal {
  readonly version: string | null;
  /** The chat whose agent made it. */
  readonly chatId: string | null;
  /** The bot that made it, or the one above the agent that did. */
  readonly botChatId: string | null;
  /** When it was accepted. */
  readonly at: number;
}

/** Where a change stands for the person viewing it. */
export interface SkillChangeStanding {
  readonly change: AgentSkillChange;
  /** The skill's name now. */
  readonly name: string;
  readonly outcome: SkillChangeOutcome;
  /** Who declined it, after "declined by": `null` where that is not certain. */
  readonly declinedBy: string | null;
  /** What it opens on the Skills page, `null` for nothing. */
  readonly opens: SkillOpened | null;
  /** It waits, and the person may decide it. */
  readonly reviewable: boolean;
  /**
   * As far as known, it only decided another change, by accepting it as it was
   * or declining it: that change says what became of it, where both are shown.
   */
  readonly onlyDecides: boolean;
  /**
   * The change it accepted, where the line of that one tells the person viewing
   * so by itself; else `null`.
   */
  readonly accepted: AcceptedProposal | null;
  /**
   * A decision on the skill after it can be the one on it: it waited, though it
   * can have been live here at once, is not known to have ended undecided, and
   * can still tell the person viewing what became of it.
   */
  readonly decidable: boolean;
}

/** Where a change stands before anything is read: what its stamp says. */
export function stampedStanding(change: AgentSkillChange): SkillChangeStanding {
  return standingOf(change, null, null, { history: null, reading: true });
}

/** What the skill's History has told of a change so far. */
export interface HistoryRead {
  /** `null` while it is read for the first time, and when that failed. */
  readonly history: SkillHistory | null;
  /** An answer that can tell of the change is still on its way. */
  readonly reading: boolean;
}

/** `waits`: it still waits. `over`: its wait is over. `null`: the list does not tell. */
type WaitTold = "waits" | "over" | null;

/**
 * What a list tells of a change's wait: that it still waits, that the wait is
 * over, or nothing. The change's own environment lists a skill while a change
 * made there waits on it, so one it no longer lists has nothing of it waiting.
 * Another of the viewer's tells only the skill's reviewer, whose list holds
 * every change waiting on it.
 */
export function listTells(
  change: ToolCallSkillChange,
  home: SkillHome | null,
  skills: readonly ListedSkill[] | null,
): WaitTold {
  if (!change.waiting || skills === null) return null;
  const listed = listedSkill(change, skills);
  if (home?.madeIn !== true && listed?.reviewer !== true) return null;
  return listed?.waiting.some(({ version }) => version === change.version) ===
    true
    ? "waits"
    : "over";
}

function listedSkill(
  change: ToolCallSkillChange,
  skills: readonly ListedSkill[] | null,
): ListedSkill | undefined {
  return skills?.find((skill) => skill.skillId === change.skillId);
}

/**
 * A change's standing from its environment's skills and, once its wait is over
 * or when it settled another's, the skill's History. `skills` is null until read.
 *
 * A click opens a waiting change's review, for an admin and a member alike; a
 * declined change's skill, while there is one (a declined new skill never
 * existed); and any other change, a removal included, in the skill's History,
 * chosen there even after later changes. Whether that skill is listed or under
 * Deleted is the Skills page's to find. While where it stands is unknown it
 * opens nothing: it may still wait, or have been declined. One that this
 * person's list can never place opens the skill, as its row would. In another
 * environment than its own, a change of a skill that is not listed there has
 * nothing to open.
 */
export function standingOf(
  change: AgentSkillChange,
  home: SkillHome | null,
  skills: readonly ListedSkill[] | null,
  { history, reading }: HistoryRead,
): SkillChangeStanding {
  const listed = listedSkill(change, skills);
  const applied: SkillChangeStanding = {
    change,
    name: listed === undefined ? change.name : skillName(listed),
    outcome: "applied",
    declinedBy: null,
    opens:
      home?.madeIn === true || listed !== undefined
        ? { kind: "history", version: change.version }
        : null,
    reviewable: false,
    onlyDecides: false,
    accepted: null,
    decidable: change.waiting,
  };
  const recorded = recordOf(change, history);
  if (change.waiting)
    return proposalStanding(
      applied,
      listTells(change, home, skills),
      { home, listed, reading },
      recorded,
    );
  const settled = recorded?.entry.settled;
  const decidable = recorded !== null && recorded.entry.decided !== null;
  // A merge changed the skill itself, as any other update.
  if (!change.settles || settled === null) return { ...applied, decidable };
  return decisionStanding({ ...applied, onlyDecides: true }, home, {
    settled,
    at: recorded?.entry.at ?? 0,
    reading,
  });
}

/** Where a settling that merged nothing, as far as known, stands. */
function decisionStanding(
  applied: SkillChangeStanding,
  home: SkillHome | null,
  {
    settled,
    at,
    reading,
  }: {
    /** `undefined` where History has not told. */
    readonly settled: NonNullable<SkillHistoryVersion["settled"]> | undefined;
    readonly at: number;
    readonly reading: boolean;
  },
): SkillChangeStanding {
  if (settled === undefined)
    return { ...applied, outcome: reading ? "deciding" : "decided" };
  if (settled.took === "nothing") return { ...applied, outcome: "declining" };
  const accepted: AcceptedProposal = {
    version: settled.request,
    chatId: settled.by.agent?.chatId ?? null,
    botChatId: settled.by.bot?.chatId ?? null,
    at,
  };
  // Another environment's list may never tell where the change stands.
  return { ...applied, accepted: home?.madeIn === true ? accepted : null };
}

/** What History has of a change. */
interface SkillRecord {
  readonly entry: SkillHistoryVersion;
  /** The versions after it. */
  readonly later: readonly SkillHistoryVersion[];
}

function recordOf(
  change: AgentSkillChange,
  history: SkillHistory | null,
): SkillRecord | null {
  const versions = history?.versions ?? [];
  const at = versions.findIndex(({ version }) => version === change.version);
  return at === -1
    ? null
    : { entry: versions[at], later: versions.slice(at + 1) };
}

/** Where a skill is read, and how that lists it. */
interface SkillRead {
  readonly home: SkillHome | null;
  readonly listed: ListedSkill | undefined;
  /** Its History is still being read, and may tell more. */
  readonly reading: boolean;
}

/** Where a change that waited stands, `applied` being where it does once it took effect. */
function proposalStanding(
  applied: SkillChangeStanding,
  told: WaitTold,
  read: SkillRead,
  recorded: SkillRecord | null,
): SkillChangeStanding {
  const { listed, reading } = read;
  if (told === "waits")
    return {
      ...applied,
      outcome: "waiting",
      opens: { kind: "review", version: applied.change.version },
      reviewable: listed?.reviewer === true,
    };
  // A new skill that only waits, or was declined, has no copy to open.
  const opensSkill: SkillOpened | null =
    listed === undefined || listed.inUse === null ? null : { kind: "skill" };
  if (told === null)
    return {
      ...applied,
      outcome: "proposed",
      opens: opensSkill,
      // Once read, a list that does not tell never will.
      decidable: listed === undefined,
    };
  if (recorded === null)
    return { ...applied, outcome: "proposed", opens: null };
  const { entry, later } = recorded;
  if (entry.decided === "declined")
    return {
      ...applied,
      outcome: "declined",
      declinedBy: whoDeclined(applied.change, read, later),
      opens: opensSkill,
    };
  // Taken as it was, or made live by a move to Self-evolving.
  if (entry.decided === "accepted" || entry.shared) return applied;
  // A History from before the decision has none yet either.
  if (reading) return { ...applied, outcome: "proposed" };
  return {
    ...applied,
    outcome: wasReplaced(recorded) ? "replaced" : "proposed",
    decidable: false,
  };
}

/**
 * Whether a later change surely took the place of one whose wait ended
 * undecided. A merge leaves every wait undecided too, and looks in History like
 * any other shared version. So it is sure where no shared version follows, where
 * the first that does is a settling that merged nothing, and where the change's
 * own chat changed the skill again before it.
 */
function wasReplaced({ entry, later }: SkillRecord): boolean {
  const firstShared = later.find(({ shared }) => shared);
  const unshared =
    firstShared === undefined
      ? later
      : later.slice(0, later.indexOf(firstShared));
  if (unshared.length === 0) return false;
  if (firstShared === undefined || firstShared.settled !== null) return true;
  const chatId = entry.by.agent?.chatId;
  return (
    chatId !== undefined &&
    unshared.some(({ by }) => by.agent?.chatId === chatId)
  );
}

/**
 * Who declined `change`. A settling ends every wait on the skill, and one that
 * merged leaves no decision on them, so the first that took or declined
 * something after a declined change is the one that declined it.
 */
function whoDeclined(
  change: AgentSkillChange,
  { home, listed }: SkillRead,
  later: readonly SkillHistoryVersion[],
): string | null {
  const settling = later.find(({ settled }) => settled !== null);
  if (settling === undefined) return null;
  const { by } = settling;
  if (by.source !== null || agentShown(by) !== null)
    return authorNameInLine(by);
  if (listed !== undefined)
    return listed.owner.kind === "user" ? "you" : "an admin or editor";
  // A new skill is its environment's own. Whose one that is gone was is lost.
  if (home === null || change.operation !== "create") return null;
  return home.environment.personal ? "you" : "an admin or editor";
}
