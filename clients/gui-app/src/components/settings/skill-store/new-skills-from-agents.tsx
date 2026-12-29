import type { ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  useNewSkillsStartChange,
  type NewSkillsStart,
} from "@/hooks/skill-store/use-skill-settings-mutations";
import type {
  NewSkillsMode,
  SkillList,
  SkillRepository,
} from "@/lib/skill-store/skill-store-answers";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import { ChoiceSelect, type Choice } from "./choice-select";
import { LOCK_TOOLTIP_MEMBER } from "./skill-dialog-words";
import {
  followedRepositoryName,
  newSkillsPath,
  repositoryName,
  takesPullRequests,
} from "./skill-repository";
import { WarningMark } from "./source-row";

/** One way for a new skill from an agent to start, and what picking it asks of the store. */
interface Start extends Choice<string> {
  readonly start: NewSkillsStart;
}

/**
 * How the skills start that agents add: on a mode, or as a pull request in a
 * followed repository. While agents add none, what still arrives stands in its
 * place, so that nothing under it moves as the switch over it is pressed.
 */
export function NewSkillsFromAgents(props: {
  readonly environmentId: string;
  readonly list: SkillList;
  readonly repositories: readonly SkillRepository[];
  readonly agentsAdd: boolean;
}): ReactNode {
  const { agentsAdd, list, repositories } = props;
  const { newSkillsIn } = list;
  // It names no folder, so none is refused.
  const change = useNewSkillsStartChange(props.environmentId, () => false);
  const picked = change.isPending
    ? valueOf(change.variables)
    : (newSkillsIn?.sourceId ?? list.newSkillsMode);
  const target = repositories.find(
    ({ sourceId }) => sourceId === newSkillsIn?.sourceId,
  );
  const starts = startsOf(list, repositories);
  return (
    <div className="flex min-w-0 text-ui-sm leading-6 text-muted-foreground">
      <p className="grid min-w-0 *:[grid-area:1/1]">
        {/* Made anew as it goes out of sight: its list or tooltip could be open, as somebody else turns the switch. */}
        <span
          key={String(agentsAdd)}
          aria-hidden={!agentsAdd}
          className={cn("min-w-0", !agentsAdd && "invisible")}
        >
          New skills from agents start as{" "}
          <ChoiceSelect
            look="word"
            label="How new skills from agents start"
            value={picked}
            choices={[...starts, ...(starts.length > 2 ? [] : [NO_REPOSITORY])]}
            locked={list.reviewer ? null : LOCK_TOOLTIP_MEMBER}
            disabled={false}
            onPick={(value) => {
              const pressed = starts.find((start) => start.value === value);
              if (pressed !== undefined) change.mutate(pressed.start);
            }}
          />
          {target === undefined || takesPullRequests(target) ? null : (
            <>
              {" "}
              <WarningMark
                label="New skills can't be saved"
                why={`Traycer can't write to ${repositoryName(target)}.`}
              />
            </>
          )}
        </span>
        {repositories.length === 0 ? null : (
          <span
            aria-hidden={agentsAdd}
            // Under the words of the line over it, past its pause sign.
            className={cn("min-w-0 ps-5", agentsAdd && "invisible")}
          >
            Updates from GitHub still arrive.
          </span>
        )}
      </p>
      {/* Its room is always there, or the sentence would wrap anew as it comes. */}
      <span className="flex h-6 w-6 shrink-0 items-center justify-end">
        {change.isPending ? <MutedAgentSpinner /> : null}
      </span>
    </div>
  );
}

function valueOf(start: NewSkillsStart): string {
  return start.as === "pull_request" ? start.sourceId : start.as;
}

function startsOf(
  { newSkillsIn }: SkillList,
  repositories: readonly SkillRepository[],
): readonly Start[] {
  // The one new skills go to stays, also once Traycer can no longer write there.
  const offered = repositories.filter(
    (repository) =>
      takesPullRequests(repository) ||
      repository.sourceId === newSkillsIn?.sourceId,
  );
  return [
    madeInTraycer(
      "self_evolving",
      "Used at once, and agents can edit it at once.",
    ),
    madeInTraycer("supervised", "Waits for approval, and so do later changes."),
    ...offered.map((repository): Start => {
      const { sourceId } = repository;
      const name = followedRepositoryName(offered, repository);
      const folder =
        sourceId === newSkillsIn?.sourceId ? newSkillsIn.folder : null;
      return {
        value: sourceId,
        label: `Pull request in ${name}`,
        inText: `a pull request in ${name}`,
        description: raisedWords(
          newSkillsPath(repository, folder),
          repository.isPublic === true,
        ),
        off: false,
        start: { as: "pull_request", sourceId, folder: null },
      };
    }),
  ];
}

/** What a new skill becomes in a repository. `path` is where it goes there, empty for its top. */
function raisedWords(path: string, isPublic: boolean): string {
  const where =
    path === ""
      ? "Goes to the top of the repository."
      : `Goes into the folder ${path}/.`;
  return `${where} Arrives once it merges.${isPublic ? " The repository is public." : ""}`;
}

function madeInTraycer(as: NewSkillsMode, description: string): Start {
  const label = skillModeLabel(as);
  return {
    value: as,
    label,
    inText: label,
    description,
    off: false,
    start: { as },
  };
}

/** In place of the repositories while none is there to pick. */
const NO_REPOSITORY: Choice<string> = {
  value: "no_repository",
  label: "Pull request",
  inText: "a pull request",
  description:
    "Needs a followed repository where Traycer can open pull requests.",
  off: true,
};
