import {
  useQueryClient,
  type UseMutateFunction,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  pressEndedError,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import {
  skillSettingFields,
  type SkillSetting,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillStoreCaller } from "@/lib/skill-store/skill-store-call";
import {
  failedLine,
  turnTraycerSkill,
  writeSkill,
} from "@/lib/skill-store/skill-write";
import {
  DECIDES_FOR_THE_REST,
  sayChangedWhileLooking,
  skillModeLabel,
} from "@/lib/skill-store/skill-store-words";
import {
  restWords,
  sendEachSkillWrite,
  type SentEach,
} from "./send-each-skill-write";
import { useSkillStoreViewer } from "./use-skill-store-reads";
import {
  rereadSkillLists,
  skillWriteOnItsWay,
  turnOperation,
  type ChangeableSkill,
  type SkillRestore,
} from "./use-skill-store-writes";

/** One press on several skills. Traycer's own have names and no ids. */
export type SkillBulkChange =
  | {
      readonly kind: "set_mode";
      readonly setting: SkillSetting;
      readonly skillIds: readonly string[];
    }
  | {
      readonly kind: "delete";
      /** Where the skills are listed, for the notice. */
      readonly where: string;
      /** Whether an admin is only asked, for `all` of them, for `some` in whole or in part, or for `none`. */
      readonly asksAdmin: "all" | "some" | "none";
      readonly skills: readonly ChangeableSkill[];
    }
  | {
      readonly kind: "restore";
      readonly skills: readonly (SkillRestore & { readonly skillId: string })[];
    }
  | {
      readonly kind: "turn";
      readonly on: boolean;
      readonly skillIds: readonly string[];
      readonly traycers: readonly string[];
    };

interface SkillsChanged extends SentEach<string> {
  /** Of those deleted, how many are gone here and wait for an admin everywhere else. */
  readonly onlyHere: number;
  /** Of those done, how many wait for an admin as a whole. */
  readonly forApproval: number;
}

export type SkillBulkWrite = UseMutationResult<
  SkillsChanged,
  Error,
  SkillBulkChange
>;

/** Changes several skills, each with a write of its own, and reads the lists again. */
export function useSkillBulkChange(environmentId: string): SkillBulkWrite {
  const { auth, userId } = useSkillStoreViewer();
  const queryClient = useQueryClient();
  const press = useWritePress();
  const written = usePressCapturedMutation<
    SkillsChanged,
    Error,
    SkillBulkChange,
    WritePress
  >(press, {
    mutationKey: skillStoreMutationKeys.bulkWrite(environmentId),
    mutationFn: (change: SkillBulkChange, write: WritePress) =>
      failedOnPress(write, "skills.write", null, async () => {
        if (writePressEnded(write))
          throw pressEndedError(write, "skills.write", null, null);
        if (auth === null || userId === null) throw new Error("Sign in again.");
        return sendChange(write, { auth, environmentId, userId }, change);
      }),
    onSuccess: (changed, change) => {
      const total = countOf(change);
      const { done, stale, failed, firstError } = changed;
      if (done.length === total) {
        toast.success(doneWords(change, changed));
        return;
      }
      if (done.length > 0) {
        toast.info(
          `${doneWords(change, changed)} ${restSentence(change, changed, total - done.length)}`,
        );
        return;
      }
      if (failed === 0 && stale > 0) sayChangedWhileLooking();
      else {
        const error = firstError ?? new Error();
        toastFromAuthError(error, failedLine(error, failureWords(change)));
      }
    },
    onError: (error, change) => {
      if (error instanceof SupersededAuthEraError) return;
      toastFromAuthError(error, failedLine(error, failureWords(change)));
    },
    onSettled: () => rereadSkillLists(queryClient, userId, environmentId),
  });
  const mutate: UseMutateFunction<SkillsChanged, Error, SkillBulkChange> = (
    change,
    options,
  ) => {
    if (!skillWriteOnItsWay(queryClient)) written.mutate(change, options);
  };
  return { ...written, mutate };
}

async function sendChange(
  write: WritePress,
  caller: SkillStoreCaller,
  change: SkillBulkChange,
): Promise<SkillsChanged> {
  switch (change.kind) {
    case "set_mode": {
      const { setting } = change;
      const sent = await sendEachSkillWrite(
        write,
        change.skillIds,
        async (skillId, press) => {
          const result = await writeSkill(
            caller,
            {
              kind: "set_mode",
              skillId,
              ...skillSettingFields(setting),
              reason: `Set to ${skillModeLabel(setting)}`,
            },
            press,
          );
          if (result.kind === "stale") return "stale";
          return result.answer.outcome === "mode_set" ? "done" : "failed";
        },
      );
      return { ...sent, onlyHere: 0, forApproval: 0 };
    }
    case "delete": {
      let onlyHere = 0;
      let forApproval = 0;
      const { done, ...rest } = await sendEachSkillWrite(
        write,
        change.skills,
        async ({ skillId, base }, press) => {
          const result = await writeSkill(
            caller,
            { kind: "delete", skillId, base, reason: "Deleted" },
            press,
          );
          if (result.kind === "stale") return "stale";
          const { outcome } = result.answer;
          if (outcome === "live_here") onlyHere += 1;
          else if (outcome === "waiting") forApproval += 1;
          else if (outcome !== "live") return "failed";
          return "done";
        },
      );
      return {
        ...rest,
        done: done.map(({ skillId }) => skillId),
        onlyHere,
        forApproval,
      };
    }
    case "restore": {
      const { done, ...rest } = await sendEachSkillWrite(
        write,
        change.skills,
        async ({ skillId, base, version }, press) => {
          const result = await writeSkill(
            caller,
            { kind: "restore", skillId, base, version, reason: "Restored" },
            press,
          );
          if (result.kind === "stale") return "stale";
          return result.answer.outcome === "live" ? "done" : "failed";
        },
      );
      return {
        ...rest,
        done: done.map(({ skillId }) => skillId),
        onlyHere: 0,
        forApproval: 0,
      };
    }
    case "turn": {
      const { done, ...rest } = await sendEachSkillWrite(
        write,
        [
          ...change.skillIds.map((id) => ({ id, traycers: false })),
          ...change.traycers.map((id) => ({ id, traycers: true })),
        ],
        async ({ id, traycers }, press) => {
          if (traycers) {
            await turnTraycerSkill(caller, id, change.on, press);
            return "done";
          }
          const result = await writeSkill(
            caller,
            turnOperation(id, change.on),
            press,
          );
          if (result.kind === "stale") return "stale";
          return result.answer.outcome === "turned" ? "done" : "failed";
        },
      );
      return {
        ...rest,
        done: done.map(({ id }) => id),
        onlyHere: 0,
        forApproval: 0,
      };
    }
  }
}

export function countOf(change: SkillBulkChange): number {
  switch (change.kind) {
    case "set_mode":
      return change.skillIds.length;
    case "delete":
    case "restore":
      return change.skills.length;
    case "turn":
      return change.skillIds.length + change.traycers.length;
  }
}

function skillsWord(count: number): string {
  return count === 1 ? "1 skill" : `${String(count)} skills`;
}

function doneWords(
  change: SkillBulkChange,
  { done, onlyHere, forApproval }: SkillsChanged,
): string {
  const skills = skillsWord(done.length);
  switch (change.kind) {
    case "set_mode":
      return `Set ${skills} to ${skillModeLabel(change.setting)}.`;
    case "delete": {
      const gone = done.length - forApproval;
      if (gone === 0) return `Asked an admin or editor to delete ${skills}.`;
      return [
        `Deleted ${skillsWord(gone)}${onlyIn(change.where, onlyHere, gone)}.`,
        ...(onlyHere === 0 ? [] : [DECIDES_FOR_THE_REST]),
        ...(forApproval === 0
          ? []
          : [
              `${String(forApproval)} ${forApproval === 1 ? "waits" : "wait"} for an admin or editor.`,
            ]),
      ].join(" ");
    }
    case "restore":
      return `Restored ${skills}.`;
    case "turn":
      return `Turned ${change.on ? "on" : "off"} ${skills}.`;
  }
}

/** That some of the deleted ones are gone only where they were listed; empty where all are gone everywhere. */
function onlyIn(where: string, onlyHere: number, gone: number): string {
  if (onlyHere === 0) return "";
  return onlyHere === gone
    ? ` in ${where}`
    : `, ${String(onlyHere)} of them only in ${where}`;
}

/** Of the `count` that are not known to be done. */
function restSentence(
  change: SkillBulkChange,
  changed: SkillsChanged,
  count: number,
): string {
  const may = restWords(changed, askedWords(change));
  if (may === null)
    return `${String(count)} changed meanwhile or couldn't be saved.`;
  if (change.kind !== "delete" || change.asksAdmin === "none")
    return `${String(count)} ${may}.`;
  const what = change.asksAdmin === "all" ? "request" : "change";
  return count === 1
    ? `The other ${what} ${may}.`
    : `The other ${String(count)} ${what}s ${may}.`;
}

/** By whether an admin was only asked: a request is sent, and of some of each only that the change may be made is true. */
const DELETION_MAY_BE = { all: "sent", some: "made", none: "deleted" } as const;

/** What a lost answer may have done, of one skill: "may have been turned off". */
function askedWords(change: SkillBulkChange): string {
  switch (change.kind) {
    case "set_mode":
      return `set to ${skillModeLabel(change.setting)}`;
    case "delete":
      return DELETION_MAY_BE[change.asksAdmin];
    case "restore":
      return "restored";
    case "turn":
      return `turned ${change.on ? "on" : "off"}`;
  }
}

function failureWords(change: SkillBulkChange): string {
  switch (change.kind) {
    case "set_mode":
      return "Couldn't set the mode of these skills.";
    case "delete":
      return "Couldn't delete these skills.";
    case "restore":
      return "Couldn't restore these skills.";
    case "turn":
      return `Couldn't turn these skills ${change.on ? "on" : "off"}.`;
  }
}
