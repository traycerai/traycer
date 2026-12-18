import type { UseMutationResult } from "@tanstack/react-query";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  appliesToFailure,
  appliesToWrite,
  removeFailure,
  removeWrite,
  setModeFailure,
  setModeWrite,
  useSkillStoreWrite,
  useSkillWriteOnItsWay,
  type SkillWriteCaller,
  type SkillWriteResult,
} from "@/hooks/skill-store/use-skill-store-writes";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import type { AppliesTo } from "@/lib/skill-store/skill-applies-to";
import {
  builtInIdOf,
  skillListSchema,
  type ListedSkill,
  type SkillInUse,
  type SkillMode,
  type SkillWritten,
} from "@/lib/skill-store/skill-store-answers";
import { readSkillStore } from "@/lib/skill-store/skill-store-call";

/**
 * What a press asks of the built-in. Remove and Applies to change it, each on
 * `base`, the copy's shared version when the person chose, null when it had
 * no copy then.
 */
type Action =
  | { readonly kind: "set-mode"; readonly mode: SkillMode }
  | {
      readonly kind: "remove";
      readonly base: string | null;
      readonly onRemoved: (outcome: SkillWritten["outcome"]) => void;
      readonly onFailed: () => void;
    }
  | {
      readonly kind: "applies-to";
      readonly appliesTo: AppliesTo;
      readonly base: string | null;
      readonly places: SkillInUse["places"];
    };
type Target = { readonly skillId: string; readonly version: string };

/** Remove or a change of place: what changes the built-in itself. */
type Change = Extract<Action, { readonly kind: "remove" | "applies-to" }>;

/** The write a change makes on `target`, worded for `environment`. */
function changeWrite(
  change: Change,
  target: { readonly skillId: string; readonly base: string },
  environment: string,
) {
  return change.kind === "remove"
    ? removeWrite(target)
    : appliesToWrite(target, change.appliesTo, change.places, environment);
}

async function targetFor(
  caller: SkillWriteCaller,
  reviewer: boolean,
  read: () => Promise<EnvironmentBuiltInSkillsReadResponse | undefined>,
  /** Set for a change chosen while the built-in had no copy: a copy made since makes it stale. */
  uncopiedName: string | null,
  fallbackToExisting: boolean,
): Promise<Target | "fallback" | null> {
  const files = await read();
  if (files?.outcome !== "read") {
    if (fallbackToExisting) return "fallback";
    throw new Error();
  }
  if (uncopiedName !== null) {
    const fresh = await readSkillStore(caller, "list", {}, skillListSchema);
    if (
      fresh.skills.some(
        (skill) =>
          skill.builtIn !== null && builtInIdOf(skill.builtIn) === files.id,
      )
    )
      return null;
  }
  const adopted = await caller.write({
    kind: "adopt",
    builtInId: files.id,
    release: files.release,
    files: files.files,
  });
  if (adopted.kind === "stale") return null;
  if (adopted.answer.outcome !== "adopted") throw new Error();
  const adoptedCopy = adopted.answer;
  const list = await readSkillStore(caller, "list", {}, skillListSchema);
  const current = list.skills.find(
    (entry) => entry.skillId === adoptedCopy.skillId,
  );
  if (
    current === undefined ||
    current.inUse !== null ||
    current.waiting.length > 0 ||
    (reviewer && current.shared !== adoptedCopy.version)
  )
    return null;
  return adoptedCopy;
}

export function useBuiltInFollowingAction(input: {
  readonly environment: {
    readonly environmentId: string;
    readonly name: string;
  };
  readonly name: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly read: () => Promise<
    EnvironmentBuiltInSkillsReadResponse | undefined
  >;
}): {
  readonly mutation: UseMutationResult<SkillWriteResult, Error, Action>;
  readonly writing: boolean;
} {
  const { environmentId } = input.environment;
  const provisionalId = `built-in:${environmentId}:${input.name}`;
  const skillId = input.skill?.skillId ?? provisionalId;
  const provisionalWriting = useSkillWriteOnItsWay(provisionalId);
  const skillWriting = useSkillWriteOnItsWay(skillId);
  const mutation = useSkillStoreWrite(
    environmentId,
    skillId,
    skillStoreMutationKeys.write(skillId, "first-action"),
    {
      failure: (action: Action) => {
        if (action.kind === "remove") return removeFailure(input.name);
        if (action.kind === "applies-to") return appliesToFailure(input.name);
        return setModeFailure(input.name);
      },
      prepare: (caller, action) => {
        const skill = input.skill;
        if (action.kind === "remove" || action.kind === "applies-to") {
          const change = action;
          const environmentName = input.environment.name;
          if (skill !== null) {
            const { base } = change;
            if (base === null) return null;
            const target = { skillId: skill.skillId, base };
            if (change.kind === "applies-to")
              return changeWrite(change, target, environmentName);
            // A frozen copy's waiting changes can arrive without moving the
            // base that Delete checks.
            return readSkillStore(caller, "list", {}, skillListSchema).then(
              (list) => {
                const current = list.skills.find(
                  (entry) => entry.skillId === target.skillId,
                );
                if (
                  current === undefined ||
                  current.shared !== base ||
                  current.inUse !== null ||
                  current.waiting.length > 0
                )
                  return null;
                return removeWrite(target);
              },
            );
          }
          if (change.base !== null) return null;
          return targetFor(
            caller,
            input.reviewer,
            input.read,
            input.name,
            false,
          ).then((target) =>
            target === null || target === "fallback"
              ? null
              : changeWrite(
                  change,
                  { skillId: target.skillId, base: target.version },
                  environmentName,
                ),
          );
        }
        if (
          skill !== null &&
          (action.mode === "follows" || skill.waiting.length > 0)
        )
          return setModeWrite(skill.skillId, action.mode, "Traycer");
        return targetFor(
          caller,
          input.reviewer,
          input.read,
          null,
          skill !== null,
        ).then((target) => {
          if (target === "fallback" && skill !== null)
            return setModeWrite(skill.skillId, action.mode, "Traycer");
          return target === null || target === "fallback"
            ? null
            : setModeWrite(target.skillId, action.mode, "Traycer");
        });
      },
      otherSkillId: provisionalId,
      onWritten: (action, answer) => {
        if (action.kind === "remove") action.onRemoved(answer.outcome);
      },
      onFailed: (action) => {
        if (action.kind === "remove") action.onFailed();
      },
    },
  );
  return {
    mutation,
    writing: provisionalWriting || skillWriting || mutation.isPending,
  };
}
