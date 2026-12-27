import {
  useMutation,
  useQueryClient,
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
import { skillStoreMutationKeys, skillStoreQueryKeys } from "@/lib/query-keys";
import {
  appliesToOf,
  appliesToWire,
  placesAfter,
  sameAppliesTo,
  type AppliesTo,
} from "@/lib/skill-store/skill-applies-to";
import type {
  SkillList,
  SkillRepository,
  SkillRepositoryChecked,
} from "@/lib/skill-store/skill-store-answers";
import {
  checkSkillRepository,
  NewSkillsFolderRefusedError,
  stopFollowingSkillRepository,
  writeSkillSetting,
  type SkillSettingChange,
  type SkillsOfStopped,
} from "@/lib/skill-store/skill-store-call";
import {
  answerOrSeen,
  failedLine,
  readList,
  readRepositories,
} from "@/lib/skill-store/skill-write";
import {
  useSkillStoreViewer,
  type SkillListAnswer,
} from "./use-skill-store-reads";
import { changeAndReread, rereadSkillLists } from "./use-skill-store-writes";

/** What the store held of the environment's settings when it was last read. */
interface SettingsHeld {
  /** Null while it is not read. */
  readonly list: SkillList | null;
  readonly repositories: readonly SkillRepository[] | null;
}

/**
 * Sets one of the environment's settings for its skills, which the store lets
 * only its reviewer do. It stays pending until the lists are read again. Till
 * then its control shows what was picked, and from then on what the store
 * holds.
 */
function useSkillSettingWrite<Picked>(
  environmentId: string,
  write: {
    /** What the pick changes, in order. All of it is one press. */
    readonly changes: (
      picked: Picked,
      held: SettingsHeld,
    ) => readonly SkillSettingChange[];
    /** The settings once it is made, which show where they can't be read again. */
    readonly leaves: (picked: Picked, held: SettingsHeld) => SettingsHeld;
    readonly failure: (picked: Picked) => string;
    /** The window that asked for the folder is there to say that it is refused. */
    readonly saysRefusal?: () => boolean;
  },
): UseMutationResult<void, Error, Picked> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const mutationKey = skillStoreMutationKeys.settings(userId, environmentId);
  const listKey = skillStoreQueryKeys.list(userId, environmentId);
  const repositoriesKey = skillStoreQueryKeys.repositories(
    userId,
    environmentId,
  );
  const held = (): SettingsHeld => ({
    list: queryClient.getQueryData<SkillListAnswer>(listKey) ?? null,
    repositories:
      queryClient.getQueryData<readonly SkillRepository[]>(repositoriesKey) ??
      null,
  });
  return useMutation({
    mutationKey,
    // One after the other, in the order they were pressed. So no control is
    // off while another one saves, and the keyboard keeps its place.
    scope: { id: mutationKey.join(":") },
    mutationFn: async (picked: Picked) => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      const press = crypto.randomUUID();
      const caller = { auth, environmentId, userId };
      for (const change of write.changes(picked, held()))
        await answerOrSeen(
          async () => {
            await writeSkillSetting(caller, press, change);
            return true;
          },
          async () => {
            const [list, repositories] = await Promise.all([
              readList(caller),
              readRepositories(caller),
            ]);
            return isHeld(change, { list, repositories }) ? true : null;
          },
        );
    },
    onError: (error, picked) => {
      // The account changed before an answer: nothing here is this person's
      // failure, and the change is not sent again.
      if (error instanceof SupersededAuthEraError) return;
      if (
        error instanceof NewSkillsFolderRefusedError &&
        write.saysRefusal?.() === true
      )
        return;
      toastFromAuthError(error, failedLine(error, write.failure(picked)));
    },
    // Also after a failure: one of several changes may have been made.
    onSettled: async (_done, error, picked) => {
      const { reread } = await changeAndReread(
        queryClient,
        userId,
        environmentId,
        () => {
          if (error !== null) return;
          const { list, repositories } = write.leaves(picked, held());
          if (list !== null)
            queryClient.setQueryData<SkillListAnswer>(listKey, list);
          if (repositories !== null)
            queryClient.setQueryData<readonly SkillRepository[]>(
              repositoriesKey,
              repositories,
            );
        },
      );
      await reread;
    },
  });
}

