import { useState, type ReactNode } from "react";
import { GitlabProjectsRefusal } from "@traycer-clients/shared/environment/configuration-gitlab-projects";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type {
  GitlabProjectChoicesResponse,
  GitlabProjectsResponse,
  GitlabProjectsSaveBody,
} from "@traycer/protocol/environment/gitlab-projects";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  GITLAB_PROJECTS_SAVE_FAILED,
  gitlabNeedsConnect,
  useGitlabProjectChoicesQuery,
  useGitlabProjectsQuery,
  useGitlabProjectsSave,
} from "@/hooks/environment/use-gitlab-projects";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useCanEditConfigurationNow } from "./configuration-source";
import { ConnectorCountButton } from "./connector-count-button";
import { TeamReadFailed } from "./team-read-failed";

const SEARCH_FROM = 11;

const COPY = {
  title: "GitLab projects",
  every: "All projects, including new ones",
  search: "Search projects",
  more: (shown: number) =>
    `Showing your ${shown} most recent projects. Keep all ticked to connect the rest.`,
  unread: "Couldn't load your projects.",
  changed: "The projects changed. Check them and save again.",
  connect: "Connect GitLab again.",
  save: "Save",
  cancel: "Cancel",
};

function countLabel(projects: GitlabProjectsResponse): string {
  if (projects.all) return "All projects";
  return projects.count === 1 ? "1 project" : `${projects.count} projects`;
}

/** How many of a connected GitLab's projects are on, and the list behind it. */
export function GitlabProjects(props: {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly environmentId: string | null;
  readonly canEdit: boolean;
  readonly held: boolean;
}): ReactNode {
  const { service, environmentId } = props;
  if (
    environmentId === null ||
    service?.catalogueId !== "gitlab" ||
    service.events?.status !== "connected"
  )
    return null;
  return (
    <ConnectedGitlabProjects
      environmentId={environmentId}
      canEdit={props.canEdit}
      held={props.held}
    />
  );
}

