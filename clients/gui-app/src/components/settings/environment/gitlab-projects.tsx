import { useState, type ReactNode } from "react";
import { GitlabProjectsRefusal } from "@traycer-clients/shared/environment/configuration-gitlab-projects";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  unnamedGitlabProject,
  type GitlabFoundProject,
  type GitlabProjectChoicesResponse,
  type GitlabProjectsInUse,
  type GitlabProjectsResponse,
  type GitlabProjectsSaveBody,
} from "@traycer/protocol/environment/gitlab-projects";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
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
  useFoundGitlabProjects,
  useGitlabProjectChoicesQuery,
  useGitlabProjectsQuery,
  useGitlabProjectsSave,
} from "@/hooks/environment/use-gitlab-projects";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useCanEditConfigurationNow } from "./configuration-source";
import { ConnectorCountButton } from "./connector-count-button";
import { dropSecondPress } from "./drop-second-press";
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
  remove: "Remove",
  removeTitle: (names: readonly string[]) =>
    names.length === 1
      ? `Remove ${names[0]}?`
      : `Remove ${names.length} projects?`,
  removeEffect: ({ projectIds, bots }: GitlabProjectsInUse) =>
    `${bots === 1 ? "1 bot stops" : `${bots} bots stop`} hearing ${projectIds.length === 1 ? "this project" : "them"}.`,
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
      key={environmentId}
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
  const projects = useGitlabProjectsQuery(props.environmentId);
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  // A reread that fails keeps the last count, and with it an open list.
  const count = projects.data ?? null;
  const open = props.canEdit && count !== null;
  // Only a press opens the list: one that closed under the person stays closed.
  if (opener !== null && !open) setOpener(null);
  if (count === null) return null;
  return (
    <div className="flex">
      <ConnectorCountButton
        label={countLabel(count)}
        onPress={props.canEdit ? setOpener : null}
        disabled={props.held}
        describedBy={undefined}
      />
      {open && opener !== null ? (
        <GitlabProjectsDialog
          environmentId={props.environmentId}
          opener={opener}
          onClose={() => setOpener(null)}
        />
      ) : null}
    </div>
  );
}

type SaveIssue = "failed" | "changed" | "connect";

/** What a save agrees to before the person was asked anything. */
const NONE_IN_USE: GitlabProjectsInUse = { projectIds: [], bots: 0 };

/** A save that waits for the person's answer. */
interface RemovalQuestion {
  readonly projects: GitlabProjectsSaveBody["projects"];
  readonly inUse: GitlabProjectsInUse;
  /** The button pressed, where focus returns. */
  readonly opener: HTMLButtonElement;
}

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
  const [question, setQuestion] = useState<RemovalQuestion | null>(null);
  const ask = (next: RemovalQuestion | null): void => {
    // The second press of a double press must neither answer the question
    // nor reach the list behind it.
    dropSecondPress();
    setQuestion(next);
  };
  const saving = slot.holder !== null;
  const submit = (
    projects: GitlabProjectsSaveBody["projects"],
    agreed: GitlabProjectsInUse,
    opener: HTMLButtonElement,
  ): void => {
    const handle = choices.data?.handle;
    if (handle === undefined) return;
    const release = slot.take("save");
    if (release === null) return;
    setIssue(null);
    void save
      .mutateAsync({
        environmentId,
        body: { handle, projects, agreed },
      })
      .then((answer) => {
        if (!mayEdit()) return;
        if ("inUse" in answer) ask({ projects, inUse: answer.inUse, opener });
        else onClose();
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
        environmentId={environmentId}
        choices={choices.data}
        saving={saving}
        issue={issue}
        onCancel={onClose}
        onSave={(projects, opener) => submit(projects, NONE_IN_USE, opener)}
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
        {question === null ? null : (
          <ConfirmDestructiveDialog
            open
            onOpenChange={(open) => {
              if (!open) ask(null);
            }}
            returnFocusTo={question.opener}
            title={COPY.removeTitle(
              question.inUse.projectIds.map(
                (id) =>
                  choices.data?.projects.find((project) => project.id === id)
                    ?.name ?? unnamedGitlabProject(id),
              ),
            )}
            description={COPY.removeEffect(question.inUse)}
            cascadeSummary={null}
            actionLabel={COPY.remove}
            isPending={false}
            blockedReason={null}
            onConfirm={() => {
              ask(null);
              submit(question.projects, question.inUse, question.opener);
            }}
          />
        )}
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
  readonly environmentId: string;
  readonly choices: GitlabProjectChoicesResponse;
  readonly saving: boolean;
  readonly issue: SaveIssue | null;
  readonly onCancel: () => void;
  readonly onSave: (
    projects: GitlabProjectsSaveBody["projects"],
    opener: HTMLButtonElement,
  ) => void;
}): ReactNode {
  const { projects: offered } = props.choices;
  const { saving } = props;
  // "All" is the person's own tick: every row ticked by hand leaves it off, so
  // nobody switches on later projects without asking for them.
  const [all, setAll] = useState(props.choices.all);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        offered
          .filter((project) => props.choices.all || project.selected)
          .map((project) => project.id),
      ),
  );
  const [search, setSearch] = useState("");
  // Found ones that were ticked stay in the list once the search is over.
  const [kept, setKept] = useState<readonly GitlabFoundProject[]>([]);
  // The list that replaced a refused save's has none of the person's ticks,
  // so saving it as it came would save nothing they chose.
  const [changed, setChanged] = useState(false);
  const wanted = search.trim().toLowerCase();
  const projects = [...offered, ...kept];
  const listed = new Set(projects.map((project) => project.id));
  const answered = useFoundGitlabProjects(
    props.environmentId,
    props.choices,
    wanted,
  );
  const matching = new Set(answered.map((project) => project.id));
  const found =
    wanted === "" ? [] : answered.filter((project) => !listed.has(project.id));
  const tickAll = (on: boolean): void => {
    setChanged(true);
    setAll(on);
    setTicked(on ? new Set(projects.map((project) => project.id)) : new Set());
  };
  const tick = (id: string, on: boolean): void => {
    setChanged(true);
    // Under "all" the found ones show as ticked, so they are.
    const next = new Set([
      ...ticked,
      ...(all ? found.map((project) => project.id) : []),
    ]);
    if (on) next.add(id);
    else next.delete(id);
    setTicked(next);
    setKept([
      ...kept,
      ...found.filter((project) => project.id === id || next.has(project.id)),
    ]);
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
      {offered.length < SEARCH_FROM && !props.choices.more ? null : (
        <Input
          type="search"
          aria-label={COPY.search}
          placeholder={COPY.search}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      <ul className="max-h-[50vh] min-h-0 overflow-y-auto rounded-md border py-1">
        {[
          ...projects.filter(
            (project) =>
              project.name.toLowerCase().includes(wanted) ||
              matching.has(project.id),
          ),
          ...found,
        ].map((project) => (
          <li key={project.id}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-ui-sm">
              <Checkbox
                checked={all || ticked.has(project.id)}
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
          {COPY.more(offered.length)}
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
            saving ||
            (ticked.size === 0 && !all) ||
            (props.issue === "changed" && !changed)
          }
          onClick={(event) =>
            props.onSave(
              all
                ? { mode: "all" }
                : {
                    mode: "picked",
                    ids: projects
                      .filter((project) => ticked.has(project.id))
                      .map((project) => project.id),
                  },
              event.currentTarget,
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