function isHeld(change: SkillSettingChange, held: SettingsHeld): boolean {
  const { list } = held;
  if (list === null) return false;
  switch (change.setting) {
    case "agents_change_skills":
      return list.agentsChangeSkills === change.on;
    case "later_traycer_skills":
      return list.laterTraycerSkillsOn === change.on;
    case "new_skills": {
      const { start } = change;
      const { newSkillsIn, newSkillsMode } = list;
      return start.as === "pull_request"
        ? newSkillsIn?.sourceId === start.sourceId &&
            newSkillsIn.folder === start.folder
        : newSkillsIn === null && newSkillsMode === start.as;
    }
    case "later_repository_skills": {
      const { to } = change;
      const follow = followHeld(held, change.sourceId);
      if (follow === null) return false;
      switch (to.set) {
        case "on":
          return follow.laterOn === to.on;
        case "agents_propose":
          return follow.agentsPropose === to.agentsPropose;
        case "applies_to":
          return sameAppliesTo(appliesToOf(follow.places), to.appliesTo);
      }
    }
  }
}

function withList(
  held: SettingsHeld,
  change: Partial<SkillList>,
): SettingsHeld {
  return {
    ...held,
    list: held.list === null ? null : { ...held.list, ...change },
  };
}

/** Lets agents add and edit skills (`true`), or only use them. */
export function useSkillsSwitch(environmentId: string) {
  return useSkillSettingWrite<boolean>(environmentId, {
    changes: (on) => [{ setting: "agents_change_skills", on }],
    leaves: (on, held) => withList(held, { agentsChangeSkills: on }),
    failure: (on) =>
      on
        ? "Couldn't let agents add and edit skills."
        : "Couldn't stop agents from adding and editing skills.",
  });
}

const NEW_SKILLS_FAILED = "Couldn't change how new skills start.";

/** How a skill starts that is created here: on a mode, or as a pull request in a followed repository. */
export type NewSkillsStart = Extract<
  SkillSettingChange,
  { readonly setting: "new_skills" }
>["start"];

/** Sets how a skill starts that is created here. `saysRefusal`: whether the caller is there to say that the folder is refused. */
export function useNewSkillsStartChange(
  environmentId: string,
  saysRefusal: () => boolean,
) {
  return useSkillSettingWrite<NewSkillsStart>(environmentId, {
    changes: (start) => [{ setting: "new_skills", start }],
    leaves: (start, held) =>
      withList(
        held,
        start.as === "pull_request"
          ? { newSkillsIn: { sourceId: start.sourceId, folder: start.folder } }
          : { newSkillsIn: null, newSkillsMode: start.as },
      ),
    failure: () => NEW_SKILLS_FAILED,
    saysRefusal,
  });
}

/** Sets whether a skill that Traycer adds later comes in on. */
export function useLaterTraycerSkillsChange(environmentId: string) {
  return useSkillSettingWrite<boolean>(environmentId, {
    changes: (on) => [{ setting: "later_traycer_skills", on }],
    leaves: (on, held) => withList(held, { laterTraycerSkillsOn: on }),
    failure: () => NEW_SKILLS_FAILED,
  });
}

/** How a skill starts that a followed repository adds later. */
export type LaterSkillsStart = "auto_update" | "auto_update_proposing" | "off";

type Follow = NonNullable<SkillRepository["follow"]>;

export function laterSkillsStart({
  laterOn,
  agentsPropose,
}: Follow): LaterSkillsStart {
  if (!laterOn) return "off";
  return agentsPropose ? "auto_update_proposing" : "auto_update";
}

function followHeld(
  { repositories }: SettingsHeld,
  sourceId: string,
): Follow | null {
  return (
    repositories?.find((repository) => repository.sourceId === sourceId)
      ?.follow ?? null
  );
}

function withFollow(
  held: SettingsHeld,
  sourceId: string,
  change: (follow: Follow) => Partial<Follow>,
): SettingsHeld {
  if (held.repositories === null) return held;
  return {
    ...held,
    repositories: held.repositories.map((repository) =>
      repository.sourceId === sourceId && repository.follow !== null
        ? {
            ...repository,
            follow: { ...repository.follow, ...change(repository.follow) },
          }
        : repository,
    ),
  };
}

