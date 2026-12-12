import {
  useQueryClient,
  type MutationKey,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  skillFrozenSchema,
  skillName,
  skillUnfrozenSchema,
  type DeletedSkill,
  type ListedSkill,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import { writeSkillStore } from "@/lib/skill-store/skill-store-call";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import { useSkillStoreViewer } from "./use-skill-store-reads";

/**
 * How a write ended. `stale`: it came too late (someone else decided,
 * removed, restored or changed the skill first) and nothing was written.
 */
export type SkillWriteResult =
  | { readonly kind: "written"; readonly notice: string }
  | { readonly kind: "stale" };

/**
 * Told how a write ended, before the page's reads are refreshed: a dialog the
 * write settles closes itself here, so the refreshed list never finds it open
 * on something its own person just changed.
 */
export type SkillWriteDone = (result: SkillWriteResult) => void;

interface SkillWrite {
  /** Sent as the store's operation, with the fixed reason it records. */
  readonly operation: object;
  /** The failure notice's first line. */
  readonly failure: string;
  /** What the app says once it is written, from the answer; null for an answer it cannot read. */
  readonly notice: (answer: unknown) => string | null;
}

/**
 * Every action on the page goes through here, so each says that it worked or
 * why it failed in the same notices, and none of the components that offer
 * one raises a notice of its own. A write stays pending until the list,
 * Deleted and History are read again, so whatever the person sees next is the
 * server's.
 */
function useSkillStoreWrite<TVariables>(
  environmentId: string,
  mutationKey: MutationKey,
  onDone: SkillWriteDone,
  describe: (variables: TVariables) => SkillWrite,
): UseMutationResult<SkillWriteResult, Error, TVariables> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation<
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
          if (auth === null) throw new Error("Sign in again.");
          const result = await writeSkillStore(
            { auth, environmentId },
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
      onDone(result);
    },
    onError: (error, variables) => {
      toastFromAuthError(error, describe(variables).failure);
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.changing(userId, environmentId),
      }),
  });
}

/** Frozen on (`true`) or off. Offered to the skill's reviewer, also while a change waits. */
export function useSkillFreeze(
  environmentId: string,
  skill: ListedSkill,
  onDone: SkillWriteDone,
): UseMutationResult<SkillWriteResult, Error, boolean> {
  const name = skillName(skill);
  return useSkillStoreWrite(
    environmentId,
    skillStoreMutationKeys.write("freeze", skill.skillId),
    onDone,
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
function frozenNotice(answer: unknown): string | null {
  const parsed = skillFrozenSchema.safeParse(answer);
  if (!parsed.success) return null;
  const held = parsed.data.held.length;
  if (held === 0) return "Frozen";
  if (held === 1) return "Frozen. A change that was in use now waits.";
  return `Frozen. ${String(held)} changes that were in use now wait.`;
}

/** An unfreeze puts each waiting change into use where it was made. */
function unfrozenNotice(answer: unknown): string | null {
  const parsed = skillUnfrozenSchema.safeParse(answer);
  if (!parsed.success) return null;
  const released = parsed.data.released.length;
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
  onDone: SkillWriteDone,
): UseMutationResult<SkillWriteResult, Error, void> {
  return useSkillStoreWrite(
    environmentId,
    skillStoreMutationKeys.write("remove", skill.skillId),
    onDone,
    () => ({
      operation: {
        kind: "delete",
        skillId: skill.skillId,
        base: skill.shared,
        reason: "Removed",
      },
      failure: `Couldn't remove ${skill.name}.`,
      notice: () => "Removed",
    }),
  );
}

/** Restore this version: `mutate(version)` adds a new version on top with that one's content. */
export function useSkillRestoreVersion(
  environmentId: string,
  skill: ChangeableSkill,
  onDone: SkillWriteDone,
): UseMutationResult<SkillWriteResult, Error, string> {
  return useSkillStoreWrite(
    environmentId,
    skillStoreMutationKeys.write("restoreVersion", skill.skillId),
    onDone,
    (version: string) => ({
      operation: {
        kind: "restore",
        skillId: skill.skillId,
        base: skill.shared,
        version,
        reason: "Restored",
      },
      failure: `Couldn't restore ${skill.name}.`,
      notice: () => "Restored",
    }),
  );
}

/** A removed skill this person can bring back: one whose `restore` names a version. */
export type RestorableSkill = DeletedSkill & { readonly restore: string };

/** Restore in Deleted: brings the skill back with its content and its history. */
export function useSkillRestoreDeleted(
  environmentId: string,
  skill: RestorableSkill,
  onDone: SkillWriteDone,
): UseMutationResult<SkillWriteResult, Error, void> {
  return useSkillStoreWrite(
    environmentId,
    skillStoreMutationKeys.write("restoreDeleted", skill.skillId),
    onDone,
    () => ({
      operation: {
        kind: "restore",
        skillId: skill.skillId,
        base: skill.deleted.version,
        version: skill.restore,
        reason: "Restored",
      },
      failure: `Couldn't restore ${skill.name}.`,
      notice: () => "Restored",
    }),
  );
}

/**
 * Accept: the reviewed change becomes the skill's shared copy everywhere it
 * applies. It settles every change waiting on the skill, so the others are
 * dropped.
 */
export function useSkillAccept(
  environmentId: string,
  skill: ListedSkill,
  change: WaitingChange,
  onDone: SkillWriteDone,
): UseMutationResult<SkillWriteResult, Error, void> {
  return useSkillStoreWrite(
    environmentId,
    skillStoreMutationKeys.write("accept", skill.skillId),
    onDone,
    () => ({
      operation: {
        kind: "reconcile",
        skillId: skill.skillId,
        base: skill.shared,
        replaced: skill.waiting.map((waiting) => waiting.version),
        result: { version: change.version },
        reason: "Accepted",
      },
      failure: "Couldn't accept the change.",
      notice: () => "Accepted",
    }),
  );
}

/**
 * Decline: the shared copy stands everywhere, and every change waiting on the
 * skill is dropped. A new skill with nothing shared is declined away.
 */
export function useSkillDecline(
  environmentId: string,
  skill: ListedSkill,
  onDone: SkillWriteDone,
): UseMutationResult<SkillWriteResult, Error, void> {
  return useSkillStoreWrite(
    environmentId,
    skillStoreMutationKeys.write("decline", skill.skillId),
    onDone,
    () => ({
      operation: {
        kind: "reconcile",
        skillId: skill.skillId,
        base: skill.shared,
        replaced: skill.waiting.map((waiting) => waiting.version),
        result:
          skill.shared === null ? { gone: true } : { version: skill.shared },
        reason: "Declined",
      },
      failure: "Couldn't decline the change.",
      notice: () => "Declined",
    }),
  );
}