function ConnectedGitlabProjects(props: {
  readonly environmentId: string;
  readonly canEdit: boolean;
  readonly held: boolean;
}): ReactNode {
  const { environmentId } = props;
  const projects = useGitlabProjectsQuery(environmentId);
  const [opened, setOpened] = useState<{
    readonly environmentId: string;
    readonly opener: HTMLButtonElement;
  } | null>(null);
  // A reread that fails keeps the last count, and with it an open list.
  const count = projects.data ?? null;
  const open =
    props.canEdit && count !== null && opened?.environmentId === environmentId
      ? opened
      : null;
  // Only a press opens the list: one that closed under the person stays closed.
  if (opened !== null && open === null) setOpened(null);
  if (count === null) return null;
  return (
    <>
      <ConnectorCountButton
        label={countLabel(count)}
        onPress={
          props.canEdit
            ? (opener) => setOpened({ environmentId, opener })
            : null
        }
        disabled={props.held}
      />
      {open === null ? null : (
        <GitlabProjectsDialog
          environmentId={environmentId}
          opener={open.opener}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}

type SaveIssue = "failed" | "changed" | "connect";

function GitlabProjectsDialog(props: {
  readonly environmentId: string;
  readonly opener: HTMLButtonElement;
  readonly onClose: () => void;
}): ReactNode {
  const { environmentId, onClose } = props;
  const choices = useGitlabProjectChoicesQuery(environmentId);
  const mayEdit = useCanEditConfigurationNow();
  const save = useGitlabProjectsSave(mayEdit);
  const slot = useWriteSlot<"save">();
  const [issue, setIssue] = useState<SaveIssue | null>(null);
  const saving = slot.holder !== null;
  const submit = (projects: GitlabProjectsSaveBody["projects"]): void => {
    const handle = choices.data?.handle;
    if (handle === undefined) return;
    const release = slot.take("save");
    if (release === null) return;
    setIssue(null);
    void save
      .mutateAsync({ environmentId, body: { handle, projects } })
      .then(() => {
        if (mayEdit()) onClose();
      })
      .catch(async (error: unknown) => {
        if (!mayEdit()) return;
        if (gitlabNeedsConnect(error)) {
          setIssue("connect");
          return;
        }
        if (
          !(error instanceof GitlabProjectsRefusal) ||
          error.code !== "revision_conflict"
        ) {
          setIssue("failed");
          return;
        }
        setIssue("changed");
        await choices.refetch();
      })
      .finally(release);
  };
  let body: ReactNode;
  if (issue === "connect" || gitlabNeedsConnect(choices.error))
    body = (
      <Unread onCancel={onClose}>
        <p role="status" className="text-ui-sm text-muted-foreground">
          {COPY.connect}
        </p>
      </Unread>
    );
  else if (choices.isError)
    body = (
      <Unread onCancel={onClose}>
        <TeamReadFailed
          message={COPY.unread}
          onRetry={() => void choices.refetch()}
        />
      </Unread>
    );
  else if (choices.isPending)
    body = (
      <Unread onCancel={onClose}>
        <MutedAgentSpinner />
      </Unread>
    );
  else
    body = (
      <ProjectChoices
        // Each read is a new list, also one that answers the same handle.
        key={choices.dataUpdatedAt}
        choices={choices.data}
        saving={saving}
        issue={issue}
        onCancel={onClose}
        onSave={submit}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        returnFocusTo={props.opener}
        closeDisabled={saving}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{COPY.title}</DialogTitle>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog while it has no list to tick. */
function Unread(props: {
  readonly onCancel: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <>
      {props.children}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onCancel}>
          {COPY.cancel}
        </Button>
      </DialogFooter>
    </>
  );
}

function ProjectChoices(props: {
  readonly choices: GitlabProjectChoicesResponse;
  readonly saving: boolean;
  readonly issue: SaveIssue | null;
  readonly onCancel: () => void;
  readonly onSave: (projects: GitlabProjectsSaveBody["projects"]) => void;
}): ReactNode {
  const { projects } = props.choices;
  const { saving } = props;
  // "All" is the person's own tick: every row ticked by hand leaves it off, so
  // nobody switches on later projects without asking for them.
  const [all, setAll] = useState(props.choices.all);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        projects
          .filter((project) => props.choices.all || project.selected)
          .map((project) => project.id),
      ),
  );
  const [search, setSearch] = useState("");
  // The list that replaced a refused save's has none of the person's ticks,
  // so saving it as it came would save nothing they chose.
  const [changed, setChanged] = useState(false);
  const wanted = search.trim().toLowerCase();
  const tickAll = (on: boolean): void => {
    setChanged(true);
    setAll(on);
    setTicked(on ? new Set(projects.map((project) => project.id)) : new Set());
  };
  const tick = (id: string, on: boolean): void => {
    setChanged(true);
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setTicked(next);
    if (!on) setAll(false);
  };
  return (
    <>
      <label className="flex cursor-pointer items-center gap-3 px-3 text-ui-sm font-medium">
        <Checkbox
          checked={all}
          disabled={saving}
          onCheckedChange={(on) => tickAll(on === true)}
        />
        {COPY.every}
      </label>
      {projects.length < SEARCH_FROM ? null : (
        <Input
          type="search"
          aria-label={COPY.search}
          placeholder={COPY.search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      <ul className="max-h-[50vh] min-h-0 overflow-y-auto rounded-md border py-1">
        {projects
          .filter((project) => project.name.toLowerCase().includes(wanted))
          .map((project) => (
            <li key={project.id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-ui-sm">
                <Checkbox
                  checked={ticked.has(project.id)}
                  disabled={saving}
                  onCheckedChange={(on) => tick(project.id, on === true)}
                />
                <span className="min-w-0 wrap-anywhere">{project.name}</span>
              </label>
            </li>
          ))}
      </ul>
      {props.choices.more && all ? (
        <p className="text-ui-sm text-muted-foreground">
          {COPY.more(projects.length)}
        </p>
      ) : null}
      {props.issue === "failed" || props.issue === "changed" ? (
        <p role="status" className="text-ui-sm text-destructive">
          {props.issue === "failed"
            ? GITLAB_PROJECTS_SAVE_FAILED
            : COPY.changed}
        </p>
      ) : null}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={props.onCancel}
        >
          {COPY.cancel}
        </Button>
        <Button
          type="button"
          disabled={
            (ticked.size === 0 && !all) ||
            (props.issue === "changed" && !changed)
          }
          aria-disabled={saving}
          onClick={() =>
            props.onSave(
              all
                ? { mode: "all" }
                : {
                    mode: "picked",
                    ids: projects
                      .filter((project) => ticked.has(project.id))
                      .map((project) => project.id),
                  },
            )
          }
        >
          {saving ? <MutedAgentSpinner /> : null}
          {COPY.save}
        </Button>
      </DialogFooter>
    </>
  );
}
