import {
  matchQuery,
  useQueryClient,
  type MutationKey,
  type Query,
  type QueryClient,
  type UseMutateFunction,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  onWritePress,
  pressEndedError,
  sendOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import {
  isSkillListOf,
  skillStoreMutationKeys,
  skillStoreQueryKeys,
} from "@/lib/query-keys";
import {
  appliesAfter,
  appliesToReason,
  appliesToWire,
  createPlaces,
  placesAfter,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type { DroppedSkill } from "@/lib/skill-store/skill-drop";
import { editedFiles } from "@/lib/skill-store/skill-edit";
import {
  isNewSkill,
  skillName,
  skillSettingFields,
  type ListedSkill,
  type SkillInUse,
  type SkillList,
  type SkillMode,
  type SkillRepositoryFollowAnswer,
  type SkillRepositoryImportAnswer,
  type SkillRepositoryScanAnswer,
  type SkillRepositorySource,
  type SkillSetting,
  type SkillWritten,
  type WaitingChange,
  type SkillVersion,
} from "@/lib/skill-store/skill-store-answers";
import {
  followSkillRepository,
  importSkillRepository,
  scanSkillRepository,
  type FollowedSkillsStart,
  type SkillStoreCaller,
} from "@/lib/skill-store/skill-store-call";
import {
  answerOrSeen,
  failedLine,
  readList,
  readRepositories,
  writeSkill,
  type SkillOperation,
  type SkillOperationOf,
} from "@/lib/skill-store/skill-write";
import {
  DECIDES_FOR_THE_REST,
  addedOutsideTable,
  sayChangedWhileLooking,
  skillModeLabel,
  usedHereFirst,
  whereShown,
  whyNotRaised,
  type BotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { followedRepository } from "@/components/settings/skill-store/skill-repository";
import { restWords, sendEachSkillWrite } from "./send-each-skill-write";
import {
  changeSkillListsLocally,
  useSkillStoreViewer,
  type SkillListAnswer,
} from "./use-skill-store-reads";

/**
 * How a write ended. `stale`: it came too late (someone else decided,
 * removed, restored or changed the skill first) and nothing was written.
 */
export type SkillWriteResult =
  | {
      readonly kind: "written";
      /** Null where the control that was pressed says it. */
      readonly notice: string | null;
      readonly answer: SkillWritten;
      readonly settles: readonly string[] | null;
      readonly leaves: LeavesSkill | null;
    }
  | { readonly kind: "stale" };

/** A skill of the environment's list as a change left it. */
type LeavesSkill = (skill: ListedSkill) => ListedSkill;

interface SkillWrite {
  /** Sent as the store's operation, with the fixed reason it records; what makes it, where the store has to be read first. */
  readonly operation:
    | SkillOperation
    | ((caller: SkillStoreCaller) => Promise<SkillOperation>);
  /**
   * What the app says once it is written; null for an answer this write cannot
   * give. It throws for an answer that says why nothing was written.
   */
  readonly notice: (answer: SkillWritten) => string | null;
  /** The control that was pressed shows it, so that nothing is said. */
  readonly quiet?: true;
  readonly settles?: readonly string[];
  /**
   * What the answer says the change left of the skill, when that is all the
   * environment's list shows of it. The list held is changed by it and the
   * write ends with its answer. Null, or left out, when only the next read can
   * say.
   */
  readonly leaves?: (answer: SkillWritten) => LeavesSkill | null;
}

/** Tells of a write that failed: `said` is its first line, and the error has the cause, if any. */
type ShowWriteFailure = (error: Error, said: string) => void;

/**
 * Ordinary store actions go through here, so each says that it worked or
 * why it failed in the same notices, and none of the components that offer
 * one raises a notice of its own. A write stays pending until every skill
 * list shown, Deleted and History are read again, so whatever the person sees
 * next is the server's: a skill of another environment that a write takes off
 * this page's list goes while the write is pending, not as someone else's
 * change. Only a write whose answer says all of that itself (`leaves`) ends
 * before the read. One whose answer was lost is not sent a second time
 * (`writeSkill`).
 */
function useSkillStoreWrite<TVariables>(
  environmentId: string,
  skillId: string,
  mutationKey: MutationKey,
  options: {
    readonly failure: (variables: TVariables) => string;
    /** Where a failure is told, with its first line; a notice when left out. */
    readonly showFailure?: ShowWriteFailure;
    /** Where it is told that the write is done; a notice when left out. */
    readonly showDone?: (said: string) => void;
    readonly prepare: (variables: TVariables) => SkillWrite;
  },
): UseMutationResult<SkillWriteResult, Error, TVariables> {
  const {
    prepare,
    failure,
    showFailure = toastFromAuthError,
    showDone = toast.success,
  } = options;
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const written = usePressCapturedMutation<
    SkillWriteResult,
    Error,
    TVariables,
    WritePress
  >(press, {
    mutationKey,
    mutationFn: (variables: TVariables, write: WritePress) => {
      return failedOnPress(
        write,
        "skills.write",
        null,
        async (): Promise<SkillWriteResult> => {
          if (writePressEnded(write))
            throw pressEndedError(write, "skills.write", null, null);
          if (auth === null || userId === null)
            throw new Error("Sign in again.");
          const caller = { auth, environmentId, userId };
          const described = prepare(variables);
          const { operation } = described;
          const result = await sendOnPress(
            write,
            "skills.write",
            null,
            async () =>
              writeSkill(
                caller,
                typeof operation === "function"
                  ? await operation(caller)
                  : operation,
                null,
              ),
          );
          if (result.kind === "stale") return result;
          const notice = described.notice(result.answer);
          if (notice === null) throw new Error();
          return {
            kind: "written",
            notice: described.quiet === true ? null : notice,
            answer: result.answer,
            settles: described.settles ?? null,
            leaves: described.leaves?.(result.answer) ?? null,
          };
        },
      );
    },
    onSuccess: (result) => {
      if (result.kind === "stale") sayChangedWhileLooking();
      else if (result.notice !== null) showDone(result.notice);
    },
    onError: (error, variables) => {
      // The account changed before an answer. Nothing here is this write's
      // failure, and the write is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      showFailure(error, failedLine(error, failure(variables)));
    },
    onSettled: async (result) => {
      const settled = result?.kind === "written" ? result.settles : null;
      const leaves = result?.kind === "written" ? result.leaves : null;
      const { reread } = await changeAndReread(
        queryClient,
        userId,
        environmentId,
        () => {
          if (settled !== null)
            changeSkillListsLocally(queryClient, userId, (list) =>
              withoutSettled(list, skillId, settled),
            );
          // In this environment's list alone: in another's, the same skill can
          // be on another version and apply elsewhere.
          if (leaves !== null)
            queryClient.setQueryData<SkillListAnswer>(
              skillStoreQueryKeys.list(userId, environmentId),
              (list) => withSkillLeft(list, skillId, leaves),
            );
        },
      );
      if (leaves === null) await reread;
    },
  });
  // The control's disabled state arrives on the next paint. A second press
  // in that gap, or from another control on the same skill, reads the write
  // already in the cache and does not send another. The read is the cache at
  // the moment of the press, not a flag from the last render.
  const mutate: UseMutateFunction<SkillWriteResult, Error, TVariables> = (
    variables,
    options,
  ) => {
    if (!writeOnItsWayOn(queryClient, skillId))
      written.mutate(variables, options);
  };
  return { ...written, mutate };
}

/** {@link useSkillWriteOnItsWay}, of the cache at the moment of asking. */
export function writeOnItsWayOn(
  queryClient: QueryClient,
  skillId: string,
): boolean {
  return (
    queryClient.isMutating({
      mutationKey: skillStoreMutationKeys.onSkill(skillId),
    }) !== 0 ||
    queryClient.isMutating({
      mutationKey: skillStoreMutationKeys.anyBulkWrite(),
    }) !== 0
  );
}

/**
 * Whether a write on the skill is on its way, from whichever control sent it.
 * Every control that writes to the skill is off meanwhile, however often it is
 * drawn again, and the page does not take the skill's change for someone
 * else's.
 */
export function useSkillWriteOnItsWay(skillId: string | null): boolean {
  const single =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.onSkill(skillId) }) >
    0;
  const bulk =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.anyBulkWrite() }) > 0;
  return single || bulk;
}

