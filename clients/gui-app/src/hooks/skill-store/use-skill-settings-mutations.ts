import { useEffect, useRef } from "react";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import {
  checkSkillRepository,
  NewSkillsFolderRefusedError,
  stopFollowingSkillRepository,
  writeLaterTraycerSkills,
  writeNewSkillsSetting,
  writeSkillsSwitch,
  type NewSkillsChange,
  type SkillsOfStopped,
  type SkillStoreCaller,
} from "@/lib/skill-store/skill-store-call";
import {
  useSkillStoreViewer,
  type SkillListAnswer,
} from "./use-skill-store-reads";
import { rereadAfterRepositoryWrite } from "./use-skill-store-writes";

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

/** Turns the environment's skills on (`true`) or off. */
export function useSkillsSwitch(environmentId: string) {
  return useSkillSettingWrite<boolean>(environmentId, {
    send: async (caller, on) => ({
      skillsOn: await writeSkillsSwitch(caller, on),
    }),
    notice: () => null,
    failure: (on) => `Couldn't turn skills ${on ? "on" : "off"}.`,
  });
}

/** Sets whether a skill Traycer adds later arrives on (`true`) or off. */
export function useLaterTraycerSkillsChange(environmentId: string) {
  return useSkillSettingWrite<boolean>(environmentId, {
    send: async (caller, enabled) => ({
      laterTraycerSkillsOn: await writeLaterTraycerSkills(caller, enabled),
    }),
    notice: () => null,
    failure: () => "Couldn't change what happens when Traycer adds a skill.",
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
 * Asks something of one repository. Whatever came of it, the lists, Deleted
 * and the repositories are read again: a check that failed is kept on its row.
 */
function useSkillRepositoryWrite<Variables>(
  environmentId: string,
  { sourceId }: NamedRepository,
  write: {
    readonly send: (
      caller: SkillStoreCaller,
      variables: Variables,
    ) => Promise<void>;
    readonly notice: string;
    readonly failure: string;
  },
): UseMutationResult<void, Error, Variables> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: skillStoreMutationKeys.repository(userId, sourceId),
    mutationFn: async (variables: Variables) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      await write.send({ auth, environmentId, userId }, variables);
    },
    onSuccess: () => {
      toast.success(write.notice);
    },
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, write.failure);
    },
    onSettled: () =>
      rereadAfterRepositoryWrite(queryClient, userId, environmentId),
  });
}

/** Checks the repository for changes now. */
export function useSkillRepositoryCheck(
  environmentId: string,
  repository: NamedRepository,
) {
  return useSkillRepositoryWrite<void>(environmentId, repository, {
    send: (caller) => checkSkillRepository(caller, repository.sourceId),
    notice: `Checked ${repository.name}.`,
    failure: `Couldn't check ${repository.name}.`,
  });
}

/** Stops following the repository, and keeps its skills here or removes them. */
export function useSkillRepositoryStop(
  environmentId: string,
  repository: NamedRepository,
) {
  return useSkillRepositoryWrite<SkillsOfStopped>(environmentId, repository, {
    send: (caller, skills) =>
      stopFollowingSkillRepository(caller, repository.sourceId, skills),
    notice: `Stopped following ${repository.name}.`,
    failure: `Couldn't stop following ${repository.name}.`,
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
