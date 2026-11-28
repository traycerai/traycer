import { TASK_SKILLS_FOLDER } from "@traycer/protocol/host/epic/skills";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";

const SKILLS_PREFIX = `${TASK_SKILLS_FOLDER}/`;
const SKILL_FILE = /^([^/]+)\/SKILL\.md$/;

export interface TaskSkillEntry {
  readonly artifact: ArtifactProjection;
  readonly name: string;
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

/** Whether an artifact is one of the task's skills, a row in Skills. */
export function isTaskSkill(artifacts: ArtifactsSlice, id: string): boolean {
  return (
    Object.hasOwn(artifacts.byId, id) && skillNameOf(artifacts, id) !== null
  );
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
