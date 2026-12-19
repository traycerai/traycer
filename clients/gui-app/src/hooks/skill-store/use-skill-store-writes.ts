import { useEffect, useRef } from "react";
import {
  matchQuery,
  useQueryClient,
  type MutationKey,
  type Query,
  type UseMutateFunction,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  pressEndedError,
  sendOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import {
  isSkillListOf,
  skillStoreMutationKeys,
  skillStoreQueryKeys,
} from "@/lib/query-keys";
import {
  appliesToReason,
  appliesToWire,
  createPlaces,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type { DroppedSkill } from "@/lib/skill-store/skill-drop";
import {
  isNewSkill,
  skillName,
  skillSourceOf,
  type ListedSkill,
  type SkillInUse,
  type SkillMode,
  type SkillRepositoryImportAnswer,
  type SkillRepositoryScanAnswer,
  type SkillSource,
  type SkillWritten,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  importSkillRepository,
  scanSkillRepository,
  writeSkillStore,
  type SkillStoreCaller,
  type SkillStoreWriteAnswer,
} from "@/lib/skill-store/skill-store-call";
import {
  sayChangedWhileLooking,
  skillModeLabel,
} from "@/lib/skill-store/skill-store-words";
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
      readonly notice: string;
      readonly answer: SkillWritten;
      readonly settles: readonly string[] | null;
    }
  | { readonly kind: "stale" };

export interface SkillWriteCaller extends SkillStoreCaller {
  readonly write: (operation: object) => Promise<SkillStoreWriteAnswer>;
}

interface SkillWrite {
  /** Sent as the store's operation, with the fixed reason it records. */
  readonly operation: object;
  /** What the app says once it is written; null for an answer this write cannot give. */
  readonly notice: (answer: SkillWritten) => string | null;
  readonly settles?: readonly string[];
}

/**
 * Ordinary store actions go through here, so each says that it worked or
 * why it failed in the same notices, and none of the components that offer
 * one raises a notice of its own. A write stays pending until every skill
 * list shown, Deleted and History are read again, so whatever the person sees
 * next is the server's: a skill of another environment that a write takes off
 * this page's list goes while the write is pending, not as someone else's
 * change. One that got no answer may still have been delivered, so it
 * is read again too and is not sent a second time. A transport failure of
 * that read leaves what was already shown. The onWritten and onFailed
 * callbacks run before refresh while the initiating control is still mounted.
 */

export function useSkillStoreWrite<TVariables>(
  environmentId: string,
  skillId: string,
  mutationKey: MutationKey,
  options: {
    readonly failure: (variables: TVariables) => string;
    readonly prepare: (
      caller: SkillWriteCaller,
      variables: TVariables,
    ) => SkillWrite | null | Promise<SkillWrite | null>;
    readonly otherSkillId: string | null;
    readonly onWritten:
      | ((variables: TVariables, answer: SkillWritten) => void)
      | null;
    readonly onFailed?: (variables: TVariables) => void;
  },
): UseMutationResult<SkillWriteResult, Error, TVariables> {
  const { prepare, failure, otherSkillId } = options;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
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
          const send = (operation: object): Promise<SkillStoreWriteAnswer> =>
            sendOnPress(write, "skills.write", null, () =>
              writeSkillStore(caller, operation),
            );
          const prepared = prepare({ ...caller, write: send }, variables);
          const described =
            prepared instanceof Promise ? await prepared : prepared;
          if (described === null) return { kind: "stale" };
          const result = await send(described.operation);
          if (result.kind === "stale") return result;
          const notice = described.notice(result.answer);
          if (notice === null) throw new Error();
          // A preparer can adopt a copy, so keep the versions sent instead
          // of running that preparer again after the write.
          return {
            kind: "written",
            notice,
            answer: result.answer,
            settles: described.settles ?? null,
          };
        },
      );
    },
    onSuccess: (result, variables) => {
      if (result.kind === "stale") {
        sayChangedWhileLooking();
        if (mounted.current) options.onFailed?.(variables);
      } else {
        toast.success(result.notice);
        if (mounted.current) options.onWritten?.(variables, result.answer);
      }
    },
    onError: (error, variables) => {
      if (mounted.current) options.onFailed?.(variables);
      // The account changed before an answer. Nothing here is this write's
      // failure, and the write is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, failure(variables));
    },
    onSettled: async (result) => {
      const isList = (query: Query): boolean =>
        isSkillListOf(userId, query.queryKey);
      await queryClient.cancelQueries({ predicate: isList });
      if (result?.kind === "written" && result.settles !== null) {
        const settled = result.settles;
        changeSkillListsLocally(queryClient, userId, (list) =>
          withoutSettled(list, skillId, settled),
        );
      }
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
      await reread;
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
      }) !== 0 ||
      queryClient.isMutating({
        mutationKey: skillStoreMutationKeys.anyBulkSettle(),
      }) !== 0 ||
      (otherSkillId !== null &&
        queryClient.isMutating({
          mutationKey: skillStoreMutationKeys.onSkill(otherSkillId),
        }) !== 0)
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
  const single =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.onSkill(skillId) }) >
    0;
  const bulk =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.anyBulkSettle() }) >
    0;
  return single || bulk;
}

