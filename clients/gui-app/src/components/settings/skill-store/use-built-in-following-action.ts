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
  skillListSchema,
  type ListedSkill,
  type SkillWritten,
} from "@/lib/skill-store/skill-store-answers";
import { readSkillStore } from "@/lib/skill-store/skill-store-call";

type Action = "freeze" | "unfreeze" | "remove";
type Target = { readonly skillId: string; readonly version: string };

async function targetFor(
  caller: SkillWriteCaller,
  reviewer: boolean,
  read: () => Promise<EnvironmentBuiltInSkillsReadResponse | undefined>,
): Promise<Target | null> {
  const files = await read();
  if (files?.outcome !== "read") throw new Error();
  const adopted = await caller.write({
    kind: "adopt",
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
        action === "remove"
          ? removeFailure(input.name)
          : freezeFailure(input.name, action === "freeze"),
      prepare: (caller, action) => {
        if (input.skill !== null) {
          if (action === "freeze")
            return freezeWrite(input.skill.skillId, true);
          if (input.skill.waiting.length > 0)
            return action === "remove"
              ? null
              : freezeWrite(input.skill.skillId, false);
        }
        return targetFor(caller, input.reviewer, input.read).then((target) => {
          if (target === null) return null;
          return action === "remove"
            ? removeWrite({ skillId: target.skillId, base: target.version })
            : freezeWrite(target.skillId, action === "freeze");
        });
      },
      otherSkillId: provisionalId,
      onWritten: (action, outcome) => {
        if (action === "remove") input.onRemoved(outcome);
      },
    },
  );
  return {
    mutation,
    writing: provisionalWriting || skillWriting || mutation.isPending,
  };
}
