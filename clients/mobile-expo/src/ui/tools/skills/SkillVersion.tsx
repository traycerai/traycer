import { useMemo } from "react";
import { READ_SKILL_FAILED } from "@/components/settings/skill-store/skill-dialog-words";
import { historyEntries } from "@/components/settings/skill-store/skill-history-entries";
import { useSkillHistoryQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { Page } from "../../settings/controls";
import { SkillHistory, VersionPage, type HistorySubject } from "./History";
import { useLeaveWhenGone } from "./leave";
import { useKeptFresh, useSkillLists } from "./lists";
import { useSkillEnvironment, useSkillPages } from "./scope";
import { RemovedSkillPage, SkillPage } from "./SkillPage";
import { ListsStatus, ReadFailed, Spinner } from "./status";
import { usePageTitle } from "./title";

/**
 * What one version changed, with the way to its skill, also once the skill is
 * under Deleted. `version` is the version itself, or the waiting change it
 * accepted.
 */
export function SkillVersion({
  skillId,
  version,
}: {
  skillId: string;
  version: string;
}) {
  useKeptFresh();
  const environment = useSkillEnvironment();
  const pages = useSkillPages();
  const lists = useSkillLists();
  const skill = lists.read?.list.skills.find(
    (each) => each.skillId === skillId,
  );
  const removed = lists.deletedView.rows?.find(
    (row) => row.skill.skillId === skillId,
  );
  const underDeleted =
    removed !== undefined && (skill === undefined || skill.inUse === null);
  const name = (underDeleted ? removed.skill.name : skill?.inUse?.name) ?? null;
  usePageTitle(name);
  const subject = useMemo((): HistorySubject | null => {
    if (underDeleted)
      return {
        skillId,
        inUse: removed.skill.deleted.version,
        owner: {
          kind: environment.personal ? "user" : "team",
          name: environment.name,
          environmentId: environment.environmentId,
        },
      };
    return skill === undefined || skill.inUse === null
      ? null
      : { skillId, inUse: skill.inUse.version, owner: skill.owner };
  }, [environment, removed, skill, skillId, underDeleted]);
  const history = useSkillHistoryQuery(environment.environmentId, skillId);
  const { fresh } = lists;
  useLeaveWhenGone(
    lists.refused || (fresh.list && fresh.deleted && subject === null),
  );
  const { data } = history;
  const drawn = useMemo(
    () => (data && subject ? historyEntries(data, subject.inUse) : null),
    [data, subject],
  );
  if (subject === null)
    return (
      <Page refresh={lists.reread}>
        <ListsStatus lists={lists} found={false} />
      </Page>
    );
  if (drawn === null)
    return (
      <Page>
        {data === null || history.isError ? (
          <ReadFailed
            message={READ_SKILL_FAILED}
            retry={() => void history.refetch()}
          />
        ) : (
          <Spinner label="Loading history" />
        )}
      </Page>
    );
  const entry = drawn.entries.find(
    (each) => each.version === version || each.request === version,
  );
  if (entry === undefined) return <SkillHistory subject={subject} />;
  return (
    <VersionPage
      subject={subject}
      entry={entry}
      current={entry.version === drawn.currentVersion}
      onOpenSkill={() =>
        pages.push(
          name ?? "Skill",
          underDeleted ? (
            <RemovedSkillPage skillId={skillId} />
          ) : (
            <SkillPage skillId={skillId} />
          ),
        )
      }
    />
  );
}