function changedNotice(
  done: "Removed" | "Restored",
): (answer: SkillWritten) => string | null {
  return (answer) => {
    switch (answer.outcome) {
      case "live":
        return done;
      case "live_here":
        return `${done}. Sent for approval.`;
      case "waiting":
        return "Sent for approval";
      case "mode_set":
      case "adopted":
        return null;
    }
  };
}

/** Sets a skill's three-value mode. Offered to the skill's reviewer, also while a change waits. */
export function useSkillSetMode(
  environmentId: string,
  skill: ListedSkill,
  onWritten: ((mode: SkillMode, answer: SkillWritten) => void) | null,
): UseMutationResult<SkillWriteResult, Error, SkillMode> {
  const name = skillName(skill);
  const source = skillSourceOf(skill);
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "set-mode"),
    {
      failure: () => setModeFailure(name),
      prepare: (_caller, mode: SkillMode) =>
        setModeWrite(skill.skillId, mode, source),
      otherSkillId: null,
      onWritten,
    },
  );
}

export function setModeWrite(
  skillId: string,
  mode: SkillMode,
  source: SkillSource | null,
): SkillWrite {
  const label = skillModeLabel(mode, source);
  return {
    operation: {
      kind: "set_mode",
      skillId,
      mode,
      reason: mode === "follows" ? `Switched to ${label}` : `Set to ${label}`,
    },
    notice: (answer) => modeSetNotice(answer, mode, source),
  };
}

export function setModeFailure(name: string): string {
  return `Couldn't update ${name}.`;
}

export function removeFailure(name: string): string {
  return `Couldn't remove ${name}.`;
}

function modeSetNotice(
  answer: SkillWritten,
  mode: SkillMode,
  source: SkillSource | null,
): string | null {
  if (answer.outcome !== "mode_set") return null;
  const label = skillModeLabel(mode, source);
  if (mode === "self_evolving") {
    const released = answer.released.length;
    if (released === 0) return `Set to ${label}.`;
    if (released === 1)
      return `Set to ${label}. The waiting change is now in use.`;
    return `Set to ${label}. ${String(released)} waiting changes are now in use.`;
  }
  const held = answer.held.length;
  if (held === 0) return `Set to ${label}.`;
  if (held === 1) return `Set to ${label}. A change that was in use now waits.`;
  return `Set to ${label}. ${String(held)} changes that were in use now wait.`;
}

/**
 * The base a removal or restore quotes. A reviewer acts on the shared copy;
 * a member removing a built-in acts on the version in use here.
 */
export interface ChangeableSkill {
  readonly skillId: string;
  readonly name: string;
  readonly base: string;
}

/**
 * The skill as Remove, Applies to and Restore this version take it, or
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

/** Remove now, or submit a built-in's removal for review. */
export function useSkillRemove(
  environmentId: string,
  skill: ChangeableSkill,
  onWritten: ((outcome: SkillWritten["outcome"]) => void) | null,
): UseMutationResult<SkillWriteResult, Error, string> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "remove"),
    {
      failure: () => removeFailure(skill.name),
      prepare: (_caller, base: string) => removeWrite({ ...skill, base }),
      otherSkillId: null,
      onWritten:
        onWritten === null
          ? null
          : (_base, answer) => onWritten(answer.outcome),
    },
  );
}