function changedNotice(
  done: "Deleted" | "Restored",
  /** Where it counts here and waits for the other places. */
  liveHere: string,
): (answer: SkillWritten) => string | null {
  return (answer) => {
    switch (answer.outcome) {
      case "live":
        return done;
      case "live_here":
        return liveHere;
      case "waiting":
        return "Sent for approval";
      case "raised":
      case "not_raised":
      case "turned":
      case "mode_set":
        return null;
    }
  };
}

/** Sets a skill's setting. Offered to the skill's reviewer, also while a change waits. */
export function useSkillSetMode(
  environmentId: string,
  skill: ListedSkill,
): UseMutationResult<SkillWriteResult, Error, SkillSetting> {
  const name = skillName(skill);
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "set-mode"),
    {
      failure: () => `Couldn't update ${name}.`,
      prepare: (setting: SkillSetting) => ({
        operation: {
          kind: "set_mode",
          skillId: skill.skillId,
          ...skillSettingFields(setting),
          reason: `Set to ${skillModeLabel(setting)}`,
        },
        notice: (answer) => modeSetNotice(answer, setting),
        leaves: (answer) => {
          // A change taken in or out of use, and a repository's version, are
          // the list's to tell.
          if (
            answer.outcome !== "mode_set" ||
            answer.held.length > 0 ||
            answer.released.length > 0 ||
            skill.waiting.length > 0 ||
            skill.source !== null
          )
            return null;
          const { mode } = answer;
          return (listed) => ({ ...listed, mode });
        },
      }),
    },
  );
}

