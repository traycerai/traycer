import { useState, type ReactNode } from "react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { GitlabProjectsResponse } from "@traycer/protocol/environment/gitlab-projects";
import {
  GITLAB_PROJECTS_COPY as COPY,
  gitlabLeftLine,
  gitlabProjectsLine,
  gitlabRefusedLine,
  gitlabStoppedLine,
} from "@traycer/protocol/environment/gitlab-project-words";
import { CircleAlert } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  gitlabNeedsConnect,
  useGitlabProjectChange,
  useGitlabProjectsQuery,
} from "@/hooks/environment/use-gitlab-projects";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { cn } from "@/lib/utils";
import { useCanEditConfigurationNow } from "./configuration-source";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { GitlabLeftProjectsDialog } from "./gitlab-left-projects-dialog";
import { GitlabProjectsDialog } from "./gitlab-projects-dialog";

interface GitlabProjectsProps {
  readonly environmentId: string;
  /**
   * Whether this person can change the projects now. Someone who may only look
   * and a connection GitLab ended show what is connected and nothing else.
   */
  readonly changeable: boolean;
  /** Something else holds the row's actions for now. */
  readonly held: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}

/** What a connected GitLab covers, under its row. */
export function GitlabProjects(props: GitlabProjectsProps): ReactNode {
  // A reread that fails keeps the last answer, and with it an open window.
  const { data } = useGitlabProjectsQuery(props.environmentId);
  return data === undefined || data === null ? null : (
    <ProjectLines
      // An open window or a press belongs to one environment.
      key={props.environmentId}
      {...props}
      projects={data}
    />
  );
}

function ProjectLines(
  props: GitlabProjectsProps & { readonly projects: GitlabProjectsResponse },
): ReactNode {
  const { projects, changeable, held, environmentId } = props;
  const account = projects.account ?? null;
  const left = projects.left ?? null;
  /** The "Change" that opened the window. */
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  // Only a press opens it: one that closed under the person stays closed.
  if (opener !== null && !changeable) setOpener(null);
  const { pending, change } = useProjectChange(props);
  const line = gitlabProjectsLine({
    all: projects.all,
    count: projects.count,
    names: projects.names ?? [],
    picked: projects.picked ?? 0,
    progress: projects.progress ?? null,
    left,
    account,
  });
  return (
    <ul className="ml-15 min-w-0 pb-1 @max-[420px]:ml-3">
      <Line
        label={COPY.row}
        tone="plain"
        actions={
          changeable ? (
            <LineButton
              label={COPY.change}
              about={COPY.title}
              disabled={held}
              busy={false}
              onPress={setOpener}
            />
          ) : null
        }
      >
        {line.busy ? <MutedAgentSpinner /> : null}
        {line.text}
      </Line>
      {changeable ? (
        <>
          <TroubleLines
            projects={projects}
            pending={pending}
            held={held}
            onChange={change}
          />
          {left === null ? null : (
            <LeftLine environmentId={environmentId} left={left} />
          )}
        </>
      ) : null}
      {opener === null ? null : (
        <GitlabProjectsDialog
          environmentId={environmentId}
          account={account}
          opener={opener}
          onClose={() => setOpener(null)}
        />
      )}
    </ul>
  );
}

type ProjectChange = "retry" | "drop";

/** The projects GitLab refused or stopped. */
function TroubleLines(props: {
  readonly projects: GitlabProjectsResponse;
  readonly pending: string | null;
  readonly held: boolean;
  readonly onChange: (kind: ProjectChange, id: string) => void;
}): ReactNode {
  const { projects, pending, held } = props;
  const account = projects.account ?? null;
  const action = (
    kind: ProjectChange,
    project: { readonly id: string; readonly name: string },
  ): ReactNode => (
    <LineButton
      label={
        kind === "retry"
          ? CONNECTOR_LIST_COPY.tryAgain
          : CONNECTOR_LIST_COPY.remove
      }
      about={project.name}
      disabled={held || pending !== null}
      busy={pending === `${kind}:${project.id}`}
      onPress={() => props.onChange(kind, project.id)}
    />
  );
  return (
    <>
      {projects.refused?.map((project) => (
        <Line
          key={project.id}
          label={null}
          tone="failed"
          actions={
            <>
              {action("retry", project)}
              {action("drop", project)}
            </>
          }
        >
          {gitlabRefusedLine(project, account)}
        </Line>
      ))}
      {projects.stopped?.map((project) => (
        <Line
          key={project.id}
          label={null}
          tone="warning"
          actions={action("retry", project)}
        >
          {gitlabStoppedLine(project.name)}
        </Line>
      ))}
    </>
  );
}

