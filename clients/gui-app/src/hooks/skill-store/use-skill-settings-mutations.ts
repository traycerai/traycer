import { useEffect, useRef } from "react";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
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
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  skillSettingFields,
  type SkillList,
  type SkillMode,
} from "@/lib/skill-store/skill-store-answers";
import {
  checkSkillRepository,
  NewSkillsFolderRefusedError,
  stopFollowingSkillRepository,
  writeLaterTraycerSkills,
  writeNewSkillsSetting,
  writeSkillsSwitch,
  writeSkillStore,
  type NewSkillsChange,
  type SkillStoreCaller,
} from "@/lib/skill-store/skill-store-call";
import {
  formatNaturalList,
  skillModeLabel,
} from "@/lib/skill-store/skill-store-words";
import { sendEachSkillWrite } from "./send-each-skill-write";
import {
  useSkillStoreViewer,
  type SkillListAnswer,
} from "./use-skill-store-reads";
import { rereadSkillLists } from "./use-skill-store-writes";

/** The environment's settings for its skills, as the list tells them. */
type SkillSettings = Pick<
  SkillList,
  | "skillsOn"
  | "newSkillsMode"
  | "newSkillsIn"
  | "followedSkillsPropose"
  | "laterTraycerSkillsOn"
>;

/**
 * Changes one of the environment's settings for its skills, which the store
 * lets only its reviewer do. The change stays pending until the list is read
 * again. Till then its control shows what was pressed, so that a second press
 * can take the first one back, and from then on what the store holds.
 */
function useSkillSettingWrite<Change>(
  environmentId: string,
  write: {
    /** Sends the change, and answers what the store now holds. */
    readonly send: (
      caller: SkillStoreCaller,
      change: Change,
    ) => Promise<Partial<SkillSettings>>;
    /** What the app says once it is made; null where the control says enough. */
    readonly notice: (change: Change) => string | null;
    readonly failure: (change: Change) => string;
  },
): UseMutationResult<Partial<SkillSettings>, Error, Change> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const listKey = skillStoreQueryKeys.list(userId, environmentId);
  const mutationKey = skillStoreMutationKeys.settings(userId, environmentId);
  // A change outlasts its control when the person leaves the tab.
  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  return useMutation({
    mutationKey,
    // One after the other, in the order they were pressed. So no control is
    // off while another one saves, and the keyboard keeps its place.
    scope: { id: mutationKey.join(":") },
    mutationFn: async (change: Change) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      return write.send({ auth, environmentId, userId }, change);
    },
    onSuccess: (held, change) => {
      const notice = write.notice(change);
      if (notice !== null) toast.success(notice);
      // The store's answer is what it now holds, so the control follows it
      // even when the list's next read fails.
      queryClient.setQueryData<SkillListAnswer>(listKey, (list) =>
        list === undefined || list === null ? list : { ...list, ...held },
      );
    },
    onError: (error, change) => {
      // The account changed before an answer: nothing here is this person's
      // failure, and the change is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      // The field that holds the folder says it, while there is one.
      if (error instanceof NewSkillsFolderRefusedError && isMountedRef.current)
        return;
      toastFromAuthError(error, write.failure(change));
    },
    // Also after a failure: one that got no answer may still have been made.
    onSettled: () => queryClient.invalidateQueries({ queryKey: listKey }),
  });
}

/** Has agents use the environment's skills (`true`) or only Traycer's. */
export function useSkillsSwitch(environmentId: string) {
  return useSkillSettingWrite<boolean>(environmentId, {
    send: async (caller, on) => ({
      skillsOn: await writeSkillsSwitch(caller, on),
    }),
    notice: () => null,
    failure: (on) => `Couldn't turn skills ${on ? "on" : "off"}.`,
  });
}

/** Sets whether agents use a built-in skill that the app brings later at once (`true`), or it arrives off. */
export function useBuiltInSkillsChange(environmentId: string) {
  return useSkillSettingWrite<boolean>(environmentId, {
    send: async (caller, enabled) => ({
      laterTraycerSkillsOn: await writeLaterTraycerSkills(caller, enabled),
    }),
    notice: () => null,
    failure: (enabled) =>
      `Couldn't turn new built-in skills ${enabled ? "on" : "off"}.`,
  });
}

/** A change of the settings for new skills, and what the page calls the one changed and the value picked. */
export interface NewSkillsPick {
  readonly change: NewSkillsChange;
  readonly setting: string;
  readonly value: string;
}