/** What an admin typed into a skill's files. */
interface SkillEdit {
  /** The one whose other files stay. */
  readonly version: SkillVersion;
  /** By their paths. */
  readonly texts: ReadonlyMap<string, string>;
  /** The shared version, which the edit replaces for everyone. */
  readonly base: string;
}

/** Makes one version of all that was typed, which agents then use. */
export function useSkillEdit(
  environmentId: string,
  skill: ListedSkill,
): UseMutationResult<SkillWriteResult, Error, SkillEdit> {
  const { skillId } = skill;
  return useSkillStoreWrite(
    environmentId,
    skillId,
    skillStoreMutationKeys.write(skillId, "edit"),
    {
      failure: () => `Couldn't save ${skillName(skill)}.`,
      prepare: ({ version, texts, base }: SkillEdit) => ({
        operation: async (caller: SkillStoreCaller) => ({
          kind: "edit",
          skillId,
          base,
          places: null,
          files: await editedFiles(caller, skillId, version, texts),
          reason: "Edited",
        }),
        notice: liveOrSentNotice(savedWords(skill)),
      }),
    },
  );
}

/** Editing an import that takes its repository's updates at once stops that: it moves to Supervised. */
function savedWords({ mode, source }: ListedSkill): string {
  return mode === "auto_update" && source !== null
    ? `Saved. Updates from ${source.label} now wait for approval.`
    : "Saved";
}

/** Turns a skill off (`false`), so that no agent is given it, or back on, for everyone it reaches. */
export function useSkillTurn(
  environmentId: string,
  skill: ListedSkill,
): UseMutationResult<SkillWriteResult, Error, boolean> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "turn"),
    {
      failure: (on) =>
        `Couldn't turn ${skillName(skill)} ${on ? "on" : "off"}.`,
      prepare: (on: boolean) => ({
        operation: turnOperation(skill.skillId, on),
        quiet: true,
        notice: ({ outcome }) =>
          outcome === "turned" ? `Turned ${on ? "on" : "off"}` : null,
        leaves: (answer) => {
          if (answer.outcome !== "turned") return null;
          const { on: isOn } = answer;
          return (listed) =>
            listed.inUse === null
              ? listed
              : { ...listed, inUse: { ...listed.inUse, on: isOn } };
        },
      }),
    },
  );
}

export function turnOperation(skillId: string, on: boolean): SkillOperation {
  return {
    kind: "turn",
    skillId,
    on,
    reason: on ? "Turned on" : "Turned off",
  };
}

function modeSetNotice(
  answer: SkillWritten,
  setting: SkillSetting,
): string | null {
  if (answer.outcome !== "mode_set") return null;
  const label = skillModeLabel(setting);
  const set = answer.resetFromCustomized
    ? `Set to ${label}. The edits made here stay in History.`
    : `Set to ${label}.`;
  if (setting === "self_evolving")
    return answer.released.length === 0
      ? set
      : `${set} The waiting change is now in use.`;
  const held = answer.held.length;
  if (held === 0) return set;
  if (held === 1) return `${set} A change that was in use now waits.`;
  return `${set} ${String(held)} changes that were in use now wait.`;
}

/**
 * The base a removal or restore quotes. A reviewer acts on the shared copy; a
 * member acts on the version in use here.
 */
export interface ChangeableSkill {
  readonly skillId: string;
  readonly name: string;
  readonly base: string;
}

/**
 * The skill as Remove, Who gets it and Restore this version take it, or
 * null where there is no version for them to build on. A change waiting on
 * the skill also stops them; the caller asks that of the skill, and says so.
 */
export function changeableSkill(skill: ListedSkill): ChangeableSkill | null {
  const base = skill.reviewer ? skill.shared : (skill.inUse?.version ?? null);
  if (base === null) return null;
  return {
    skillId: skill.skillId,
    name: skillName(skill),
    base,
  };
}

/** Delete, which the store may hold for a reviewer. */
export function useSkillRemove(
  environment: SkillsPickEnvironment,
  skill: ChangeableSkill,
): UseMutationResult<SkillWriteResult, Error, string> {
  return useSkillStoreWrite(
    environment.environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "remove"),
    {
      failure: () => `Couldn't delete ${skill.name}.`,
      prepare: (base: string) => ({
        operation: {
          kind: "delete",
          skillId: skill.skillId,
          base,
          reason: "Deleted",
        },
        notice: changedNotice(
          "Deleted",
          `Deleted in ${whereShown(environment)}. ${DECIDES_FOR_THE_REST}`,
        ),
      }),
    },
  );
}

/**
 * A restore: `version`'s content becomes a new version on top of `base`.
 * History restores an old version on top of the shared copy; Deleted brings a
 * removed skill back on top of its removal.
 */
export interface SkillRestore {
  readonly base: string;
  readonly version: string;
}

