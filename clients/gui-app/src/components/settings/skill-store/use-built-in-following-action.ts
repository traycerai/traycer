import {
  useQueryClient,
  type UseMutateFunction,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { EnvironmentBuiltInSkillsReadResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { toast } from "sonner";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useSkillStoreViewer } from "@/hooks/skill-store/use-skill-store-reads";
import {
  frozenNotice,
  unfrozenNotice,
  type SkillWriteResult,
} from "@/hooks/skill-store/use-skill-store-writes";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  skillListSchema,
  type ListedSkill,
  type SkillWritten,
} from "@/lib/skill-store/skill-store-answers";
import {
  readSkillStore,
  writeSkillStore,
  type SkillStoreCaller,
} from "@/lib/skill-store/skill-store-call";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";

type Action = "freeze" | "unfreeze" | "remove";
type Target = { readonly skillId: string; readonly version: string };

async function targetFor(
  caller: SkillStoreCaller,
  skill: ListedSkill | null,
  reviewer: boolean,
  read: () => Promise<EnvironmentBuiltInSkillsReadResponse | undefined>,
): Promise<Target | null> {
  if (skill !== null && skill.waiting.length > 0 && skill.shared !== null)
    return { skillId: skill.skillId, version: skill.shared };
  const files = await read();
  if (files?.outcome !== "read") throw new Error();
  const adopted = await writeSkillStore(caller, {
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

function actionNotice(action: Action, answer: SkillWritten): string | null {
  if (action === "freeze") return frozenNotice(answer);
  if (action === "unfreeze") return unfrozenNotice(answer);
  if (answer.outcome === "waiting") return "Sent for approval";
  if (answer.outcome === "live" || answer.outcome === "live_here")
    return "Removed";
  return null;
}

async function writeAction(
  caller: SkillStoreCaller,
  action: Action,
  input: {
    readonly skill: ListedSkill | null;
    readonly reviewer: boolean;
    readonly read: () => Promise<
      EnvironmentBuiltInSkillsReadResponse | undefined
    >;
  },
): Promise<SkillWriteResult> {
  if (
    action === "remove" &&
    input.skill !== null &&
    input.skill.waiting.length > 0
  )
    return { kind: "stale" };
  const target = await targetFor(
    caller,
    input.skill,
    input.reviewer,
    input.read,
  );
  if (target === null) return { kind: "stale" };
  const operation =
    action === "remove"
      ? {
          kind: "delete",
          skillId: target.skillId,
          base: target.version,
          reason: "Removed",
        }
      : {
          kind: "freeze",
          skillId: target.skillId,
          frozen: action === "freeze",
          reason: action === "freeze" ? "Frozen" : "Unfrozen",
        };
  const result = await writeSkillStore(caller, operation);
  if (result.kind === "stale") return result;
  const notice = actionNotice(action, result.answer);
  if (notice === null) throw new Error();
  return { kind: "written", notice };
}

export function useBuiltInFollowingAction(input: {
  readonly environmentId: string;
  readonly name: string;
  readonly skill: ListedSkill | null;
  readonly reviewer: boolean;
  readonly read: () => Promise<
    EnvironmentBuiltInSkillsReadResponse | undefined
  >;
}): UseMutationResult<SkillWriteResult, Error, Action> {
  const viewer = useSkillStoreViewer();
  const queries = useQueryClient();
  const press = useWritePress();
  const provisionalId = `built-in:${input.environmentId}:${input.name}`;
  const skillId = input.skill?.skillId ?? provisionalId;
  const mutation = usePressCapturedMutation<
    SkillWriteResult,
    Error,
    Action,
    WritePress
  >(press, {
    mutationKey: skillStoreMutationKeys.write(skillId, "first-action"),
    mutationFn: (action, write) =>
      onWritePress(write, "skills.write", null, () => {
        if (viewer.auth === null || viewer.userId === null)
          throw new Error("Sign in again.");
        return writeAction(
          {
            auth: viewer.auth,
            userId: viewer.userId,
            environmentId: input.environmentId,
          },
          action,
          input,
        );
      }),
    onSuccess: (result) => {
      if (result.kind === "stale") {
        sayChangedWhileLooking();
      } else {
        toast.success(result.notice);
      }
    },
    onError: (error, action) => {
      if (!(error instanceof SupersededAuthEraError))
        toastFromAuthError(error, `Couldn't ${action} ${input.name}.`);
    },
    onSettled: () =>
      queries.invalidateQueries({
        queryKey: skillStoreQueryKeys.changing(
          viewer.userId,
          input.environmentId,
        ),
      }),
  });
  const mutate: UseMutateFunction<SkillWriteResult, Error, Action> = (
    action,
    options,
  ) => {
    if (
      queries.isMutating({
        mutationKey: skillStoreMutationKeys.onSkill(skillId),
      }) === 0 &&
      queries.isMutating({
        mutationKey: skillStoreMutationKeys.onSkill(provisionalId),
      }) === 0
    )
      mutation.mutate(action, options);
  };
  return { ...mutation, mutate };
}