/** Changes how new skills start and where they are made. A folder refused is left to the caller to say while it is mounted. */
export function useNewSkillsChange(environmentId: string) {
  return useSkillSettingWrite<NewSkillsPick>(environmentId, {
    send: async (caller, { change }) => {
      const held = await writeNewSkillsSetting(caller, change);
      return {
        newSkillsMode: held.mode,
        newSkillsIn: held.createdIn,
        followedSkillsPropose: held.followedSkillsPropose,
      };
    },
    notice: ({ setting, value }) => `${setting}: ${value}`,
    failure: () => "Couldn't change how new skills start.",
  });
}

/** A repository of the environment, and the name its notices give it. */
interface NamedRepository {
  readonly sourceId: string;
  readonly name: string;
}

/**
 * Checks the repository for changes now. Whatever came of it, the lists and
 * the repositories are read again: a check that failed is kept on its row.
 */
export function useSkillRepositoryCheck(
  environmentId: string,
  { sourceId, name }: NamedRepository,
): UseMutationResult<void, Error, void> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: skillStoreMutationKeys.repository(userId, sourceId),
    mutationFn: async () => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      await checkSkillRepository({ auth, environmentId, userId }, sourceId);
    },
    onSuccess: () => {
      toast.success(`Checked ${name}.`);
    },
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, `Couldn't check ${name}.`);
    },
    onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
  });
}

/** What becomes of a repository's skills once it is no longer followed: deleted, or kept here, each on a mode. */
export type StopFollowing =
  | { readonly skills: "remove" }
  | {
      readonly skills: "keep";
      /** Those that are not to start on Supervised, where the store puts all it keeps. */
      readonly modes: readonly KeptOn[];
    };

interface KeptOn {
  readonly skillId: string;
  readonly name: string;
  readonly mode: Exclude<SkillMode, "auto_update" | "supervised">;
}

/**
 * Stops following the repository, then sets the modes the kept skills go on
 * with. Once it is stopped, a mode that could not be set leaves it so, and is
 * said.
 */
export function useSkillRepositoryStop(
  environmentId: string,
  { sourceId, name }: NamedRepository,
): UseMutationResult<readonly KeptOn[], Error, StopFollowing> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation<
    readonly KeptOn[],
    Error,
    StopFollowing,
    WritePress
  >(press, {
    mutationKey: skillStoreMutationKeys.repository(userId, sourceId),
    mutationFn: (stop: StopFollowing, write: WritePress) =>
      failedOnPress(write, "skills.repository.stop", null, async () => {
        if (writePressEnded(write))
          throw pressEndedError(write, "skills.repository.stop", null, null);
        if (auth === null || userId === null) throw new Error("Sign in again.");
        const caller = { auth, environmentId, userId };
        await sendOnPress(write, "skills.repository.stop", null, () =>
          stopFollowingSkillRepository(caller, sourceId, stop.skills),
        );
        if (stop.skills === "remove") return [];
        const { done } = await sendEachSkillWrite(
          write,
          stop.modes,
          async ({ skillId, mode }, press) => {
            const result = await writeSkillStore(
              caller,
              {
                kind: "set_mode",
                skillId,
                ...skillSettingFields(mode),
                reason: `Set to ${skillModeLabel(mode)}`,
              },
              press,
            );
            if (result.kind === "stale") return "stale";
            return result.answer.outcome === "mode_set" ? "done" : "failed";
          },
        );
        return stop.modes.filter((kept) => !done.includes(kept));
      }),
    onSuccess: (notSet) => {
      if (notSet.length === 0) toast.success(`Stopped following ${name}.`);
      else
        toast.error(
          `Couldn't set the mode of ${formatNaturalList(notSet.map((kept) => kept.name))}.`,
          {
            description: `${name} is no longer followed. ${notSet.length === 1 ? "The skill is" : "These skills are"} on Supervised.`,
          },
        );
    },
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, `Couldn't stop following ${name}.`);
    },
    onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
  });
}

/** Whether a check or a stop of the repository is on its way, across a visit to another tab. */
export function useSkillRepositoryBusy(sourceId: string): boolean {
  const { userId } = useSkillStoreViewer();
  return (
    useIsMutatingOf({
      mutationKey: skillStoreMutationKeys.repository(userId, sourceId),
    }) > 0
  );
}