/** Restore, from History or from Deleted. */
export function useSkillRestore(
  environmentId: string,
  skill: { readonly skillId: string; readonly name: string },
): UseMutationResult<SkillWriteResult, Error, SkillRestore> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "restore"),
    {
      failure: () => `Couldn't restore ${skill.name}.`,
      prepare: (restore: SkillRestore) => ({
        operation: {
          kind: "restore",
          skillId: skill.skillId,
          base: restore.base,
          version: restore.version,
          reason: "Restored",
        },
        notice: changedNotice("Restored", "Restored. Sent for approval."),
      }),
    },
  );
}

/**
 * The reviewer's choice on a waiting change. Accepting a new skill also sets
 * its mode, as its review's "Mode" says; null keeps the one any other
 * skill has.
 */
export type SkillSettlement =
  | {
      readonly choice: "accept";
      readonly change: WaitingChange;
      readonly mode: SkillMode | null;
      /** Who gets it, where that is not as the change asks; null where it is. */
      readonly moved: MovedNewSkill | null;
    }
  | { readonly choice: "decline" };

/** A new skill whose reviewer gives it to others than it was made for. */
export interface MovedNewSkill {
  readonly version: SkillVersion;
  readonly appliesTo: AppliesTo;
}

/**
 * Accept or Decline. Either settles every change waiting on the skill: Accept
 * makes the reviewed one the shared copy everywhere it applies; Decline keeps
 * the shared copy, and declines a new skill with nothing shared away.
 */
export function useSkillSettle(
  environmentId: string,
  skill: ListedSkill,
  shows: {
    readonly showFailure: ShowWriteFailure;
    readonly showDone: (said: string) => void;
  },
): UseMutationResult<SkillWriteResult, Error, SkillSettlement> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "settle"),
    {
      ...shows,
      failure: (settlement: SkillSettlement) =>
        settlement.choice === "accept"
          ? "Couldn't approve the change."
          : "Couldn't decline the change.",
      prepare: (settlement: SkillSettlement) =>
        settleWrite(skill, settlement, settledNotice(skill, settlement)),
    },
  );
}

function settleWrite(
  skill: ListedSkill,
  settlement: SkillSettlement,
  notice: string,
): SkillWrite {
  const operation = settleOperation(skill, settlement);
  const moved = settlement.choice === "accept" ? settlement.moved : null;
  return {
    settles: skill.waiting.map(({ version }) => version),
    operation:
      moved === null
        ? operation
        : async (caller) => ({
            ...operation,
            result: await movedResult(caller, skill, moved),
          }),
    notice: (answer) => (answer.outcome === "live" ? notice : null),
  };
}

function settleOperation(
  skill: ListedSkill,
  settlement: SkillSettlement,
): SkillOperationOf<"reconcile"> {
  const accept = settlement.choice === "accept";
  return {
    kind: "reconcile",
    skillId: skill.skillId,
    base: skill.shared,
    replaced: skill.waiting.map(({ version }) => version),
    result: settledResult(skill, settlement),
    reason: accept ? "Accepted" : "Declined",
    mode: accept ? settlement.mode : null,
  };
}

/** The settling of a new skill that no agent has yet says what they have now; any other's, only the choice. */
function settledNotice(
  skill: ListedSkill,
  settlement: SkillSettlement,
): string {
  if (!isNewSkill(skill) || skill.inUse !== null)
    return settlement.choice === "accept" ? "Approved" : "Declined";
  return settlement.choice === "accept"
    ? `Approved. Agents can use ${settlement.change.name} now.`
    : `Declined. ${skillName(skill)} is not added.`;
}

function settledResult(
  skill: ListedSkill,
  settlement: SkillSettlement,
): SkillOperationOf<"reconcile">["result"] {
  if (settlement.choice === "accept")
    return { version: settlement.change.version };
  return skill.shared === null ? { gone: true } : { version: skill.shared };
}

/** The change's own text, at other places: the store takes a state with new places whole. */
async function movedResult(
  caller: SkillStoreCaller,
  { skillId, owner }: ListedSkill,
  { version, appliesTo }: MovedNewSkill,
): Promise<SkillOperationOf<"reconcile">["result"]> {
  return {
    gone: false,
    places: createPlaces(
      appliesAfter(appliesTo, version.places),
      owner.environmentId ?? caller.environmentId,
    ),
    files: await editedFiles(caller, skillId, version, new Map()),
  };
}

export type SkillBulkSettleInput =
  | {
      readonly choice: "accept";
      readonly targets: readonly {
        readonly skill: ListedSkill;
        readonly change: WaitingChange;
        readonly mode: SkillMode | null;
      }[];
    }
  | {
      readonly choice: "decline";
      readonly skills: readonly ListedSkill[];
    };

