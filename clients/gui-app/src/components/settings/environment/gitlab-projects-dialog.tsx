import { useId, useState, type ReactNode } from "react";
import { GitlabProjectsRefusal } from "@traycer-clients/shared/environment/configuration-gitlab-projects";
import {
  carryGitlabDraft,
  gitlabDraftOf,
  gitlabDraftPick,
  gitlabGroupKey,
  gitlabProjectKey,
  gitlabProjectsSaveBody,
  type GitlabProjectDraft,
} from "@traycer/protocol/environment/gitlab-project-draft";
import {
  GITLAB_PROJECTS_COPY as COPY,
  gitlabSaveLabel,
  gitlabTakeOffQuestion,
  inGitlabGroup,
} from "@traycer/protocol/environment/gitlab-project-words";
import {
  unnamedGitlabProject,
  type GitlabProjectChoicesResponse,
  type GitlabProjectsInUse,
} from "@traycer/protocol/environment/gitlab-projects";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  gitlabNeedsConnect,
  useFoundGitlabProjects,
  useGitlabProjectChoicesQuery,
  useGitlabProjectsSave,
  useReplaceGitlabProjectChoices,
} from "@/hooks/environment/use-gitlab-projects";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { cn } from "@/lib/utils";
import { useCanEditConfigurationNow } from "./configuration-source";
import { dropSecondPress } from "./drop-second-press";
import {
  GitlabProjectsWindow,
  GitlabProjectsWindowFooter,
} from "./gitlab-projects-window";
import { TeamReadFailed } from "./team-read-failed";

const CANCEL = "Cancel";

type SaveIssue = "failed" | "changed" | "connect";

/** What a save agrees to before the person was asked anything. */
const NONE_IN_USE: GitlabProjectsInUse = { projectIds: [], bots: 0 };
const NO_ROWS: ReadonlySet<string> = new Set();

/** A save that waits for the person's answer. */
interface TakeOffQuestion {
  readonly draft: GitlabProjectDraft;
  readonly inUse: GitlabProjectsInUse;
  /** The button pressed, where focus returns. */
  readonly opener: HTMLButtonElement;
}

interface RefusedSave {
  readonly draft: GitlabProjectDraft;
  /** The list it was ticked on. */
  readonly from: GitlabProjectChoicesResponse;
}

/** Which projects a connected GitLab covers: all of them, or the ticked ones. */
export function GitlabProjectsDialog(props: {
  readonly environmentId: string;
  /** Who connected it. Null where the server doesn't say. */
  readonly account: string | null;
  readonly opener: HTMLButtonElement;
  readonly onClose: () => void;
}): ReactNode {
  const { environmentId, onClose } = props;
  const choices = useGitlabProjectChoicesQuery(environmentId);
  const replaceChoices = useReplaceGitlabProjectChoices(environmentId);
  const mayEdit = useCanEditConfigurationNow();
  const save = useGitlabProjectsSave(mayEdit);
  const slot = useWriteSlot<"save">();
  /** Null until the person changes something in the list as it was read. */
  const [edited, setEdited] = useState<GitlabProjectDraft | null>(null);
  /** The rows somebody else changed since the person opened the list. */
  const [changedRows, setChangedRows] = useState(NO_ROWS);
  const [issue, setIssue] = useState<SaveIssue | null>(null);
  const [question, setQuestion] = useState<TakeOffQuestion | null>(null);
  /** A refused save whose new list isn't here yet. */
  const [refused, setRefused] = useState<RefusedSave | null>(null);
  const saving = slot.holder !== null;
  const ask = (next: TakeOffQuestion | null): void => {
    // The second press of a double press must neither answer the question
    // nor reach the list behind it.
    dropSecondPress();
    setQuestion(next);
  };
  // Whichever read brings the new list, the ticks go with it.
  if (refused !== null && choices.isSuccess && choices.data !== refused.from) {
    setRefused(null);
    setEdited(carryGitlabDraft(refused.draft, refused.from, choices.data));
    setIssue("changed");
  }
  const showChanged = async (
    { changed }: GitlabProjectsRefusal,
    save: RefusedSave,
  ): Promise<void> => {
    setChangedRows(
      new Set([
        ...(changed?.changed.map(gitlabProjectKey) ?? []),
        ...(changed?.changedGroups.map(gitlabGroupKey) ?? []),
      ]),
    );
    setRefused(save);
    // An older server says only that the list changed.
    if (changed === null) await choices.refetch();
    else replaceChoices(changed.choices);
  };
  const submit = (
    draft: GitlabProjectDraft,
    agreed: GitlabProjectsInUse,
    opener: HTMLButtonElement,
  ): void => {
    const list = choices.data;
    if (list === undefined) return;
    const release = slot.take("save");
    if (release === null) return;
    setIssue(null);
    void save
      .mutateAsync({
        environmentId,
        body: gitlabProjectsSaveBody(list, draft, agreed),
      })
      .then((answer) => {
        if (!mayEdit()) return;
        if ("inUse" in answer) ask({ draft, inUse: answer.inUse, opener });
        else onClose();
      })
      .catch(async (error: unknown) => {
        if (!mayEdit()) return;
        if (gitlabNeedsConnect(error)) setIssue("connect");
        else if (error instanceof GitlabProjectsRefusal)
          await showChanged(error, { draft, from: list });
        else setIssue("failed");
      })
      .finally(release);
  };
  let body: ReactNode;
  if (issue === "connect" || gitlabNeedsConnect(choices.error))
    body = (
      <Unread onCancel={onClose}>
        <p role="status" className="text-ui-sm text-muted-foreground">
          {COPY.connectAgain}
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
        environmentId={environmentId}
        account={props.account}
        list={choices.data}
        draft={edited ?? gitlabDraftOf(choices.data)}
        changedRows={changedRows}
        saving={saving}
        issue={issue}
        onDraft={setEdited}
        onCancel={onClose}
        onSave={(draft, opener) => submit(draft, NONE_IN_USE, opener)}
      />
    );
  return (
    <GitlabProjectsWindow
      title={COPY.title}
      opener={props.opener}
      busy={saving}
      onClose={onClose}
    >
      {body}
      {question === null ? null : (
        <TakeOffDialog
          question={question}
          list={choices.data}
          onAnswer={(agreed) => {
            ask(null);
            if (agreed) submit(question.draft, question.inUse, question.opener);
          }}
        />
      )}
    </GitlabProjectsWindow>
  );
}

