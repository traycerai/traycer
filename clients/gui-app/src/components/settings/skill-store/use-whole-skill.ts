import type { UseQueryResult } from "@tanstack/react-query";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";
import {
  useSkillFileTextQuery,
  useSkillVersionQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type { SkillVersion } from "@/lib/skill-store/skill-store-answers";

/** A version of a skill that is shown whole, by its files, and not compared. */
export interface WholeSkill {
  readonly version: UseQueryResult<SkillVersion>;
  /** The text of its `SKILL.md`; null where that is not text, undefined until it is read. */
  readonly entryText: string | null | undefined;
  readonly loading: boolean;
  /** Its files and its `SKILL.md` are on screen. */
  readonly shown: boolean;
}

export function useWholeSkill(
  environmentId: string,
  skillId: string,
  id: string,
): WholeSkill {
  const version = useSkillVersionQuery(environmentId, skillId, id);
  const entry =
    version.data?.files.find((file) => file.path === SKILL_ENTRY_FILE) ?? null;
  const entryText = useSkillFileTextQuery(
    environmentId,
    skillId,
    entry === null ? null : { version: id, sha256: entry.sha256 },
  );
  return {
    version,
    entryText: entryText.data,
    loading:
      version.isPending ||
      (version.isSuccess && entry !== null && entryText.isPending),
    // A failed re-read keeps the data read before it, but the files tab shows
    // the failure in its place. Every version holds a SKILL.md.
    shown: version.isSuccess && entryText.isSuccess,
  };
}