export interface SkillBulkSettleResult {
  readonly choice: "accept" | "decline";
  /** The changes to settle. A skill can hold several. */
  readonly total: number;
  readonly settled: readonly {
    readonly skill: ListedSkill;
    readonly settlement: SkillSettlement;
    readonly versions: readonly string[];
  }[];
  readonly stale: number;
  readonly failed: number;
  readonly lost: number;
  readonly firstError: Error | null;
}

/**
 * Bulk Accept or Decline across selected waiting skills, each skill a write of
 * its own, so one that is refused leaves the others settled. Then clears
 * settled waiting entries from cached lists and re-reads.
 */
export function useSkillBulkSettle(
  environmentId: string,
): UseMutationResult<SkillBulkSettleResult, Error, SkillBulkSettleInput> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const mutationKey = skillStoreMutationKeys.bulkWrite(environmentId);
  const written = usePressCapturedMutation<
    SkillBulkSettleResult,
    Error,
    SkillBulkSettleInput,
    WritePress
  >(press, {
    mutationKey,
    mutationFn: (
      input: SkillBulkSettleInput,
      write: WritePress,
    ): Promise<SkillBulkSettleResult> =>
      failedOnPress(
        write,
        "skills.write",
        null,
        async (): Promise<SkillBulkSettleResult> => {
          if (writePressEnded(write))
            throw pressEndedError(write, "skills.write", null, null);
          if (auth === null || userId === null)
            throw new Error("Sign in again.");
          const caller = { auth, environmentId, userId };
          const items: readonly {
            readonly skill: ListedSkill;
            readonly settlement: SkillSettlement;
          }[] =
            input.choice === "accept"
              ? input.targets.map(({ skill, change, mode }) => ({
                  skill,
                  settlement: { choice: "accept", change, mode, moved: null },
                }))
              : input.skills.map((skill) => ({
                  skill,
                  settlement: { choice: "decline" },
                }));
          const { done, ...rest } = await sendEachSkillWrite(
            write,
            items,
            async ({ skill, settlement }, press) => {
              const result = await writeSkill(
                caller,
                settleOperation(skill, settlement),
                press,
              );
              if (result.kind === "stale") return "stale";
              return result.answer.outcome === "live" ? "done" : "failed";
            },
          );
          return {
            choice: input.choice,
            total: items.flatMap(({ skill }) => skill.waiting).length,
            settled: done.map((item) => ({
              ...item,
              versions: item.skill.waiting.map(({ version }) => version),
            })),
            ...rest,
          };
        },
      ),
    onSuccess: (result) => {
      const { choice, total, settled, stale, failed, firstError } = result;
      if (total === 0) return;
      const verb = choice === "accept" ? "Approved" : "Declined";
      const changes = settled.flatMap(({ versions }) => versions).length;
      if (changes === total) {
        toast.success(
          settled.length === 1
            ? settledNotice(settled[0].skill, settled[0].settlement)
            : `${verb} ${String(changes)} changes.`,
        );
        return;
      }
      if (settled.length === 0 && stale > 0 && failed === 0) {
        sayChangedWhileLooking();
        return;
      }
      if (settled.length === 0 && failed > 0) {
        const fallback =
          choice === "accept"
            ? "Couldn't approve the selected changes."
            : "Couldn't decline the selected changes.";
        if (firstError !== null)
          toastFromAuthError(firstError, failedLine(firstError, fallback));
        else toast.error(fallback);
        return;
      }
      toast.info(
        `${verb} ${String(changes)} of ${String(total)}. The rest ${restWords(result, verb.toLowerCase()) ?? "changed or couldn't be saved"}.`,
      );
    },
    onError: (error, input) => {
      if (error instanceof SupersededAuthEraError) return;
      const fallback =
        input.choice === "accept"
          ? "Couldn't approve the selected changes."
          : "Couldn't decline the selected changes.";
      toastFromAuthError(error, failedLine(error, fallback));
    },
    onSettled: async (result) => {
      const { reread } = await changeAndReread(
        queryClient,
        userId,
        environmentId,
        () => {
          if (result === undefined || result.settled.length === 0) return;
          changeSkillListsLocally(queryClient, userId, (list) =>
            result.settled.reduce(
              (current, item) =>
                withoutSettled(current, item.skill.skillId, item.versions),
              list,
            ),
          );
        },
      );
      await reread;
    },
  });
  const mutate: UseMutateFunction<
    SkillBulkSettleResult,
    Error,
    SkillBulkSettleInput
  > = (variables, options) => {
    if (!skillWriteOnItsWay(queryClient)) written.mutate(variables, options);
  };
  return { ...written, mutate };
}

/**
 * The same as {@link useSkillAnyWriteOnItsWay}, of the cache at the moment of
 * asking: a control's disabled state arrives on the next paint, and a second
 * press can come before it.
 */
export function skillWriteOnItsWay(queryClient: QueryClient): boolean {
  return (
    queryClient.isMutating({
      mutationKey: skillStoreMutationKeys.anyBulkWrite(),
    }) !== 0 ||
    queryClient.isMutating({
      mutationKey: skillStoreMutationKeys.anyWrite(),
    }) !== 0
  );
}