/** Asks before a save takes projects from the bots that hear them. */
function TakeOffDialog(props: {
  readonly question: TakeOffQuestion;
  readonly list: GitlabProjectChoicesResponse | undefined;
  readonly onAnswer: (agreed: boolean) => void;
}): ReactNode {
  const { inUse, opener } = props.question;
  const words = gitlabTakeOffQuestion({
    names: inUse.projectIds.map(
      (id) =>
        props.list?.projects.find((project) => project.id === id)?.name ??
        unnamedGitlabProject(id),
    ),
    bots: inUse.bots,
    stopsNew: inUse.stopsNew === true,
  });
  return (
    <ConfirmDestructiveDialog
      open
      phoneSheet
      onOpenChange={(open) => {
        if (!open) props.onAnswer(false);
      }}
      returnFocusTo={opener}
      title={words.title}
      description={words.effect}
      cascadeSummary={null}
      actionLabel={words.confirm}
      isPending={false}
      blockedReason={null}
      onConfirm={() => props.onAnswer(true)}
    />
  );
}

/** The window while it has no list to tick. */
function Unread(props: {
  readonly onCancel: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <>
      {props.children}
      <GitlabProjectsWindowFooter>
        <Button type="button" variant="outline" onClick={props.onCancel}>
          {CANCEL}
        </Button>
      </GitlabProjectsWindowFooter>
    </>
  );
}

const ROW =
  "flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-ui-sm pointer-coarse:min-h-11";

interface TickListProps {
  readonly environmentId: string;
  readonly account: string | null;
  readonly list: GitlabProjectChoicesResponse;
  readonly draft: GitlabProjectDraft;
  readonly changedRows: ReadonlySet<string>;
  readonly saving: boolean;
  readonly onDraft: (draft: GitlabProjectDraft) => void;
}

function ProjectChoices(
  props: TickListProps & {
    readonly issue: SaveIssue | null;
    readonly onCancel: () => void;
    readonly onSave: (
      draft: GitlabProjectDraft,
      opener: HTMLButtonElement,
    ) => void;
  },
): ReactNode {
  const { list, draft, saving, issue } = props;
  const { all } = draft;
  const { count } = gitlabDraftPick(draft, list);
  return (
    <>
      <div className="flex min-h-0 flex-col divide-y overflow-hidden rounded-lg border">
        <RadioGroup
          value={all ? "all" : "picked"}
          onValueChange={(value) =>
            props.onDraft({ ...draft, all: value === "all" })
          }
          disabled={saving}
          aria-label={COPY.title}
          className="shrink-0"
        >
          <div className="divide-y">
            <label className={ROW}>
              <RadioGroupItem value="all" />
              {COPY.every}
            </label>
            <label className={ROW}>
              <RadioGroupItem value="picked" />
              {COPY.picked}
            </label>
          </div>
        </RadioGroup>
        {all ? null : <TickList {...props} />}
      </div>
      {issue === "failed" || issue === "changed" ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {COPY[issue]}
        </p>
      ) : null}
      <GitlabProjectsWindowFooter>
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={props.onCancel}
        >
          {CANCEL}
        </Button>
        <Button
          type="button"
          disabled={saving || (!all && count === 0)}
          onClick={(event) => props.onSave(draft, event.currentTarget)}
        >
          {saving ? <MutedAgentSpinner /> : null}
          {gitlabSaveLabel(all ? null : count)}
        </Button>
      </GitlabProjectsWindowFooter>
    </>
  );
}

