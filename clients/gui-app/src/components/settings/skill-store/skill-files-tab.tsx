import { useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { FileIcon, FolderIcon } from "lucide-react";
import { MarkdownPreview } from "@/components/markdown-edit-preview";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  SKILL_ENTRY_FILE,
  splitSkillFrontmatter,
} from "@/components/settings/panels/provider-skill-markdown";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useSkillFileTextQuery,
  useTraycerSkillFileTextQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import type {
  SkillVersion,
  SkillVersionFile,
  TraycerSkill,
} from "@/lib/skill-store/skill-store-answers";
import { NO_PREVIEW, READ_SKILL_FAILED } from "./skill-dialog-words";
import {
  firstListedFile,
  skillFolderListing,
  type SkillFolderListing,
} from "./skill-files";

type RenderText = (path: string, text: string | null) => ReactNode;

/** The Skill tab: the files of the copy in use here, and the chosen file's text. */
export function SkillFilesTab(props: {
  readonly environmentId: string;
  readonly skillId: string;
  readonly version: UseQueryResult<SkillVersion>;
  /** Draws a file's text, null for one that is not text; null to only show it. */
  readonly renderText: RenderText | null;
  /**
   * The files the person is typing into, by their paths. They stay as they
   * are drawn while another version is read, and when it has them no more.
   */
  readonly drafted: readonly string[];
}): ReactNode {
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const { version, drafted } = props;
  if (version.isError && drafted.length === 0) {
    return (
      <div className="px-5 py-4">
        <TeamReadFailed
          message={READ_SKILL_FAILED}
          onRetry={() => void version.refetch()}
        />
      </div>
    );
  }
  if (version.data === undefined && drafted.length === 0) {
    return (
      <div className="px-5 py-4">
        <MutedAgentSpinner />
      </div>
    );
  }
  const files = version.data?.files ?? [];
  const onlyDrafted = drafted
    .filter((path) => files.every((file) => file.path !== path))
    .map((path) => ({ path, sha256: null }));
  return (
    <SkillFilePane
      files={[...files, ...onlyDrafted]}
      chosenPath={chosenPath}
      onChoose={setChosenPath}
      renderFile={(file) => (
        <SkillFileText
          key={file.path}
          environmentId={props.environmentId}
          skillId={props.skillId}
          version={version.data?.version ?? null}
          file={file}
          drafted={drafted.includes(file.path)}
          renderText={props.renderText}
        />
      )}
    />
  );
}

/** The Skill tab of one of Traycer's skills: the files the list names. */
export function TraycerSkillFilesTab(props: {
  readonly environmentId: string;
  readonly skill: TraycerSkill;
}): ReactNode {
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  return (
    <SkillFilePane
      files={props.skill.files}
      chosenPath={chosenPath}
      onChoose={setChosenPath}
      renderFile={(file) => (
        <TraycerSkillFileText
          key={file.path}
          environmentId={props.environmentId}
          file={file}
        />
      )}
    />
  );
}

/**
 * Shared file tree and responsive preview for Traycer's and stored files: the
 * tree beside the text, or above it on a phone.
 */
function SkillFilePane<T extends { readonly path: string }>(props: {
  readonly files: readonly T[];
  readonly renderFile: (file: T) => ReactNode;
  readonly chosenPath: string | null;
  readonly onChoose: (path: string) => void;
}): ReactNode {
  const listing = skillFolderListing(props.files);
  const chosen =
    props.files.find((file) => file.path === props.chosenPath) ??
    firstListedFile(listing);
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:grid sm:grid-cols-9">
      <ul className="flex max-h-[25dvh] shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-border/60 p-2 sm:col-span-2 sm:max-h-none sm:border-e sm:border-b-0">
        <SkillFolderRows
          listing={listing}
          chosen={chosen}
          onChoose={props.onChoose}
        />
      </ul>
      {chosen === undefined ? null : (
        <div
          role="region"
          aria-label={chosen.path}
          // A window's Tab goes from its last control back to its first, past a
          // text that is only scrolled, and the keyboard could not read it.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:col-span-7"
        >
          {props.renderFile(chosen)}
        </div>
      )}
    </div>
  );
}

/**
 * One folder's rows: a file is a choice, a folder only names what is listed
 * under it, one step further in.
 */
