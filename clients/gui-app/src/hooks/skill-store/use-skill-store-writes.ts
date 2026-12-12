import {
  matchQuery,
  useQueryClient,
  type MutationKey,
  type Query,
  type UseMutateFunction,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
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
  skillName,
  type ListedSkill,
  type SkillWritten,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { writeSkillStore } from "@/lib/skill-store/skill-store-call";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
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
  | { readonly kind: "written"; readonly notice: string }
  | { readonly kind: "stale" };

interface SkillWrite {
  /** Sent as the store's operation, with the fixed reason it records. */
  readonly operation: object;
  /** The failure notice's first line. */
  readonly failure: string;
  /** What the app says once it is written; null for an answer this write cannot give. */
  readonly notice: (answer: SkillWritten) => string | null;
}

/** A decision: it settles exactly the waiting versions its operation names as replaced. */
interface SettlingWrite extends SkillWrite {
  readonly settles: readonly string[];
}

/**
 * Sent only by Remove and Restore. The store checks the reviewer inside the
 * write, and refuses before it changes anything when this person no longer is.
 */
const REQUIRE_REVIEWER = { requireReviewer: true } as const;

/**
 * Every action on the page goes through here, so each says that it worked or
 * why it failed in the same notices, and none of the components that offer
 * one raises a notice of its own. A write stays pending until the list,
 * Deleted and History are read again, so whatever the person sees next is
 * the server's. One that got no answer may still have been delivered, so it
 * is read again too and is not sent a second time. A transport failure of
 * that read leaves what was already shown. A control that closes something
 * when its write ends passes that to `mutate` itself: a call's own callbacks
 * reach only a control still drawn.
 */

function useSkillStoreWrite<TVariables>(
  environmentId: string,
  skillId: string,
  mutationKey: MutationKey,
  describe: (variables: TVariables) => SkillWrite | SettlingWrite,
): UseMutationResult<SkillWriteResult, Error, TVariables> {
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
      const described = describe(variables);
      return onWritePress(
        write,
        "skills.write",
        null,
        async (): Promise<SkillWriteResult> => {
          if (auth === null || userId === null)
            throw new Error("Sign in again.");
          const result = await writeSkillStore(
            { auth, environmentId, userId },
            described.operation,
          );
          if (result.kind === "stale") return result;
          const notice = described.notice(result.answer);
          if (notice === null) throw new Error();
          return { kind: "written", notice };
        },
      );
    },
    onSuccess: (result) => {
      if (result.kind === "stale") sayChangedWhileLooking();
      else toast.success(result.notice);
    },
    onError: (error, variables) => {
      // The account changed before an answer. Nothing here is this write's
      // failure, and the write is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, describe(variables).failure);
    },
    // Mutation-level, so it runs for the press that sent the write even when
    // the control that sent it, a review, has closed. A press runs with its
    // own options (`usePressCapturedMutation`), so `describe` here is the one
    // that built the operation sent.
    onSettled: async (result, _error, variables) => {
      const isList = (query: Query): boolean =>
        isSkillListOf(userId, query.queryKey);
      // A list read already on its way left before the write and may still
      // hold what the write changed. It is dropped, so none answers after it.
      await queryClient.cancelQueries({ predicate: isList });
      // A decision's versions leave every list this person holds at once,
      // so the bell's item and the strip's line go now, whatever reads next.
      const described = describe(variables);
      if (result?.kind === "written" && "settles" in described)
        changeSkillListsLocally(queryClient, userId, (list) =>
          withoutSettled(list, skillId, described.settles),
        );
      // The write may have landed even when nothing came back. Read again;
      // do not send it a second time. A transport failure of this read
      // leaves what was already shown. The write waits for this
      // configuration's reads alone.
      const changing = skillStoreQueryKeys.changing(userId, environmentId);
      const reread = queryClient.invalidateQueries({ queryKey: changing });
      // Every other list a screen shows is read again too, since the drop may
      // have taken the read one was waiting on, without holding the write.
      void queryClient.invalidateQueries({
        predicate: (query) =>
          isList(query) && !matchQuery({ queryKey: changing }, query),
      });
      // The bell's items come from every configuration's list, and the same
      // change shows in a team's list and in Personal: a new round reads them
      // all, joining the reads just started here. A round already on its way
      // may count a read this write dropped as done, and an invalidation
      // joins a first round rather than restarting it, so it is cancelled
      // first.
      const rounds = skillStoreQueryKeys.reviewRounds(userId);
      void queryClient
        .cancelQueries({ queryKey: rounds })
        .then(() => queryClient.invalidateQueries({ queryKey: rounds }));
      return reread;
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
    if (
      queryClient.isMutating({
        mutationKey: skillStoreMutationKeys.onSkill(skillId),
      }) !== 0
    )
      return;
    written.mutate(variables, options);
  };
  return { ...written, mutate };
}

/**
 * Whether a write on the skill is on its way, from whichever control sent it.
 * Every control that writes to the skill is off meanwhile, however often it is
 * drawn again, and the page does not take the skill's change for someone
 * else's.
 */
export function useSkillWriteOnItsWay(skillId: string | null): boolean {
  return (
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.onSkill(skillId) }) >
    0
  );
}

/** A plain write's notice, for the answer a plain write gives once it is made. */
function madeNotice(notice: string): (answer: SkillWritten) => string | null {
  return (answer) =>
    answer.outcome === "live" ||
    answer.outcome === "live_here" ||
    answer.outcome === "waiting"
      ? notice
      : null;
}

