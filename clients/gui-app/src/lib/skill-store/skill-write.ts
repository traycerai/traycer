import { decodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import {
  appliesToOf,
  appliesToWire,
  isOpenable,
  onlyOf,
  type AppliesToWire,
  type CreatedPlace,
} from "./skill-applies-to";
import { readSkillDrop } from "./skill-drop";
import {
  skillHistorySchema,
  skillListSchema,
  skillLogSchema,
  skillName,
  skillRepositoriesSchema,
  skillVersionSchema,
  type ListedSkill,
  type SkillList,
  type SkillMode,
  type SkillPlace,
  type SkillRepository,
  type SkillVersionFile,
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

/** Neither a write's answer came, nor a read after it that would tell what became of it. */
export class SkillWriteUnknownError extends Error {
  constructor() {
    super("The change may have been made.");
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
 * What `write` answers. One whose answer was lost can be made all the same, and
 * pressing again could undo it. So `seen` then reads the store: what it finds
 * made stands in for the answer, and null for nothing made leaves the failure.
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
      throw new SkillWriteUnknownError();
    });
    if (made === null) throw error;
    return made;
  }
}

/** {@link writeSkillStore}, of which no answer is lost ({@link answerOrSeen}). */
export function writeSkill(
  caller: SkillStoreCaller,
  operation: SkillOperation,
  press: string | null,
): Promise<SkillStoreWriteAnswer> {
  const sentAt = performance.now();
  return answerOrSeen(
    () => writeSkillStore(caller, operation, press),
    async () => {
      const answer = await writtenBy(caller, operation, sentAt);
      return answer === null ? null : { kind: "written", answer };
    },
  );
}

/** {@link writeTraycerSkillSetting}, of which no answer is lost ({@link answerOrSeen}). */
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

/** The answer that `operation` would have had, by what the store holds since; null where that shows nothing of it. */
async function writtenBy(
  caller: SkillStoreCaller,
  operation: SkillOperation,
  sentAt: number,
): Promise<SkillWritten | null> {
  const list = await readList(caller);
  if (operation.kind === "create")
    return createdBy(caller, operation, list, sentAt);
  const { skillId } = operation;
  const skill = list.skills.find((each) => each.skillId === skillId);
  if (operation.kind === "delete") return deletedBy(skillId, skill);
  if (operation.kind === "reconcile")
    return settledBy(caller, operation, skill);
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
      return placedBy(operation, skill);
    case "edit":
      return madeOf(
        caller,
        skill,
        operation.base,
        await Promise.all(operation.files.map(fingerprinted)),
      );
    case "restore": {
      const { files } = await readVersion(caller, skillId, operation.version);
      return madeOf(caller, skill, operation.base, files);
    }
  }
}

/** What added it left: the skill, or, where new skills go to a repository, the pull request with it. */
async function createdBy(
  caller: SkillStoreCaller,
  { files }: SkillOperationOf<"create">,
  list: SkillList,
  sentAt: number,
): Promise<SkillWritten | null> {
  const name = nameIn(files);
  const skill = list.skills.find((each) => skillName(each) === name);
  // Somebody else can have added one of the same name meanwhile.
  if (skill !== undefined)
    return madeOf(
      caller,
      skill,
      null,
      await Promise.all(files.map(fingerprinted)),
    );
  if (list.newSkillsIn === null) return null;
  const { readAt, entries } = await readSkillStore(
    caller,
    "log",
    { view: "history" },
    skillLogSchema,
  );
  // By the store's clock, whatever this computer's says.
  const since = readAt - (performance.now() - sentAt);
  for (const { at, lines } of entries)
    for (const line of lines)
      if (
        at >= since &&
        line.about === "pull_request" &&
        line.did === "raised" &&
        line.name === name
      ) {
        const { repository, number } = line;
        return { outcome: "raised", repository, number, isPublic: false };
      }
  return null;
}

function nameIn(files: readonly SentSkillFile[]): string | null {
  const entry = files.find(({ path }) => path === SKILL_ENTRY_FILE);
  if (entry === undefined) return null;
  const read = readSkillDrop([
    {
      kind: "file",
      name: SKILL_ENTRY_FILE,
      bytes: decodeBase64(entry.content),
    },
  ]);
  return read.kind === "skill" ? read.name : null;
}

