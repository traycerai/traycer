import { useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { MarkdownPreview } from "@/components/markdown-edit-preview";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  SKILL_ENTRY_FILE,
  stripSkillFrontmatter,
} from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSkillFileTextQuery } from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillVersion,
  SkillVersionFile,
} from "@/lib/skill-store/skill-store-answers";
import { NO_PREVIEW, READ_SKILL_FAILED } from "./skill-dialog-words";
import type { SkillWithCopy } from "@/lib/skill-store/skill-store-answers";
import { compareSkillPaths } from "./skill-files";

/** The Skill tab: the files of the copy in use here, as the skill's dialog read it, and the chosen file's text. */
export function SkillFilesTab(props: {
  readonly environmentId: string;
  readonly skill: SkillWithCopy;
  readonly version: UseQueryResult<SkillVersion>;
}): ReactNode {
  const { version } = props;
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  if (version.isError) {
    return (
      <div className="px-5 py-4">
        <TeamReadFailed
          message={READ_SKILL_FAILED}
          onRetry={() => void version.refetch()}
        />
      </div>
    );
  }
  if (version.data === undefined) {
    return (
      <div className="px-5 py-4">
        <MutedAgentSpinner />
      </div>
    );
  }
  const files = version.data.files.toSorted((left, right) =>
    compareSkillPaths(left.path, right.path),
  );
  const chosen = files.find((file) => file.path === chosenPath) ?? files.at(0);
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-9">
      <ul className="flex max-h-[25dvh] shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-border/60 p-2 sm:col-span-2 sm:max-h-none sm:border-e sm:border-b-0">
        {files.map((file) => (
          <li key={file.path}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              aria-pressed={file === chosen}
              onClick={() => setChosenPath(file.path)}
            >
              <span className="min-w-0 truncate font-mono text-ui-xs">
                {file.path}
              </span>
            </Button>
          </li>
        ))}
      </ul>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-4 sm:col-span-7">
        {chosen === undefined ? null : (
          <SkillFileText
            key={chosen.path}
            environmentId={props.environmentId}
            skillId={props.skill.skillId}
            version={version.data.version}
            file={chosen}
          />
        )}
      </div>
    </div>
  );
}

/**
 * A file's text as today's Preview shows a skill: Markdown formatted, with
 * `SKILL.md`'s front matter left out because the dialog's header already
 * names the skill; any other text as it is.
 */
function SkillFileText(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly version: string;
  readonly file: SkillVersionFile;
}): ReactNode {
  const text = useSkillFileTextQuery(props.environmentId, props.skillId, {
    version: props.version,
    sha256: props.file.sha256,
  });
  if (text.isError) {
    return (
      <TeamReadFailed
        message={READ_SKILL_FAILED}
        onRetry={() => void text.refetch()}
      />
    );
  }
  if (text.data === undefined) return <MutedAgentSpinner />;
  if (text.data === null) {
    return <p className="text-muted-foreground">{NO_PREVIEW}</p>;
  }
  if (!props.file.path.toLowerCase().endsWith(".md")) {
    return (
      <pre className="font-mono text-ui-xs whitespace-pre-wrap wrap-anywhere">
        {text.data}
      </pre>
    );
  }
  const markdown =
    props.file.path === SKILL_ENTRY_FILE
      ? stripSkillFrontmatter(text.data)
      : text.data;
  return (
    <div className="max-w-[72ch] [&_.md-prose]:text-ui [&_.md-prose_h1]:text-title-lg [&_.md-prose_h2]:text-title-md [&_.md-prose_h3]:text-title-sm">
      <MarkdownPreview value={markdown} />
    </div>
  );
}