export function removeWrite(skill: {
  readonly skillId: string;
  readonly base: string;
}): SkillWrite {
  return {
    operation: {
      kind: "delete",
      skillId: skill.skillId,
      base: skill.base,
      reason: "Removed",
    },
    notice: changedNotice("Removed"),
  };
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
  onWritten: ((restore: SkillRestore) => void) | null,
): UseMutationResult<SkillWriteResult, Error, SkillRestore> {
  return useSkillStoreWrite(
    environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "restore"),
    {
      failure: () => `Couldn't restore ${skill.name}.`,
      prepare: (_caller, restore: SkillRestore) => ({
        operation: {
          kind: "restore",
          skillId: skill.skillId,
          base: restore.base,
          version: restore.version,
          reason: "Restored",
        },
        notice: changedNotice("Restored"),
      }),
      otherSkillId: null,
      onWritten,
    },
  );
}

/**
 * The reviewer's choice on a waiting change. Accepting a new skill also sets
 * its lock, as its review's "Once accepted" says; null keeps the lock of any
 * other skill.
 */
export type SkillSettlement =
  | {
      readonly choice: "accept";
      readonly change: WaitingChange;
      readonly frozen: boolean | null;
      readonly mode?: SkillMode | null;
    }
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
    {
      failure: (settlement: SkillSettlement) =>
        settlement.choice === "accept"
          ? "Couldn't accept the change."
          : "Couldn't decline the change.",
      prepare: (_caller, settlement: SkillSettlement) => {
        const accept = settlement.choice === "accept";
        const replaced = skill.waiting.map((waiting) => waiting.version);
        const settledMode =
          accept && settlement.mode !== undefined ? settlement.mode : null;
        let settledFrozen: boolean | null = null;
        if (accept) {
          settledFrozen =
            settledMode !== null
              ? settledMode !== "self_evolving"
              : settlement.frozen;
        }
        return {
          settles: replaced,
          operation: {
            kind: "reconcile",
            skillId: skill.skillId,
            base: skill.shared,
            replaced,
            result: settledResult(skill, settlement),
            reason: accept ? "Accepted" : "Declined",
            frozen: settledFrozen,
            ...(settledMode !== null ? { mode: settledMode } : {}),
          },
          notice: (answer: SkillWritten) => {
            if (answer.outcome !== "live") return null;
            return settledNotice(skill, settlement);
          },
        };
      },
      otherSkillId: null,
      onWritten: null,
    },
  );
}

/** A new skill's settling says what agents now have; any other change's, only the choice. */
function settledNotice(
  skill: ListedSkill,
  settlement: SkillSettlement,
): string {
  if (!isNewSkill(skill))
    return settlement.choice === "accept" ? "Accepted" : "Declined";
  return settlement.choice === "accept"
    ? `Accepted. Agents can use ${settlement.change.name} now.`
    : `Declined. ${skillName(skill)} is not added.`;
}

function settledResult(
  skill: ListedSkill,
  settlement: SkillSettlement,
): object {
  if (settlement.choice === "accept")
    return { version: settlement.change.version };
  return skill.shared === null ? { gone: true } : { version: skill.shared };
}

export type SkillBulkSettleInput =
  | {
      readonly choice: "accept";
      readonly targets: readonly {
        readonly skill: ListedSkill;
        readonly change: WaitingChange;
      }[];
    }
  | {
      readonly choice: "decline";
      readonly skills: readonly ListedSkill[];
    };

export interface SkillBulkSettleResult {
  readonly choice: "accept" | "decline";
  readonly total: number;
  readonly settled: readonly {
    readonly skill: ListedSkill;
    readonly settlement: SkillSettlement;
    readonly versions: readonly string[];
  }[];
  readonly stale: number;
  readonly failed: number;
  readonly firstError: Error | null;
}

/**
 * Bulk Accept or Decline across selected waiting skills. Runs reconciliations
 * sequentially so PostgreSQL's per-environment revision update never collides
 * under RepeatableRead, then clears settled waiting entries from cached lists
 * and re-reads. New skills accepted in bulk default to Frozen.
 */