function SkillFolderRows<T extends { readonly path: string }>(props: {
  readonly listing: SkillFolderListing<T>;
  readonly chosen: T | undefined;
  readonly onChoose: (path: string) => void;
}): ReactNode {
  return (
    <>
      {props.listing.files.map(({ name, file }) => (
        <li key={name}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            aria-pressed={file === props.chosen}
            onClick={() => props.onChoose(file.path)}
          >
            <FileIcon className="text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate font-mono text-ui-xs">
              {name}
            </span>
          </Button>
        </li>
      ))}
      {props.listing.folders.map(({ name, listing }) => (
        <li key={name} className="flex flex-col gap-0.5">
          {/* A file button's 1px border plus padding, so the icons line up. */}
          <div className="flex h-7 items-center gap-1 px-2.75">
            <FolderIcon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="min-w-0 truncate font-mono text-ui-xs">
              {name}
            </span>
          </div>
          <ul className="flex flex-col gap-0.5 ps-4">
            <SkillFolderRows
              listing={listing}
              chosen={props.chosen}
              onChoose={props.onChoose}
            />
          </ul>
        </li>
      ))}
    </>
  );
}

/** One file of a version, as text. */
export function SkillFileText(props: {
  readonly environmentId: string;
  readonly skillId: string;
  /** Null until it is read. */
  readonly version: string | null;
  /** `sha256` is null for a file that this version does not have. */
  readonly file: { readonly path: string; readonly sha256: string | null };
  readonly drafted: boolean;
  readonly renderText: RenderText | null;
}): ReactNode {
  const { version, file } = props;
  const text = useSkillFileTextQuery(
    props.environmentId,
    props.skillId,
    version === null || file.sha256 === null
      ? null
      : { version, sha256: file.sha256 },
  );
  return (
    <ReadFileText
      path={file.path}
      text={text}
      drafted={props.drafted}
      renderText={props.renderText}
    />
  );
}

function TraycerSkillFileText(props: {
  readonly environmentId: string;
  readonly file: SkillVersionFile;
}): ReactNode {
  const text = useTraycerSkillFileTextQuery(
    props.environmentId,
    props.file.sha256,
  );
  return (
    <ReadFileText
      path={props.file.path}
      text={text}
      drafted={false}
      renderText={null}
    />
  );
}

function ReadFileText(props: {
  readonly path: string;
  readonly text: UseQueryResult<string | null>;
  /** The text shown is the person's own, so it waits for no read. */
  readonly drafted: boolean;
  readonly renderText: RenderText | null;
}): ReactNode {
  const { text, drafted, renderText } = props;
  if (text.isError && !drafted) {
    return (
      <TeamReadFailed
        message={READ_SKILL_FAILED}
        onRetry={() => void text.refetch()}
      />
    );
  }
  if (text.data === undefined && !drafted) return <MutedAgentSpinner />;
  const read = text.data ?? null;
  return renderText === null ? (
    <SkillFilePreview path={props.path} text={read} />
  ) : (
    renderText(props.path, read)
  );
}

/**
 * Markdown formatted, any other text as it is. `SKILL.md` shows its front
 * matter as written above its body, because a skill's name, description and
 * other metadata live there and can change like the rest of it.
 */
export function SkillFilePreview(props: {
  readonly path: string;
  readonly text: string | null;
}): ReactNode {
  if (props.text === null) {
    return <p className="text-muted-foreground">{NO_PREVIEW}</p>;
  }
  if (!props.path.toLowerCase().endsWith(".md")) {
    return (
      <pre className="font-mono text-ui-xs whitespace-pre-wrap wrap-anywhere">
        {props.text}
      </pre>
    );
  }
  const { frontmatter, body } =
    props.path === SKILL_ENTRY_FILE
      ? splitSkillFrontmatter(props.text)
      : { frontmatter: null, body: props.text };
  return (
    <div className="flex max-w-[72ch] flex-col gap-1 [&_.md-prose]:text-ui [&_.md-prose_h1]:text-title-lg [&_.md-prose_h2]:text-title-md [&_.md-prose_h3]:text-title-sm">
      {frontmatter === null ? null : (
        <pre className="rounded-md border border-border/60 bg-foreground/3 px-2.5 py-2 font-mono text-ui-xs whitespace-pre-wrap wrap-anywhere">
          {frontmatter}
        </pre>
      )}
      <MarkdownPreview value={body} />
    </div>
  );
}