/** One row of the list: a project, or a group ticked as a whole. */
interface TickRow {
  readonly key: string;
  readonly name: string;
  /** How many projects a group holds. Null for a project. */
  readonly holds: number | null;
}

function TickList(props: TickListProps): ReactNode {
  const { list, draft, account } = props;
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const answered = useFoundGitlabProjects(props.environmentId, list, wanted);
  const groups = list.groups ?? [];
  const listed = [...list.projects, ...draft.found];
  const ids = new Set(listed.map(({ id }) => id));
  const matching = new Set(answered.projects.map(({ id }) => id));
  const found =
    wanted === "" ? [] : answered.projects.filter(({ id }) => !ids.has(id));
  const contains = (name: string): boolean =>
    name.toLowerCase().includes(wanted);
  const rows: readonly TickRow[] = [
    ...groups
      .filter(({ name }) => contains(name))
      .map(({ id, name, count }) => ({
        key: gitlabGroupKey(id),
        name,
        holds: count,
      })),
    ...[
      ...listed.filter(({ id, name }) => contains(name) || matching.has(id)),
      ...found,
    ].map(({ id, name }) => ({ key: gitlabProjectKey(id), name, holds: null })),
  ];
  const tickedGroups = groups.filter(({ id }) =>
    draft.ticked.has(gitlabGroupKey(id)),
  );
  const tick = (key: string, on: boolean): void => {
    const ticked = new Set(draft.ticked);
    if (on) ticked.add(key);
    else ticked.delete(key);
    props.onDraft({
      ...draft,
      ticked,
      found: [
        ...draft.found,
        ...found.filter(({ id }) => gitlabProjectKey(id) === key),
      ],
    });
  };
  return (
    <>
      <div className="shrink-0 px-3 py-2">
        <Input
          type="search"
          aria-label={COPY.searchLabel}
          placeholder={COPY.search(list.more ? null : list.projects.length)}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {rows.length === 0 ? (
        <NoRows
          searching={answered.searching}
          retry={answered.retry}
          line={
            wanted === "" ? COPY.noneMaintained(account) : COPY.noMatch(account)
          }
        />
      ) : (
        <ul className="min-h-11 divide-y overflow-y-auto overscroll-contain max-h-56">
          {rows.map((row) => {
            const held = inGitlabGroup(row.name, tickedGroups);
            return (
              <TickRowItem
                key={row.key}
                row={row}
                checked={held || draft.ticked.has(row.key)}
                disabled={held || props.saving}
                changed={props.changedRows.has(row.key)}
                onTick={(on) => tick(row.key, on)}
              />
            );
          })}
        </ul>
      )}
      {list.more && wanted === "" ? (
        <p className="shrink-0 px-3.5 py-2 text-ui-xs text-muted-foreground">
          {COPY.recent(list.projects.length)}
        </p>
      ) : null}
    </>
  );
}

function NoRows(props: {
  readonly searching: boolean;
  readonly retry: (() => void) | null;
  readonly line: string;
}): ReactNode {
  let shown: ReactNode = (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {props.line}
    </p>
  );
  if (props.searching) shown = <MutedAgentSpinner />;
  else if (props.retry !== null)
    shown = <TeamReadFailed message={COPY.unread} onRetry={props.retry} />;
  return <div className="px-3.5 py-2.5">{shown}</div>;
}

function TickRowItem(props: {
  readonly row: TickRow;
  readonly checked: boolean;
  readonly disabled: boolean;
  /** Somebody else changed it since this list was opened. */
  readonly changed: boolean;
  readonly onTick: (on: boolean) => void;
}): ReactNode {
  const { name, holds } = props.row;
  const note = useId();
  return (
    <li>
      <label className={cn(ROW, "pl-7")}>
        <Checkbox
          checked={props.checked}
          disabled={props.disabled}
          aria-label={name}
          aria-describedby={holds === null && !props.changed ? undefined : note}
          onCheckedChange={(on) => props.onTick(on === true)}
        />
        <span
          className={cn(
            "min-w-0 flex-1 wrap-anywhere",
            holds !== null && "font-semibold",
          )}
        >
          {name}
        </span>
        <span
          id={note}
          className="flex shrink-0 gap-2 text-ui-xs text-muted-foreground empty:hidden"
        >
          {holds === null ? null : <span>{COPY.group(holds)}</span>}
          {props.changed ? (
            <span className="text-warning-foreground">{COPY.changedMark}</span>
          ) : null}
        </span>
      </label>
    </li>
  );
}