/** How many projects the connection has no room for, and their list. */
function LeftLine(props: {
  readonly environmentId: string;
  readonly left: NonNullable<GitlabProjectsResponse["left"]>;
}): ReactNode {
  const { left } = props;
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const line = gitlabLeftLine(left);
  return (
    <>
      <Line
        label={null}
        tone="warning"
        actions={
          <LineButton
            label={COPY.show}
            about={line}
            disabled={false}
            busy={false}
            onPress={setOpener}
          />
        }
      >
        {line}
      </Line>
      {opener === null ? null : (
        <GitlabLeftProjectsDialog
          environmentId={props.environmentId}
          left={left}
          opener={opener}
          onClose={() => setOpener(null)}
        />
      )}
    </>
  );
}

/** "Try again" and "Remove", one at a time. */
function useProjectChange(props: GitlabProjectsProps) {
  const { environmentId, onIssue } = props;
  const mayEdit = useCanEditConfigurationNow();
  const { mutateAsync } = useGitlabProjectChange(mayEdit);
  const slot = useWriteSlot<`${ProjectChange}:${string}`>();
  return {
    pending: slot.holder,
    change: (action: ProjectChange, id: string): void => {
      const release = slot.take(`${action}:${id}`);
      if (release === null) return;
      onIssue(null);
      void mutateAsync({ environmentId, action, id })
        .catch((error: unknown) =>
          onIssue({
            kind: "refused",
            line: gitlabNeedsConnect(error) ? COPY.connectAgain : COPY.failed,
          }),
        )
        .finally(release);
    },
  };
}

const TONE = {
  plain: "text-foreground",
  warning: "text-warning-foreground",
  failed: "text-destructive",
} as const;

function Line(props: {
  /** Null on a line that belongs to the one above it. */
  readonly label: string | null;
  readonly tone: keyof typeof TONE;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t py-1.5 pr-3 text-ui-sm">
      <span
        className={cn(
          "flex min-w-0 flex-1 basis-64 items-start gap-3.5 @max-[420px]:gap-2",
          // Two buttons beside a refusal would leave its reason no room.
          props.tone === "failed"
            ? "@max-[420px]:basis-full"
            : "@max-[420px]:basis-40",
        )}
      >
        <span className="w-23 shrink-0 font-medium @max-[420px]:w-15.5">
          {props.label}
        </span>
        <span
          className={cn(
            "flex min-w-0 items-start gap-1.5 wrap-break-word",
            TONE[props.tone],
          )}
        >
          {props.tone === "plain" ? null : (
            <CircleAlert aria-hidden className="mt-0.75 size-3.5 shrink-0" />
          )}
          <span className="min-w-0">{props.children}</span>
        </span>
      </span>
      <span className="ml-auto flex shrink-0 gap-1.5 empty:hidden">
        {props.actions}
      </span>
    </li>
  );
}

function LineButton(props: {
  readonly label: string;
  /** What it acts on, for someone who hears the button alone. */
  readonly about: string;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onPress: (button: HTMLButtonElement) => void;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={`${props.label}: ${props.about}`}
      disabled={props.disabled}
      onClick={(event) => props.onPress(event.currentTarget)}
    >
      {props.label}
      {props.busy ? <MutedAgentSpinner /> : null}
    </Button>
  );
}