function deletedBy(
  skillId: string,
  skill: ListedSkill | undefined,
): SkillWritten | null {
  if (skill === undefined) return { outcome: "live", skillId, version: null };
  if (!skill.waiting.some(({ gone }) => gone)) return null;
  return { outcome: skill.inUse === null ? "live_here" : "waiting", skillId };
}

async function settledBy(
  caller: SkillStoreCaller,
  { skillId, base, replaced, result }: SkillOperationOf<"reconcile">,
  skill: ListedSkill | undefined,
): Promise<SkillWritten | null> {
  if (skill?.waiting.some(({ version }) => replaced.includes(version)) === true)
    return null;
  const declines = "version" in result ? result.version === base : result.gone;
  const shared = skill?.shared ?? null;
  const settled: SkillWritten = { outcome: "live", skillId, version: shared };
  // A new skill is listed once it is approved, and gone once it is declined.
  if (base === null) return declines === (shared === null) ? settled : null;
  const { versions } = await readSkillStore(
    caller,
    "history",
    { skillId },
    skillHistorySchema,
  );
  // Another admin can have decided meanwhile, and changed the skill since.
  const asked = "version" in result && !declines ? [result.version] : replaced;
  const decided = declines ? "declined" : "accepted";
  return asked.every((change) =>
    versions.some(
      (version) => version.version === change && version.decided === decided,
    ),
  )
    ? settled
    : null;
}

function placedBy(
  { skillId, appliesTo }: SkillOperationOf<"place">,
  { inUse, shared, waiting }: ListedSkill,
): SkillWritten | null {
  const asked = placesKey(appliesTo);
  if (inUse !== null && placesKeyOf(inUse.places) === asked)
    return shared === inUse.version
      ? { outcome: "live", skillId, version: shared }
      : { outcome: "live_here", skillId };
  return waiting.some(({ places }) => placesKeyOf(places) === asked)
    ? { outcome: "waiting", skillId }
    : null;
}

function placesKey(appliesTo: AppliesToWire): string {
  return appliesTo.kind === "only"
    ? appliesTo.places
        .map((place) => JSON.stringify(place))
        .sort((a, b) => a.localeCompare(b))
        .join()
    : appliesTo.kind;
}

/** Of the places this person can open: the store keeps the others by itself. Null where there are none. */
function placesKeyOf(places: readonly SkillPlace[]): string | null {
  if (places.length === 0) return null;
  const appliesTo = appliesToOf(places);
  const sent =
    appliesTo.kind === "only"
      ? onlyOf(appliesTo.places.filter(isOpenable))
      : appliesTo;
  return sent === null ? null : placesKey(appliesToWire(sent));
}

/** The version made since `base`, null for a new skill, that holds `files`: shared, only in use here, or waiting. */
async function madeOf(
  caller: SkillStoreCaller,
  { skillId, shared, inUse, waiting }: ListedSkill,
  base: string | null,
  files: readonly SkillVersionFile[],
): Promise<SkillWritten | null> {
  const wanted = filesKey(files);
  const used = inUse?.version ?? null;
  const since = new Set([
    shared,
    used,
    ...waiting.map(({ version }) => version),
  ]);
  for (const version of since) {
    if (version === null || version === base) continue;
    const made = await readVersion(caller, skillId, version);
    if (made.gone || filesKey(made.files) !== wanted) continue;
    if (version === shared) return { outcome: "live", skillId, version };
    return { outcome: version === used ? "live_here" : "waiting", skillId };
  }
  return null;
}

function readVersion(
  caller: SkillStoreCaller,
  skillId: string,
  version: string,
): Promise<{
  readonly gone: boolean;
  readonly files: readonly SkillVersionFile[];
}> {
  return readSkillStore(
    caller,
    "version",
    { skillId, version },
    skillVersionSchema,
  );
}

function filesKey(files: readonly SkillVersionFile[]): string {
  return files
    .map(({ path, sha256 }) => `${path}\n${sha256}`)
    .sort((a, b) => a.localeCompare(b))
    .join("\n");
}

async function fingerprinted({
  path,
  content,
}: SentSkillFile): Promise<SkillVersionFile> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(decodeBase64(content)),
  );
  return {
    path,
    sha256: Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  };
}
