import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import {
  appliesToOf,
  sameAppliesTo,
  type AppliesToWire,
  type CreatedPlace,
} from "./skill-applies-to";
import {
  skillListSchema,
  skillRepositoriesSchema,
  skillVersionSchema,
  type ListedSkill,
  type SkillInUse,
  type SkillList,
  type SkillMode,
  type SkillRepository,
  type SkillWritten,
} from "./skill-store-answers";
import {
  readSkillStore,
  SkillStoreUnreachableError,
  writeSkillStore,
  writeTraycerSkillSetting,
  type SkillStoreCaller,
  type SkillStoreWriteAnswer,
} from "./skill-store-call";

/** A file as a write carries it, its bytes in base64. */
export interface SentSkillFile {
  readonly path: string;
  readonly content: string;
}

/** What a reviewer's decision leaves: a version there is, nothing, or a new skill at other places than it asks for. */
type SettledAs =
  | { readonly version: string }
  | { readonly gone: true }
  | {
      readonly gone: false;
      readonly places: readonly CreatedPlace[];
      readonly files: readonly SentSkillFile[];
    };

/** One of the store's writes, with the fixed reason it records. */
export type SkillOperation = { readonly reason: string } & (
  | {
      readonly kind: "create";
      readonly places: readonly CreatedPlace[];
      readonly files: readonly SentSkillFile[];
      readonly mode: SkillMode | null;
    }
  | ({ readonly skillId: string } & (
      | {
          readonly kind: "set_mode";
          readonly mode: SkillMode;
          readonly agentsPropose?: true;
        }
      | { readonly kind: "turn"; readonly on: boolean }
      | {
          readonly kind: "edit";
          readonly base: string;
          readonly places: null;
          readonly files: readonly SentSkillFile[];
        }
      | {
          readonly kind: "place";
          readonly base: string;
          readonly appliesTo: AppliesToWire;
        }
      | { readonly kind: "delete"; readonly base: string }
      | {
          readonly kind: "restore";
          readonly base: string;
          readonly version: string;
        }
      | {
          readonly kind: "reconcile";
          readonly base: string | null;
          readonly replaced: readonly string[];
          readonly result: SettledAs;
          readonly mode: SkillMode | null;
        }
    ))
);
export type SkillOperationOf<Kind extends SkillOperation["kind"]> = Extract<
  SkillOperation,
  { readonly kind: Kind }
>;

/** A write's answer was lost, and the store does not show without doubt that it was made. `many`: of several at once. */
export class SkillWriteUnknownError extends Error {
  constructor(many: boolean) {
    super(
      many
        ? "Some of the changes may have been made."
        : "The change may have been made.",
    );
    this.name = "SkillWriteUnknownError";
  }
}

/** The first line about a write that failed: `said`, unless nobody knows that it did. */
export function failedLine(error: Error, said: string): string {
  return error instanceof SkillWriteUnknownError
    ? "Couldn't reach Traycer."
    : said;
}

/**
 * What `write` answers. One whose answer was lost can be made all the same, or
 * be made yet, so it never counts as failed: `seen` reads the store, and what
 * that shows without doubt stands in for the answer. Null, or no answer to the
 * read either, is a {@link SkillWriteUnknownError}.
 */
export async function answerOrSeen<T>(
  write: () => Promise<T>,
  seen: () => Promise<T | null>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof SkillStoreUnreachableError)) throw error;
    const made = await seen().catch((unread: unknown) => {
      if (unread instanceof SupersededAuthEraError) throw unread;
      return null;
    });
    if (made === null) throw new SkillWriteUnknownError(false);
    return made;
  }
}

/** Of a write that the store's lists can't tell from what somebody else did at the same time. */
export function neverSeen(): Promise<null> {
  return Promise.resolve(null);
}

/** {@link writeSkillStore}, told by the list where its answer is lost ({@link answerOrSeen}). */
export function writeSkill(
  caller: SkillStoreCaller,
  operation: SkillOperation,
  press: string | null,
): Promise<SkillStoreWriteAnswer> {
  return answerOrSeen(
    () => writeSkillStore(caller, operation, press),
    async () => {
      const answer = await seenOf(caller, operation);
      return answer === null ? null : { kind: "written", answer };
    },
  );
}

/** {@link writeTraycerSkillSetting}, told by the list where its answer is lost ({@link answerOrSeen}). */
export function turnTraycerSkill(
  caller: SkillStoreCaller,
  name: string,
  on: boolean,
  press: string | null,
): Promise<true> {
  return answerOrSeen<true>(
    async () => {
      await writeTraycerSkillSetting(caller, name, on, press);
      return true;
    },
    async () => {
      const { traycerSkills } = await readList(caller);
      const skill = traycerSkills.find((each) => each.name === name);
      return skill !== undefined && (skill.off === null) === on ? true : null;
    },
  );
}

export function readList(caller: SkillStoreCaller): Promise<SkillList> {
  return readSkillStore(caller, "list", {}, skillListSchema);
}

export async function readRepositories(
  caller: SkillStoreCaller,
): Promise<readonly SkillRepository[]> {
  const { repositories } = await readSkillStore(
    caller,
    "repository/list",
    {},
    skillRepositoriesSchema,
  );
  return repositories;
}

/** The answer that `operation` would have had, where the list shows that what it asked for is so. */
async function seenOf(
  caller: SkillStoreCaller,
  operation: SkillOperation,
): Promise<SkillWritten | null> {
  // The list tells neither whose text a skill has, nor which change was decided
  // on, nor who took a skill away.
  if (
    operation.kind === "create" ||
    operation.kind === "edit" ||
    operation.kind === "reconcile" ||
    operation.kind === "delete"
  )
    return null;
  const { skillId } = operation;
  const { skills } = await readList(caller);
  const skill = skills.find((each) => each.skillId === skillId);
  if (skill === undefined) return null;
  switch (operation.kind) {
    case "set_mode": {
      const { mode, agentsPropose = false } = operation;
      return skill.mode === mode && skill.agentsPropose === agentsPropose
        ? {
            outcome: "mode_set",
            mode,
            held: [],
            released: [],
            resetFromCustomized: false,
          }
        : null;
    }
    case "turn": {
      const { on } = operation;
      return skill.inUse?.on === on ? { outcome: "turned", skillId, on } : null;
    }
    case "place":
      return liveWhere(skill, ({ places }) =>
        sameAppliesTo(appliesToOf(places), operation.appliesTo),
      );
    case "restore": {
      // Of one that was in use all along, this shows nothing.
      const { gone } = await readSkillStore(
        caller,
        "version",
        { skillId, version: operation.base },
        skillVersionSchema,
      );
      return liveWhere(skill, () => gone);
    }
  }
}

/** The answer for a skill whose shared version is in use here, and passes `isMade`. */
function liveWhere(
  { skillId, shared, inUse }: ListedSkill,
  isMade: (inUse: SkillInUse) => boolean,
): SkillWritten | null {
  return inUse !== null && inUse.version === shared && isMade(inUse)
    ? { outcome: "live", skillId, version: shared }
    : null;
}
