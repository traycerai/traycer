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

export interface TaskArtifactEntry {
  readonly artifact: ArtifactProjection;
  readonly bot: TaskChatRow | null;
  readonly openComments: number;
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
    const threads = Object.hasOwn(input.comments.byArtifactId, id)
      ? input.comments.byArtifactId[id]
      : [];
    const botId =
      artifact.parentId === null
        ? null
        : owningBotId(artifact.parentId, chatsById, botsById);
    entries.push({
      artifact,
      bot: botId === null ? null : (botsById.get(botId) ?? null),
      openComments: threads.filter((thread) => !thread.resolved).length,
    });
  }
  return entries.sort(
    (left, right) => right.artifact.updatedAt - left.artifact.updatedAt,
  );
}

/** Each `skills/<name>/SKILL.md` of the task, by name. */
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
  return entries.sort((left, right) => left.name.localeCompare(right.name));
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

/** The `description` line of a SKILL.md's frontmatter, when it has one. */
export function skillDescriptionOf(text: string): string | null {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (frontmatter === null) return null;
  for (const line of frontmatter[1].split(/\r?\n/)) {
    const field = /^description:\s*(.*)$/.exec(line);
    if (field === null) continue;
    const value = field[1].trim().replace(/^(["'])(.*)\1$/, "$2");
    return value.length > 0 ? value : null;
  }
  return null;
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