export function useSkillBulkSettle(
  environmentId: string,
): UseMutationResult<SkillBulkSettleResult, Error, SkillBulkSettleInput> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const mutationKey = skillStoreMutationKeys.bulkSettle(environmentId);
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
              ? input.targets.map(({ skill, change }) => ({
                  skill,
                  settlement: {
                    choice: "accept",
                    change,
                    frozen: isNewSkill(skill) ? true : null,
                  },
                }))
              : input.skills.map((skill) => ({
                  skill,
                  settlement: { choice: "decline" },
                }));
          const settled: {
            readonly skill: ListedSkill;
            readonly settlement: SkillSettlement;
            readonly versions: readonly string[];
          }[] = [];
          let stale = 0;
          let failed = 0;
          let firstError: Error | null = null;
          for (const { skill, settlement } of items) {
            const accept = settlement.choice === "accept";
            const replaced = skill.waiting.map((waiting) => waiting.version);
            const operation = {
              kind: "reconcile",
              skillId: skill.skillId,
              base: skill.shared,
              replaced,
              result: settledResult(skill, settlement),
              reason: accept ? "Accepted" : "Declined",
              frozen: accept ? settlement.frozen : null,
            };
            try {
              const answer = await sendOnPress(
                write,
                "skills.write",
                null,
                () => writeSkillStore(caller, operation),
              );
              if (answer.kind === "stale") stale += 1;
              else if (answer.answer.outcome === "live")
                settled.push({ skill, settlement, versions: replaced });
              else failed += 1;
            } catch (error) {
              if (
                error instanceof SupersededAuthEraError ||
                error instanceof SettingsSaveSignInEndedError
              )
                throw error;
              if (writePressEnded(write))
                throw pressEndedError(write, "skills.write", null, error);
              failed += 1;
              if (firstError === null)
                firstError =
                  error instanceof Error ? error : new Error(String(error));
            }
          }
          return {
            choice: input.choice,
            total: items.length,
            settled,
            stale,
            failed,
            firstError,
          };
        },
      ),
    onSuccess: (result) => {
      const { choice, total, settled, stale, failed, firstError } = result;
      if (total === 0) return;
      if (settled.length === total) {
        if (total === 1) {
          toast.success(settledNotice(settled[0].skill, settled[0].settlement));
        } else {
          toast.success(
            choice === "accept"
              ? `Accepted ${String(settled.length)} changes.`
              : `Declined ${String(settled.length)} changes.`,
          );
        }
        return;
      }
      if (settled.length === 0 && stale > 0 && failed === 0) {
        sayChangedWhileLooking();
        return;
      }
      if (settled.length === 0 && failed > 0) {
        const fallback =
          choice === "accept"
            ? "Couldn't accept the selected changes."
            : "Couldn't decline the selected changes.";
        if (firstError !== null) toastFromAuthError(firstError, fallback);
        else toast.error(fallback);
        return;
      }
      const verb = choice === "accept" ? "Accepted" : "Declined";
      toast.info(
        `${verb} ${String(settled.length)} of ${String(total)}. The rest changed or couldn't be saved.`,
      );
    },
    onError: (error, input) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(
        error,
        input.choice === "accept"
          ? "Couldn't accept the selected changes."
          : "Couldn't decline the selected changes.",
      );
    },
    onSettled: async (result) => {
      const isList = (query: Query): boolean =>
        isSkillListOf(userId, query.queryKey);
      await queryClient.cancelQueries({ predicate: isList });
      if (result !== undefined && result.settled.length > 0) {
        const settledItems = result.settled;
        changeSkillListsLocally(queryClient, userId, (list) =>
          settledItems.reduce(
            (current, item) =>
              withoutSettled(current, item.skill.skillId, item.versions),
            list,
          ),
        );
      }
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
      await reread;
    },
  });
  const mutate: UseMutateFunction<
    SkillBulkSettleResult,
    Error,
    SkillBulkSettleInput
  > = (variables, options) => {
    if (
      queryClient.isMutating({
        mutationKey: skillStoreMutationKeys.anyBulkSettle(),
      }) !== 0 ||
      queryClient.isMutating({
        mutationKey: skillStoreMutationKeys.anyWrite(),
      }) !== 0
    )
      return;
    written.mutate(variables, options);
  };
  return { ...written, mutate };
}

/** Whether any single-skill or bulk skill-store write is in flight. */
export function useSkillAnyWriteOnItsWay(): boolean {
  const single =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.anyWrite() }) > 0;
  const bulk =
    useIsMutatingOf({ mutationKey: skillStoreMutationKeys.anyBulkSettle() }) >
    0;
  return single || bulk;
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
      if (skill.builtIn !== null) return [{ ...skill, waiting }];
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
  done: "Applied" | "Added",
): (answer: SkillWritten) => string | null {
  return (answer) => {
    switch (answer.outcome) {
      case "live":
        return done;
      case "live_here":
      case "waiting":
        return "Sent for approval";
      case "mode_set":
      case "adopted":
        return null;
    }
  };
}

export function appliesToFailure(name: string): string {
  return `Couldn't change where ${name} applies.`;
}