/** Whether any single-skill or bulk skill-store write is in flight. */
export function useSkillAnyWriteOnItsWay(): boolean {
  const single =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.anyWrite() }) > 0;
  const bulk =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.anyBulkWrite() }) > 0;
  return single || bulk;
}

function withSkillLeft(
  list: SkillListAnswer | undefined,
  skillId: string,
  leaves: LeavesSkill,
): SkillListAnswer | undefined {
  if (list === undefined || list === null) return list;
  return {
    ...list,
    skills: list.skills.map((skill) =>
      skill.skillId === skillId ? leaves(skill) : skill,
    ),
  };
}

function withoutSettled(
  list: SkillListAnswer | undefined,
  skillId: string,
  settled: readonly string[],
): SkillListAnswer | undefined {
  if (list === undefined || list === null) return list;
  return {
    ...list,
    skills: list.skills.flatMap((skill): ListedSkill[] => {
      if (skill.skillId !== skillId) return [skill];
      const waiting = skill.waiting.filter(
        (change) => !settled.includes(change.version),
      );
      if (skill.inUse !== null) return [{ ...skill, waiting }];
      const [first, ...rest] = waiting;
      return waiting.length === 0
        ? []
        : [{ ...skill, waiting: [first, ...rest] }];
    }),
  };
}

/**
 * What a place write or an add says once written: `done` where it took
 * effect, and "Sent for approval" where it waits for an admin anywhere.
 */
function liveOrSentNotice(
  done: string,
): (answer: SkillWritten) => string | null {
  return (answer) => {
    switch (answer.outcome) {
      case "live":
        return done;
      case "live_here":
      case "waiting":
        return "Sent for approval";
      case "raised":
      case "not_raised":
      case "turned":
      case "mode_set":
        return null;
    }
  };
}

export interface SkillAppliesToWrite {
  readonly appliesTo: AppliesTo;
  readonly base: string;
  readonly places: SkillInUse["places"];
}

/**
 * "Who gets it" on a skill with a copy in use, from its own environment. It
 * sends the places the person chose on top of `base`, against which the server
 * resolves those the person cannot open. History's reason uses the places
 * shown when the person opened the panel.
 */
export function useSkillAppliesTo(
  pageEnvironmentId: string,
  environment: { readonly environmentId: string; readonly name: string },
  skill: { readonly skillId: string; readonly name: string },
): UseMutationResult<SkillWriteResult, Error, SkillAppliesToWrite> {
  return useSkillStoreWrite(
    environment.environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "applies-to"),
    {
      failure: () => `Couldn't change where ${skill.name} applies.`,
      prepare: ({ appliesTo, base, places }: SkillAppliesToWrite) => ({
        operation: {
          kind: "place",
          skillId: skill.skillId,
          base,
          appliesTo: appliesToWire(appliesTo),
          reason: appliesToReason(appliesTo, places, environment.name),
        },
        notice: liveOrSentNotice("Applied"),
        leaves: (answer) => {
          // Personal lists a team's skill too, and only the next read can say
          // what is left of it there.
          if (
            answer.outcome !== "live" ||
            answer.version === null ||
            environment.environmentId !== pageEnvironmentId
          )
            return null;
          const { version } = answer;
          return (listed) =>
            listed.inUse === null
              ? listed
              : {
                  ...listed,
                  shared: version,
                  inUse: {
                    ...listed.inUse,
                    version,
                    places: placesAfter(appliesTo, places),
                  },
                };
        },
      }),
    },
  );
}

/**
 * A skill read from what Add skill was given, where it starts out applying,
 * and the mode the reviewer starts it on; null for anyone else, whose skill
 * starts as new skills here do.
 */
export interface SkillAdd {
  readonly skill: DroppedSkill;
  readonly appliesTo: AppliesTo;
  readonly mode: SkillMode | null;
  /** New skills here become pull requests, so a failure is one that was not opened. */
  readonly becomesPullRequest: boolean;
  /** The bot whose table shows no row for it, since it does not reach that bot; null otherwise. */
  readonly missedBot: BotPlace | null;
  readonly environmentName: string;
}

/**
 * Add a skill by hand into `environmentId`: its first version, made by the
 * person. The answer names the new skill, or the pull request that adds it.
 */