/** Frozen on (`true`) or off. Offered to the skill's reviewer, also while a change waits. */
export function useSkillFreeze(
  environmentId: string,
  skill: ListedSkill,
): UseMutationResult<SkillWriteResult, Error, boolean> {
  const name = skillName(skill);
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "freeze"),
    (frozen: boolean) => ({
      operation: {
        kind: "freeze",
        skillId: skill.skillId,
        frozen,
        reason: frozen ? "Frozen" : "Unfrozen",
      },
      failure: frozen
        ? `Couldn't freeze ${name}.`
        : `Couldn't unfreeze ${name}.`,
      notice: frozen ? frozenNotice : unfrozenNotice,
    }),
  );
}

/** A freeze takes out of use each change that was in use where it was made. */
function frozenNotice(answer: SkillWritten): string | null {
  if (answer.outcome !== "frozen") return null;
  const held = answer.held.length;
  if (held === 0) return "Frozen";
  if (held === 1) return "Frozen. A change that was in use now waits.";
  return `Frozen. ${String(held)} changes that were in use now wait.`;
}

/** An unfreeze puts each waiting change into use where it was made. */
function unfrozenNotice(answer: SkillWritten): string | null {
  if (answer.outcome !== "unfrozen") return null;
  const released = answer.released.length;
  if (released === 0) return "Unfrozen";
  if (released === 1) return "Unfrozen. The waiting change is now in use.";
  return `Unfrozen. ${String(released)} waiting changes are now in use.`;
}

/**
 * A skill its reviewer may change directly, by Remove or Restore this
 * version. Each moves only the shared copy, so it is offered only on a skill
 * that has one and has nothing waiting: the reviewer settles a waiting change
 * first, with Review (design ruling 9.1).
 */
export interface ChangeableSkill {
  readonly skillId: string;
  readonly name: string;
  readonly shared: string;
}

/** The skill as Remove and Restore this version take it, or null where neither is offered. */
export function changeableSkill(skill: ListedSkill): ChangeableSkill | null {
  if (!skill.reviewer || skill.shared === null || skill.waiting.length > 0)
    return null;
  return {
    skillId: skill.skillId,
    name: skillName(skill),
    shared: skill.shared,
  };
}

/** Remove: the skill goes to Deleted. */
export function useSkillRemove(
  environmentId: string,
  skill: ChangeableSkill,
): UseMutationResult<SkillWriteResult, Error, void> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "remove"),
    () => ({
      operation: {
        kind: "delete",
        skillId: skill.skillId,
        base: skill.shared,
        reason: "Removed",
        ...REQUIRE_REVIEWER,
      },
      failure: `Couldn't remove ${skill.name}.`,
      notice: madeNotice("Removed"),
    }),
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
    (restore: SkillRestore) => ({
      operation: {
        kind: "restore",
        skillId: skill.skillId,
        base: restore.base,
        version: restore.version,
        reason: "Restored",
        ...REQUIRE_REVIEWER,
      },
      failure: `Couldn't restore ${skill.name}.`,
      notice: madeNotice("Restored"),
    }),
  );
}

/** The reviewer's choice on a waiting change. */
export type SkillSettlement =
  | { readonly choice: "accept"; readonly change: WaitingChange }
  | { readonly choice: "decline" };

/**
 * Accept or Decline. Either settles every change waiting on the skill: Accept
 * makes the reviewed one the shared copy everywhere it applies; Decline keeps
 * the shared copy, and declines a new skill with nothing shared away.
 */
export function useSkillSettle(
  environmentId: string,
  skill: ListedSkill,
): UseMutationResult<SkillWriteResult, Error, SkillSettlement> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "settle"),
    (settlement: SkillSettlement) => {
      const accept = settlement.choice === "accept";
      const replaced = skill.waiting.map((waiting) => waiting.version);
      return {
        settles: replaced,
        operation: {
          kind: "reconcile",
          skillId: skill.skillId,
          base: skill.shared,
          replaced,
          result: settledResult(skill, settlement),
          reason: accept ? "Accepted" : "Declined",
        },
        failure: accept
          ? "Couldn't accept the change."
          : "Couldn't decline the change.",
        notice: madeNotice(accept ? "Accepted" : "Declined"),
      };
    },
  );
}

/** `list` without the settled versions of `skillId`'s waiting changes; another version on it still waits. */
function withoutSettled(
  list: SkillListAnswer | undefined,
  skillId: string,
  settled: readonly string[],
): SkillListAnswer | undefined {
  if (list === undefined || list === null) return list;
  return {
    skills: list.skills.flatMap((skill): ListedSkill[] => {
      if (skill.skillId !== skillId) return [skill];
      const waiting = skill.waiting.filter(
        (change) => !settled.includes(change.version),
      );
      if (skill.inUse !== null) return [{ ...skill, waiting }];
      // A new skill that only waited is not listed once nothing waits on it.
      const [first, ...rest] = waiting;
      return waiting.length === 0
        ? []
        : [{ ...skill, waiting: [first, ...rest] }];
    }),
  };
}

function settledResult(
  skill: ListedSkill,
  settlement: SkillSettlement,
): object {
  if (settlement.choice === "accept")
    return { version: settlement.change.version };
  return skill.shared === null ? { gone: true } : { version: skill.shared };
}