/**
 * "Applies to" sends the places the person chose on top of `base`. The server
 * resolves unopenable places against that base. History's reason uses the
 * places shown when the person opened the panel.
 */
export function appliesToWrite(
  skill: { readonly skillId: string; readonly base: string },
  appliesTo: AppliesTo,
  openedPlaces: SkillInUse["places"],
  environment: string,
): SkillWrite {
  return {
    operation: {
      kind: "place",
      skillId: skill.skillId,
      base: skill.base,
      appliesTo: appliesToWire(appliesTo),
      reason: appliesToReason(appliesTo, openedPlaces, environment),
    },
    notice: liveOrSentNotice("Applied"),
  };
}

export interface SkillAppliesToWrite {
  readonly appliesTo: AppliesTo;
  readonly base: string;
  readonly places: SkillInUse["places"];
}

/** "Applies to" on a skill with a copy in use, from its own environment. */
export function useSkillAppliesTo(
  environment: { readonly environmentId: string; readonly name: string },
  skill: { readonly skillId: string; readonly name: string },
): UseMutationResult<SkillWriteResult, Error, SkillAppliesToWrite> {
  return useSkillStoreWrite(
    environment.environmentId,
    skill.skillId,
    skillStoreMutationKeys.write(skill.skillId, "applies-to"),
    {
      failure: () => appliesToFailure(skill.name),
      prepare: (_caller, { appliesTo, base, places }: SkillAppliesToWrite) =>
        appliesToWrite(
          { skillId: skill.skillId, base },
          appliesTo,
          places,
          environment.name,
        ),
      otherSkillId: null,
      onWritten: null,
    },
  );
}

/** A skill read from what Add skill was given, and where it starts out applying. */
export interface SkillAdd {
  readonly skill: DroppedSkill;
  readonly appliesTo: AppliesTo;
}

/**
 * Add a skill by hand into `environmentId`: its first version, made by the
 * person. The answer names the new skill.
 */
export function useSkillAdd(
  environmentId: string,
): UseMutationResult<SkillWriteResult, Error, SkillAdd> {
  // A new skill has no id until the store answers, so the environment stands
  // in for it: one add at a time there.
  const adding = `add:${environmentId}`;
  return useSkillStoreWrite(
    environmentId,
    adding,
    skillStoreMutationKeys.write(adding, "add"),
    {
      failure: ({ skill }: SkillAdd) => `Couldn't add ${skill.name}.`,
      prepare: (_caller, { skill, appliesTo }: SkillAdd) => ({
        operation: {
          kind: "create",
          places: createPlaces(appliesTo, environmentId),
          files: skill.files.map((file) => ({
            path: file.path,
            content: encodeBase64(file.bytes),
          })),
          reason: "Added",
        },
        notice: liveOrSentNotice("Added"),
      }),
      otherSkillId: null,
      onWritten: null,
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
  readonly source: {
    readonly owner: string;
    readonly repo: string;
    readonly refKind: "branch" | "pinned";
    readonly ref: string;
    readonly commitSha: string;
    readonly subpath: string;
  };
  readonly skillNames: readonly string[];
  readonly appliesTo: AppliesTo;
  readonly mode: SkillMode;
}

/** Imports selected skills from a scanned GitHub repository commit. */
export function useSkillRepositoryImport(
  environmentId: string,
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
        return sendOnPress(write, "skills.repository.import", null, () =>
          importSkillRepository(
            { auth, environmentId, userId },
            {
              source: input.source,
              skillNames: input.skillNames,
              appliesTo: appliesToWire(input.appliesTo),
              mode: input.mode,
            },
          ),
        );
      }),
    onSuccess: (result) => {
      const count = result.skills.length;
      if (count === 0) {
        toast.info("All selected skills are already here.");
        return;
      }
      const anyWaiting = result.skills.some((s) => s.status === "waiting");
      if (anyWaiting) {
        toast.success("Sent for approval");
      } else {
        toast.success(
          count === 1
            ? "Imported 1 skill."
            : `Imported ${String(count)} skills.`,
        );
      }
    },
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, "Couldn't import these skills.");
    },
    onSettled: async () => {
      const isList = (query: Query): boolean =>
        isSkillListOf(userId, query.queryKey);
      await queryClient.cancelQueries({ predicate: isList });
      const changing = skillStoreQueryKeys.changing(userId, environmentId);
      await Promise.all([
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
    },
  });
}
