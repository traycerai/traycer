import { TASK_SKILLS_FOLDER } from "@traycer/protocol/host/epic/skills";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import type {
  ArtifactProjection,
  ArtifactsSlice,
  CommentThreadsSlice,
} from "@/stores/epics/open-epic/types";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";

const SKILLS_PREFIX = `${TASK_SKILLS_FOLDER}/`;
const SKILL_FILE = /^([^/]+)\/SKILL\.md$/;
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
/** A `|` or `>` value, with its optional indent and chomping marks. */
const BLOCK_SCALAR = /^[|>][1-9]?[+-]?[1-9]?$/;
const HEADING = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;

export interface TaskArtifactEntry {
  readonly artifact: ArtifactProjection;
  readonly bot: TaskChatRow | null;
  /** Every comment thread on the artifact, resolved ones included. */
  readonly comments: number;
}

export interface TaskSkillEntry {
  readonly artifact: ArtifactProjection;
  readonly name: string;
}

/**
 * The task's artifacts, newest first, without what Skills lists: each skill's
 * folder. A file under `skills/` in a folder with no SKILL.md has no Skills
 * row, so it is listed here. A bot is named when the artifact sits under one
 * of the task's chats.
 */
export function taskArtifactEntries(input: {
  readonly artifacts: ArtifactsSlice;
  readonly comments: CommentThreadsSlice;
  readonly chats: ReadonlyArray<TaskChatRow>;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReadonlyArray<TaskArtifactEntry> {
  const chatsById = new Map(input.chats.map((chat) => [chat.id, chat]));
  const botsById = new Map(input.bots.map((bot) => [bot.chat.id, bot.chat]));
  const skills = new Set(
    taskSkillEntries(input.artifacts).map((skill) => skill.name),
  );
  const entries: TaskArtifactEntry[] = [];
  for (const id of input.artifacts.allIds) {
    if (!Object.hasOwn(input.artifacts.byId, id)) continue;
    const artifact = input.artifacts.byId[id];
    const folder = skillFolderOf(artifactTreePath(input.artifacts, id));
    if (folder !== null && skills.has(folder)) continue;
    const comments = Object.hasOwn(input.comments.byArtifactId, id)
      ? input.comments.byArtifactId[id].length
      : 0;
    const botId =
      artifact.parentId === null
        ? null
        : owningBotId(artifact.parentId, chatsById, botsById);
    entries.push({
      artifact,
      bot: botId === null ? null : (botsById.get(botId) ?? null),
      comments,
    });
  }
  return entries.sort(
    (left, right) => right.artifact.updatedAt - left.artifact.updatedAt,
  );
}

/** Each `skills/<name>/SKILL.md` of the task, in the order they were added. */
export function taskSkillEntries(
  artifacts: ArtifactsSlice,
): ReadonlyArray<TaskSkillEntry> {
  const entries: TaskSkillEntry[] = [];
  for (const id of artifacts.allIds) {
    if (!Object.hasOwn(artifacts.byId, id)) continue;
    const name = skillNameOf(artifacts, id);
    if (name === null) continue;
    entries.push({ artifact: artifacts.byId[id], name });
  }
  return entries.sort(
    (left, right) =>
      left.artifact.createdAt - right.artifact.createdAt ||
      left.name.localeCompare(right.name),
  );
}

/**
 * The row in Skills that stands for an artifact: a skill's SKILL.md is its
 * own row, and anything else in that skill's folder shows as the skill.
 * Null outside a skill's folder, or for a folder without a SKILL.md.
 */
export function taskSkillRowId(
  artifacts: ArtifactsSlice,
  id: string,
): string | null {
  if (!Object.hasOwn(artifacts.byId, id)) return null;
  const folder = skillFolderOf(artifactTreePath(artifacts, id));
  if (folder === null) return null;
  return (
    taskSkillEntries(artifacts).find((skill) => skill.name === folder)?.artifact
      .id ?? null
  );
}

/** The first folder under `skills/` that holds `path`; null outside it. */
function skillFolderOf(path: string | null): string | null {
  if (path === null || !path.startsWith(SKILLS_PREFIX)) return null;
  return path.slice(SKILLS_PREFIX.length).split("/")[0];
}

function skillNameOf(artifacts: ArtifactsSlice, id: string): string | null {
  const path = artifactTreePath(artifacts, id);
  if (path === null || !path.startsWith(SKILLS_PREFIX)) return null;
  return SKILL_FILE.exec(path.slice(SKILLS_PREFIX.length))?.[1] ?? null;
}

export interface SkillSummary {
  readonly title: string | null;
  readonly description: string | null;
}

/**
 * What a SKILL.md says about itself: its title, the heading it opens with or
 * else its frontmatter `name`, and its frontmatter `description`.
 */
export function skillSummaryOf(text: string): SkillSummary {
  const frontmatter = FRONTMATTER.exec(text);
  const fields = frontmatter === null ? [] : frontmatter[1].split(/\r?\n/);
  const body = frontmatter === null ? text : text.slice(frontmatter[0].length);
  const opening = body.split(/\r?\n/).find((line) => line.trim().length > 0);
  const heading =
    opening === undefined ? null : (HEADING.exec(opening)?.[1] ?? null);
  return {
    title: heading ?? frontmatterValue(fields, "name"),
    description: frontmatterValue(fields, "description"),
  };
}

function frontmatterValue(
  fields: ReadonlyArray<string>,
  key: string,
): string | null {
  const at = fields.findIndex((line) => line.startsWith(`${key}:`));
  if (at === -1) return null;
  const inline = fields[at].slice(key.length + 1).trim();
  const value = BLOCK_SCALAR.test(inline)
    ? blockScalarText(fields.slice(at + 1))
    : inline.replace(/^(["'])(.*)\1$/, "$2");
  return value.length > 0 ? value : null;
}

/**
 * The indented lines a `|` or `>` value spans, as one run of text: the row
 * shows either kind on its own line or two.
 */
function blockScalarText(lines: ReadonlyArray<string>): string {
  const end = lines.findIndex(
    (line) => line.trim().length > 0 && !/^\s/.test(line),
  );
  return (end === -1 ? lines : lines.slice(0, end))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ");
}

/** The bot a chat answers to: itself, its thread's bot, or its parent's. */
function owningBotId(
  chatId: string,
  chats: ReadonlyMap<string, TaskChatRow>,
  bots: ReadonlyMap<string, TaskChatRow>,
): string | null {
  const seen = new Set<string>();
  let current: string | null = chatId;
  while (current !== null && !seen.has(current)) {
    if (bots.has(current)) return current;
    seen.add(current);
    const row = chats.get(current);
    if (row === undefined) return null;
    current = row.threadOf ?? row.parentId;
  }
  return null;
}
