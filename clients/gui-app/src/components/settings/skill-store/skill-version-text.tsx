import { useState, type ReactNode } from "react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useSkillVersionQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { READ_SKILL_FAILED } from "./skill-dialog-words";
import { SkillFileSwitcher } from "./skill-file-switcher";
import { skillFilesInOrder } from "./skill-files";
import { SkillFileText } from "./skill-files-tab";

/**
 * A skill's text as one version has it, one file at a time and once: what
 * History shows of a version that changed no file, under `said`, what the
 * version did instead. A removal's version keeps the files it removed.
 */
export function SkillVersionText(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly version: string;
  readonly said: string | null;
  /** Beside the row of files: "Restore this version", or null. */
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {props.said === null ? null : (
        <p className="shrink-0 text-muted-foreground">{props.said}</p>
      )}
      <VersionFiles
        environmentId={props.environmentId}
        skillId={props.skillId}
        version={props.version}
        action={props.action}
      />
    </div>
  );
}

function VersionFiles(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly version: string;
  readonly action: ReactNode;
}): ReactNode {
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const version = useSkillVersionQuery(
    props.environmentId,
    props.skillId,
    props.version,
  );
  if (version.isError)
    return (
      <TeamReadFailed
        message={READ_SKILL_FAILED}
        onRetry={() => void version.refetch()}
      />
    );
  if (version.data === undefined) return <MutedAgentSpinner />;
  const files = skillFilesInOrder(version.data.files);
  const chosen = files.find((file) => file.path === chosenPath) ?? files.at(0);
  if (chosen === undefined) return null;
  return (
    <>
      <div className="flex shrink-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <SkillFileSwitcher
            files={files.map(({ path }) => ({ path, mark: null }))}
            chosen={chosen.path}
            onChoose={setChosenPath}
          />
        </div>
        {props.action}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SkillFileText
          key={chosen.path}
          environmentId={props.environmentId}
          skillId={props.skillId}
          version={version.data.version}
          file={chosen}
        />
      </div>
    </>
  );
}