export function useSkillAdd(
  environmentId: string,
  showFailure: ShowWriteFailure,
): UseMutationResult<SkillWriteResult, Error, SkillAdd> {
  // A new skill has no id until the store answers, so the environment stands
  // in for it: one add at a time there.
  const adding = `add:${environmentId}`;
  return useSkillStoreWrite(
    environmentId,
    adding,
    skillStoreMutationKeys.write(adding, "add"),
    {
      failure: ({ skill, becomesPullRequest }: SkillAdd) =>
        becomesPullRequest
          ? "Couldn't open the pull request."
          : `Couldn't add ${skill.name}.`,
      showFailure,
      prepare: ({
        skill,
        appliesTo,
        mode,
        missedBot,
        environmentName,
      }: SkillAdd) => ({
        operation: {
          kind: "create",
          places: createPlaces(appliesTo, environmentId),
          files: skill.files.map((file) => ({
            path: file.path,
            content: encodeBase64(file.bytes),
          })),
          reason: "Added",
          mode,
        },
        notice: (answer) => {
          if (answer.outcome === "raised") {
            const opened = `Pull request #${String(answer.number)} opened`;
            return answer.isPublic
              ? `${opened} in ${answer.repository}, which is public.`
              : `${opened}.`;
          }
          if (answer.outcome === "not_raised")
            throw new Error(whyNotRaised(answer, skill.name));
          if (answer.outcome === "live_here")
            return usedHereFirst(environmentName, 1);
          return liveOrSentNotice(
            missedBot === null
              ? "Added"
              : addedOutsideTable(skill.name, 1, missedBot),
          )(answer);
        },
      }),
    },
  );
}

/** Scans a GitHub repository reference for valid skills in `environmentId`. */
export function useSkillRepositoryScan(
  environmentId: string,
): UseMutationResult<SkillRepositoryScanAnswer, Error, string> {
  const { auth, userId } = useSkillStoreViewer();
  const press = useWritePress();
  return usePressCapturedMutation<
    SkillRepositoryScanAnswer,
    Error,
    string,
    WritePress
  >(press, {
    mutationKey: skillStoreMutationKeys.write(
      `scan:${environmentId}`,
      "repository-scan",
    ),
    mutationFn: (input: string, write: WritePress) =>
      failedOnPress(write, "skills.repository.scan", null, async () => {
        if (writePressEnded(write))
          throw pressEndedError(write, "skills.repository.scan", null, null);
        if (auth === null || userId === null) throw new Error("Sign in again.");
        return sendOnPress(write, "skills.repository.scan", null, () =>
          scanSkillRepository({ auth, environmentId, userId }, input),
        );
      }),
  });
}

export interface SkillRepositoryImportInput {
  readonly source: SkillRepositorySource;
  readonly skillNames: readonly string[];
  readonly appliesTo: AppliesTo;
  readonly mode: SkillMode;
  /** The bot whose table shows no row for them, since they do not reach that bot; null otherwise. */
  readonly missedBot: BotPlace | null;
  /** The environment whose agents use them at once, while the rest waits for an admin; null where nothing does. */
  readonly usedHereFirstIn: string | null;
}

/** Imports selected skills from a scanned GitHub repository commit. */
export function useSkillRepositoryImport(
  environmentId: string,
  showFailure: ShowWriteFailure,
): UseMutationResult<
  SkillRepositoryImportAnswer,
  Error,
  SkillRepositoryImportInput
> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation<
    SkillRepositoryImportAnswer,
    Error,
    SkillRepositoryImportInput,
    WritePress
  >(press, {
    mutationKey: skillStoreMutationKeys.write(
      `import:${environmentId}`,
      "repository-import",
    ),
    mutationFn: (input: SkillRepositoryImportInput, write: WritePress) =>
      failedOnPress(write, "skills.repository.import", null, async () => {
        if (writePressEnded(write))
          throw pressEndedError(write, "skills.repository.import", null, null);
        if (auth === null || userId === null) throw new Error("Sign in again.");
        const { owner, repo, refKind, ref, commitSha, subpath } = input.source;
        const caller = { auth, environmentId, userId };
        return sendOnPress(write, "skills.repository.import", null, () =>
          answerOrSeen(
            () =>
              importSkillRepository(caller, {
                source: { owner, repo, refKind, ref, commitSha, subpath },
                skillNames: input.skillNames,
                appliesTo: appliesToWire(input.appliesTo),
                mode: input.mode,
              }),
            async () => importedOf(await readList(caller), input.skillNames),
          ),
        );
      }),
    onSuccess: ({ skills, tooLarge }, { missedBot, usedHereFirstIn }) => {
      const leftOut = {
        description:
          tooLarge.length === 0
            ? undefined
            : `Not added, too large for a skill: ${tooLarge.join(", ")}.`,
      };
      const count = skills.length;
      if (count === 0) {
        toast.info(
          tooLarge.length === 0
            ? "All selected skills are already here."
            : "No skills were added.",
          leftOut,
        );
        return;
      }
      const anyWaiting = skills.some((s) => s.status === "waiting");
      if (anyWaiting) {
        toast.success("Sent for approval", leftOut);
      } else if (usedHereFirstIn !== null) {
        toast.success(usedHereFirst(usedHereFirstIn, count), leftOut);
      } else {
        const added = count === 1 ? "1 skill" : `${String(count)} skills`;
        toast.success(
          missedBot === null
            ? `Added ${added}.`
            : addedOutsideTable(added, count, missedBot),
          leftOut,
        );
      }
    },
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      showFailure(error, failedLine(error, "Couldn't import these skills."));
    },
    onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
  });
}

