import type { UseMutationResult } from "@tanstack/react-query";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  freezeWrite,
  freezeFailure,
  removeFailure,
  removeWrite,
  useSkillStoreWrite,
  useSkillWriteOnItsWay,
  type SkillWriteCaller,
  type SkillWriteResult,
} from "@/hooks/skill-store/use-skill-store-writes";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import {
  builtInIdOf,
  skillListSchema,
  type ListedSkill,
  type SkillList,
  type SkillWritten,
} from "@/lib/skill-store/skill-store-answers";
import {
  readSkillStore,
  SkillStoreNotAdmittedError,
} from "@/lib/skill-store/skill-store-call";

type Action =
  | { readonly kind: "freeze" | "unfreeze" }
  | {
      readonly kind: "remove";
      readonly base: string | null;
      readonly onFailed: () => void;
    };
type Target = { readonly skillId: string; readonly version: string };

async function readForRemoval(
  caller: SkillWriteCaller,
): Promise<SkillList | null> {
  try {
    return await readSkillStore(caller, "list", {}, skillListSchema);
  } catch (error) {
    if (error instanceof SkillStoreNotAdmittedError) return null;
    throw error;
  }
}

async function targetFor(
  caller: SkillWriteCaller,
  reviewer: boolean,
  read: () => Promise<EnvironmentBuiltInSkillsReadResponse | undefined>,
  nameToRemove: string | null,
): Promise<Target | null> {
  const files = await read();
  if (files?.outcome !== "read") throw new Error();
  if (nameToRemove !== null) {
    const fresh = await readForRemoval(caller);
    if (
      fresh === null ||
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
  readonly environmentId: string;
  readonly name: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly onRemoved: (outcome: SkillWritten["outcome"]) => void;
  readonly read: () => Promise<
    EnvironmentBuiltInSkillsReadResponse | undefined
  >;
}): {
  readonly mutation: UseMutationResult<SkillWriteResult, Error, Action>;
  readonly writing: boolean;
} {
  const provisionalId = `built-in:${input.environmentId}:${input.name}`;
  const skillId = input.skill?.skillId ?? provisionalId;
  const provisionalWriting = useSkillWriteOnItsWay(provisionalId);
  const skillWriting = useSkillWriteOnItsWay(skillId);
  const mutation = useSkillStoreWrite(
    input.environmentId,
    skillId,
    skillStoreMutationKeys.write(skillId, "first-action"),
    {
      failure: (action: Action) =>
        action.kind === "remove"
          ? removeFailure(input.name)
          : freezeFailure(input.name, action.kind === "freeze"),
      prepare: (caller, action) => {
        const skill = input.skill;
        if (skill !== null) {
          if (action.kind === "remove") {
            const { base } = action;
            if (base === null || skill.waiting.length > 0) return null;
            return readForRemoval(caller).then((list) => {
              const current = list?.skills.find(
                (entry) => entry.skillId === skill.skillId,
              );
              if (
                current === undefined ||
                current.shared !== base ||
                current.inUse !== null ||
                current.waiting.length > 0
              )
                return null;
              return removeWrite({ skillId: skill.skillId, base });
            });
          }
          if (action.kind === "freeze" || skill.waiting.length > 0)
            return freezeWrite(skill.skillId, action.kind === "freeze");
        }
        if (action.kind === "remove" && action.base !== null) return null;
        return targetFor(
          caller,
          input.reviewer,
          input.read,
          action.kind === "remove" ? input.name : null,
        ).then((target) => {
          if (target === null) return null;
          return action.kind === "remove"
            ? removeWrite({ skillId: target.skillId, base: target.version })
            : freezeWrite(target.skillId, action.kind === "freeze");
        });
      },
      otherSkillId: provisionalId,
      onWritten: (action, outcome) => {
        if (action.kind === "remove") input.onRemoved(outcome);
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