/** Sets how a skill starts that the followed repository adds later. */
export function useLaterRepositorySkillsChange(
  environmentId: string,
  sourceId: string,
) {
  return useSkillSettingWrite<LaterSkillsStart>(environmentId, {
    changes: (start, held) => {
      const turned = laterRepositorySkills(sourceId, {
        set: "on",
        on: start !== "off",
      });
      // Off says nothing of the mode, which stays as it was for when they are on.
      if (start === "off") return [turned];
      const mode = laterRepositorySkills(sourceId, {
        set: "agents_propose",
        agentsPropose: start === "auto_update_proposing",
      });
      // Those that are on are not turned on again: another admin may have turned them off since.
      return followHeld(held, sourceId)?.laterOn === true
        ? [mode]
        : [mode, turned];
    },
    leaves: (start, held) =>
      withFollow(held, sourceId, () =>
        start === "off"
          ? { laterOn: false }
          : {
              laterOn: true,
              agentsPropose: start === "auto_update_proposing",
            },
      ),
    failure: () => NEW_SKILLS_FAILED,
  });
}

/** Sets who gets a skill that the followed repository adds later. */
export function useLaterRepositorySkillsAppliesToChange(
  environmentId: string,
  sourceId: string,
) {
  return useSkillSettingWrite<AppliesTo>(environmentId, {
    changes: (appliesTo) => [
      laterRepositorySkills(sourceId, {
        set: "applies_to",
        appliesTo: appliesToWire(appliesTo),
      }),
    ],
    leaves: (appliesTo, held) =>
      withFollow(held, sourceId, ({ places }) => ({
        places: placesAfter(appliesTo, places),
      })),
    failure: () => "Couldn't change who gets new skills.",
  });
}

type LaterRepositorySkills = Extract<
  SkillSettingChange,
  { readonly setting: "later_repository_skills" }
>;

function laterRepositorySkills(
  sourceId: string,
  to: LaterRepositorySkills["to"],
): LaterRepositorySkills {
  return { setting: "later_repository_skills", sourceId, to };
}

/** A repository of the environment, and the name its notices give it. */
interface NamedRepository {
  readonly sourceId: string;
  readonly name: string;
}

/**
 * Checks the repository for changes now, and answers what came, for its row to
 * say. Whatever came of it, the lists and the repositories are read again: a
 * check that failed is kept on the row.
 */
export function useSkillRepositoryCheck(
  environmentId: string,
  { sourceId, name }: NamedRepository,
): UseMutationResult<SkillRepositoryChecked, Error, void> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: skillStoreMutationKeys.repository(userId, sourceId),
    mutationFn: () => {
      if (auth === null || userId === null) throw new Error("Sign in again.");
      return checkSkillRepository({ auth, environmentId, userId }, sourceId);
    },
    onError: (error) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, `Couldn't check ${name}.`);
    },
    onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
  });
}

/** Stops following the repository. Its skills are kept, in one step, or deleted. */
export function useSkillRepositoryStop(
  environmentId: string,
  { sourceId, name }: NamedRepository,
): UseMutationResult<void, Error, SkillsOfStopped> {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<void, Error, SkillsOfStopped, WritePress>(
    useWritePress(),
    {
      mutationKey: skillStoreMutationKeys.repository(userId, sourceId),
      mutationFn: (skills: SkillsOfStopped, write: WritePress) => {
        if (auth === null || userId === null) throw new Error("Sign in again.");
        const caller = { auth, environmentId, userId };
        return onWritePress(write, "skills.repository.stop", null, async () => {
          await answerOrSeen(
            async () => {
              await stopFollowingSkillRepository(caller, sourceId, skills);
              return true;
            },
            async () =>
              (await readRepositories(caller)).some(
                (each) => each.sourceId === sourceId && each.follow !== null,
              )
                ? null
                : true,
          );
        });
      },
      onSuccess: () => {
        toast.success(`Stopped following ${name}.`);
      },
      onError: (error) => {
        if (error instanceof SupersededAuthEraError) return;
        toastFromAuthError(
          error,
          failedLine(error, `Couldn't stop following ${name}.`),
        );
      },
      onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
    },
  );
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