/** What an import left, by the list since. Null unless all the skills chosen are in it, of which none was before. */
function importedOf(
  { skills }: SkillList,
  skillNames: readonly string[],
): SkillRepositoryImportAnswer | null {
  const imported = skillNames.flatMap((name) => {
    const skill = skills.find((each) => skillName(each) === name);
    const version = skill?.inUse?.version ?? skill?.waiting.at(0)?.version;
    if (skill === undefined || version === undefined) return [];
    const status = skill.inUse === null ? "waiting" : "live";
    return [{ skillId: skill.skillId, name, version, status } as const];
  });
  return imported.length < skillNames.length
    ? null
    : { outcome: "imported", skills: imported, skipped: [], tooLarge: [] };
}

export interface SkillRepositoryFollowInput extends FollowedSkillsStart {
  readonly source: SkillRepositorySource;
  /** What tells it apart from those followed already. */
  readonly name: string;
  readonly appliesTo: AppliesTo;
  /** It held skills when it was found, so some come. */
  readonly bringsSkills: boolean;
}

/** Follows a scanned GitHub repository. */
export function useSkillRepositoryFollow(
  environmentId: string,
  showFailure: ShowWriteFailure,
): UseMutationResult<
  SkillRepositoryFollowAnswer,
  Error,
  SkillRepositoryFollowInput
> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation<
    SkillRepositoryFollowAnswer,
    Error,
    SkillRepositoryFollowInput,
    WritePress
  >(press, {
    mutationKey: skillStoreMutationKeys.write(
      `follow:${environmentId}`,
      "repository-follow",
    ),
    mutationFn: (input: SkillRepositoryFollowInput, write: WritePress) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      const caller = { auth, environmentId, userId };
      const { owner, repo, ref, subpath } = input.source;
      return onWritePress(write, "skills.repository.follow", null, () =>
        answerOrSeen(
          () =>
            followSkillRepository(caller, {
              source: { owner, repo, ref, subpath },
              appliesTo: appliesToWire(input.appliesTo),
              agentsPropose: input.agentsPropose,
              startsOff: input.startsOff,
              laterOn: input.laterOn,
            }),
          async () => {
            const followed = followedRepository(
              input.source,
              await readRepositories(caller),
            );
            if (followed === null) return null;
            const { sourceId, skills } = followed;
            return { added: skills.length, sourceId };
          },
        ),
      );
    },
    onSuccess: ({ added }, { name, bringsSkills }) => {
      const arriveLater = added === 0 && bringsSkills;
      toast.success(
        arriveLater
          ? `Following ${name}. Its skills arrive in a minute.`
          : `Following ${name}.`,
      );
      if (arriveLater)
        for (const seconds of SKILLS_ARRIVE_AFTER_SECONDS)
          window.setTimeout(
            () => void rereadSkillLists(queryClient, userId, environmentId),
            seconds * 1000,
          );
    },
    onError: (error, { name }) => {
      if (error instanceof SupersededAuthEraError) return;
      showFailure(error, failedLine(error, `Couldn't follow ${name}.`));
    },
    onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
  });
}

/** When to look for the skills that come with a followed repository's first check, which nothing tells the page of. */
const SKILLS_ARRIVE_AFTER_SECONDS = [10, 20, 40, 60, 90];

/** Every list of skills is read again, this environment's first, and with it the bell's rounds. */
export async function rereadSkillLists(
  queryClient: QueryClient,
  userId: string | null,
  environmentId: string,
): Promise<void> {
  const { reread } = await changeAndReread(
    queryClient,
    userId,
    environmentId,
    () => undefined,
  );
  await reread;
}

/**
 * Puts what a write is known to have left into the lists (`change`), with no
 * read on its way that could undo it, and starts {@link rereadSkillLists}'s
 * reading, which the caller may wait for.
 */
export async function changeAndReread(
  queryClient: QueryClient,
  userId: string | null,
  environmentId: string,
  change: () => void,
): Promise<{ readonly reread: Promise<unknown> }> {
  const isList = (query: Query): boolean =>
    isSkillListOf(userId, query.queryKey);
  await queryClient.cancelQueries({ predicate: isList });
  change();
  const changing = skillStoreQueryKeys.changing(userId, environmentId);
  const reread = Promise.all([
    queryClient.invalidateQueries({ queryKey: changing }),
    queryClient.invalidateQueries({
      predicate: (query) =>
        isList(query) && !matchQuery({ queryKey: changing }, query),
    }),
  ]);
  const rounds = skillStoreQueryKeys.reviewRounds(userId);
  void queryClient
    .cancelQueries({ queryKey: rounds })
    .then(() => queryClient.invalidateQueries({ queryKey: rounds }));
  return { reread };
}
