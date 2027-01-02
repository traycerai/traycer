import { ArrowRight, GitBranch, House, LockKeyhole } from "lucide-react";
import { useId, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup } from "@/components/ui/radio-group";
import { plural } from "@/lib/task-move/task-move-dependencies";
import {
  inMovePreview,
  type MoveFacts,
  type MoveTree,
  type OfflineAnswer,
} from "@/lib/task-move/task-move-facts";
import { listWords, savedOn } from "@/lib/task-move/task-move-overview";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import {
  CheckAgain,
  LabelledControl,
  ReviewRow,
  WarningLine,
  type RecheckProps,
} from "./task-move-review-row";
import { ReviewSetup } from "./task-move-review-setup";

export interface ReviewActions {
  readonly onPickTarget: (hostId: string) => void;
  readonly onOfflineAnswer: (
    chatId: string,
    answer: OfflineAnswer | undefined,
  ) => void;
  readonly onTogglePrivate: (chatId: string) => void;
  readonly onCheckAgain: () => void;
  readonly onSetupOpenChange: (open: boolean) => void;
  readonly onOpenConnectors: (checked: ReadonlySet<string>) => void;
  readonly onCancel: () => void;
  readonly onStart: () => void;
}

interface ReviewProps {
  readonly facts: MoveFacts;
  readonly taskId: string;
  readonly actions: ReviewActions;
  readonly setupOpen: boolean;
  readonly rechecking: boolean;
  readonly locked: boolean;
}

function botKey(tree: MoveTree): string {
  return `${tree.root.ownerUserId}\n${tree.root.chatId}`;
}

function BotName({
  taskId,
  tree,
}: {
  readonly taskId: string;
  readonly tree: MoveTree;
}): ReactNode {
  const { root } = tree;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <BotMascot
        taskId={taskId}
        chatId={root.chatId}
        appearance={root.appearance}
        size="xs"
      />
      <span>{root.title}</span>
    </span>
  );
}

function botNames(trees: readonly MoveTree[]): string {
  return trees.length > 2
    ? plural(trees.length, "bot", "bots")
    : listWords(trees.map((t) => t.root.title));
}

function blockedCopy(tree: MoveTree, facts: MoveFacts): string | null {
  if (tree.clash && !tree.offline) return "Another bot has the same ID.";
  const issue = tree.offline ? tree.offline.disabledBy : tree.problems.at(0);
  if (!issue) return null;
  switch (issue.reason) {
    case "owner-clash":
      return "Another bot has the same ID.";
    case "no-synced-copy": {
      const computer = facts.work.find(
        (c) => c.hostId === issue.chat.hostId,
      )?.label;
      return `No saved copy. Turn on ${computer ?? "its computer"} and check again.`;
    }
    case "too-large":
      return `${issue.chat.title} has too much history to move.`;
    case "kind-unsettled":
      return "Still saving. Turn on its computer and check again.";
    case "on-target-computer":
      return "Already on this computer.";
    case "repair-open":
    case "quarantined":
      return "Its saved copy is being repaired.";
    case "transfer-open":
      return "It hasn’t arrived on its computer yet.";
    default:
      return "Can’t move right now.";
  }
}

function radioValue(tree: MoveTree): string {
  if (tree.offline?.answer === "sync") return "move";
  return tree.canStay && tree.offline?.answer === "leave" ? "leave" : "";
}

function OfflineChoice(props: {
  readonly tree: MoveTree;
  readonly facts: MoveFacts;
  readonly locked: boolean;
  readonly onAnswer: ReviewActions["onOfflineAnswer"];
}): ReactNode {
  const { tree, facts } = props;
  const { root, offline, owner, ownerName } = tree;
  const id = useId();
  if (!offline) return null;
  const off = offline.hostId !== null;
  const computer =
    facts.work.find((c) => c.hostId === (offline.hostId ?? root.hostId))
      ?.label ?? "a computer";
  const reason = blockedCopy(tree, facts);
  const who = owner === "viewer" ? "me" : (ownerName ?? "its owner");
  return (
    <div
      data-testid="task-move-offline-choice"
      className="space-y-2 rounded-lg border p-3"
    >
      <p id={id} className="font-medium">
        {root.title}
        {off ? ` · ${computer} is off` : null}
      </p>
      <RadioGroup
        disabled={props.locked}
        aria-labelledby={id}
        value={radioValue(tree)}
        onValueChange={(value) => {
          if (value === "leave") props.onAnswer(root.chatId, value);
          if (value === "move")
            props.onAnswer(
              root.chatId,
              off ? { copyKey: tree.copyKey } : undefined,
            );
        }}
      >
        <LabelledControl
          label={
            off
              ? `Move ${root.title} ${savedOn(offline.publishedAt)}`
              : `Move ${root.title}`
          }
          sub={reason ?? (off ? "Newer messages are lost for good." : null)}
          testId={undefined}
          control={{
            kind: "radio",
            value: "move",
            disabled: props.locked || reason !== null,
          }}
        />
        <LabelledControl
          label={`Leave with ${who}`}
          sub={
            tree.canStay
              ? `Stays private on ${computer}.`
              : "This bot can’t be left behind."
          }
          testId={undefined}
          control={{
            kind: "radio",
            value: "leave",
            disabled: props.locked || !tree.canStay,
          }}
        />
      </RadioGroup>
    </div>
  );
}

function Goes(
  props: ReviewProps & {
    readonly moving: readonly MoveTree[];
    readonly defaultOpen: boolean;
  },
): ReactNode {
  const { facts, moving, taskId, actions } = props;
  const workers = moving.reduce((sum, t) => sum + t.members.length - 1, 0);
  const current = moving.filter((t) => t.fate.kind === "current");
  const saved = moving.filter((t) => t.fate.kind === "saved");
  const counts = [
    moving.length > 0 && plural(moving.length, "bot", "bots"),
    workers > 0 && plural(workers, "worker chat", "worker chats"),
    moving.length > 0 ? "all artifacts" : "All artifacts",
  ].filter(Boolean);
  const title =
    facts.direction === "team-to-person"
      ? "Comes to you"
      : `Goes to ${facts.teamName}`;
  const offline = facts.trees.filter((tree) => tree.offline);
  const here = facts.trees.filter((t) => t.fate.kind === "already-at-target");
  const left = facts.ready.missing.filter((m) => m.kind === "choice").length;
  return (
    <ReviewRow
      title={title}
      icon={<ArrowRight aria-hidden className="text-primary" />}
      defaultOpen={props.defaultOpen}
      summary={
        <>
          {counts.join(", ")}
          {left > 0 && (
            <WarningLine>
              {plural(left, "choice left", "choices left")}
            </WarningLine>
          )}
        </>
      }
    >
      {offline.map((tree) => (
        <OfflineChoice
          key={botKey(tree)}
          tree={tree}
          facts={facts}
          locked={props.locked}
          onAnswer={actions.onOfflineAnswer}
        />
      ))}
      {current.length > 0 && (
        <ul className="flex flex-wrap gap-x-3.5 gap-y-1.5">
          {current.map((tree) => (
            <li
              key={botKey(tree)}
              className="flex flex-wrap items-center gap-1.5"
            >
              <BotName taskId={taskId} tree={tree} />
              {tree.owner === "other" && (
                <span className="text-ui-xs text-muted-foreground">
                  Owned by {tree.ownerName ?? "another person"}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {saved.length > 0 && (
        <div>
          <p className="font-medium">Saved copies</p>
          {saved.map((tree) => (
            <div
              key={botKey(tree)}
              className="flex flex-wrap items-center gap-2"
            >
              <BotName tree={tree} taskId={taskId} />
              <span className="text-ui-xs text-muted-foreground">
                {tree.fate.kind === "saved" && savedOn(tree.fate.publishedAt)}
                {tree.owner === "other" &&
                  ` · Owned by ${tree.ownerName ?? "another person"}`}
              </span>
            </div>
          ))}
        </div>
      )}
      {here.map((tree) => {
        const labels = new Set(
          tree.members
            .map(
              (member) =>
                facts.now.computers.find((c) => c.hostId === member.hostId)
                  ?.label,
            )
            .filter((name): name is string => !!name),
        );
        return (
          <p
            key={botKey(tree)}
            className="text-[0.8125rem] leading-4.5 text-muted-foreground"
          >
            {facts.direction === "team-to-person"
              ? "Your"
              : `${facts.teamName}’s`}{" "}
            own {tree.root.title} stays{" "}
            {labels.size ? `on ${listWords([...labels])}` : "where it is"}.
          </p>
        );
      })}
      {!offline.length && !moving.length && !here.length && (
        <p>No bots move.</p>
      )}
      {facts.activeTurns.length > 0 && (
        <p>Active answers need to finish or be stopped.</p>
      )}
    </ReviewRow>
  );
}

type Work = MoveFacts["work"][number];
function dirty(folder: Work["folders"][number]): boolean {
  return folder.uncommittedFiles > 0 || folder.unpushedCommits > 0;
}

function WorkList({
  work,
  ...check
}: RecheckProps & { readonly work: Work }): ReactNode {
  let status = null;
  if (work.state === "off") status = "Off, not checked";
  else if (work.status === "clean") status = "Nothing to push";
  else if (work.status === "unchecked" || work.truncated)
    status = "Couldn’t check everything";
  return (
    <div
      role="group"
      aria-label={work.label ?? "Another computer"}
      className="divide-y rounded-lg border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-lg bg-foreground/3 px-3.5 py-2">
        <div>
          <span className="font-semibold">
            {work.label ?? "Another computer"}
          </span>{" "}
          <span className="text-ui-xs text-muted-foreground">{status}</span>
        </div>
        <CheckAgain {...check} />
      </div>
      {work.folders
        .filter((f) => dirty(f) || f.checkFailed)
        .map((folder) => {
          const { uncommittedFiles: files, unpushedCommits: commits } = folder;
          const details = [
            files > 0 && plural(files, "uncommitted file", "uncommitted files"),
            commits >= 100
              ? "100+ unpushed commits"
              : commits > 0 &&
                plural(commits, "unpushed commit", "unpushed commits"),
            folder.checkFailed && "Couldn’t check everything",
          ].filter(Boolean);
          return (
            <div
              key={folder.folderPath}
              className="flex flex-wrap items-center gap-2 px-3.5 py-2"
            >
              <GitBranch aria-hidden className="size-4" />
              {workspaceFolderName(folder.folderPath)}
              <span className="text-ui-xs text-muted-foreground">
                {details.join(", ")}
              </span>
            </div>
          );
        })}
    </div>
  );
}

function staySummary(facts: MoveFacts) {
  const source = facts.now.owners?.[0];
  const others = facts.otherPrivateChats ?? 0;
  const shared = others > 0 || facts.trees.some((t) => t.owner === "other");
  const fallback = shared ? "Stays behind" : "Stays with you";
  const title =
    source?.kind === "team" && source.name
      ? `Stays in ${source.name}`
      : fallback;
  const folders = facts.work.flatMap((c) => c.folders).filter(dirty);
  const computers = facts.work.map((c) => c.label ?? "another computer");
  const files = computers.length
    ? `Bot folders and files on ${computers.length > 2 ? String(computers.length) + " computers" : listWords(computers)}`
    : null;
  const privateCount =
    others > 0
      ? plural(
          others,
          "private chat stays with its owner",
          "private chats stay with their owners",
        )
      : null;
  return { title, folders, files, privateCount, others };
}

function Stays(
  props: ReviewProps & { readonly staying: readonly MoveTree[] },
): ReactNode {
  const { facts, staying, taskId } = props;
  const { title, folders, files, privateCount, others } = staySummary(facts);
  if (!files && !staying.length && !privateCount) return null;
  return (
    <ReviewRow
      icon={<House aria-hidden className="text-muted-foreground" />}
      title={title}
      summary={
        <>
          {staying.length > 0 && (
            <span className="block">{botNames(staying)}, private</span>
          )}
          {privateCount ? <span className="block">{privateCount}</span> : null}
          {files ? (
            <span
              className={
                staying.length || others
                  ? "block text-ui-xs text-muted-foreground"
                  : undefined
              }
            >
              {files}
            </span>
          ) : null}
          {folders.length > 0 && (
            <span className="mt-0.75 flex items-center gap-1.5 text-[0.8125rem] leading-4.5 text-warning-foreground">
              <GitBranch aria-hidden className="size-3.5 shrink-0" />
              Unpushed work in {plural(folders.length, "folder", "folders")}
            </span>
          )}
        </>
      }
    >
      {staying.length > 0 && (
        <ul className="flex flex-wrap gap-x-3.5 gap-y-1.5">
          {staying.map((tree) => {
            const lost = facts.access.losses?.some(
              (l) => l.kind === "person" && l.userId === tree.root.ownerUserId,
            );
            const reason = blockedCopy(tree, facts);
            return (
              <li
                key={botKey(tree)}
                className="flex flex-wrap items-center gap-2"
              >
                <BotName tree={tree} taskId={taskId} />
                {tree.owner === "other" && (
                  <span>
                    Stays with {tree.ownerName ?? "its owner"}.
                    {lost ? " They won’t be able to open it." : null}
                  </span>
                )}
                {reason ? <WarningLine>{reason}</WarningLine> : null}
              </li>
            );
          })}
        </ul>
      )}
      {facts.work.map((work) => (
        <WorkList
          key={work.hostId}
          work={work}
          locked={props.locked}
          rechecking={props.rechecking}
          onCheckAgain={props.actions.onCheckAgain}
        />
      ))}
      {files ? (
        <p className="text-[0.8125rem] leading-4.5 text-muted-foreground">
          Files don’t move. Push what{" "}
          {facts.direction === "team-to-person"
            ? "you need"
            : `${facts.teamName} needs`}
          .
        </p>
      ) : null}
    </ReviewRow>
  );
}

function selected(tree: MoveTree): boolean {
  return (
    inMovePreview(tree) ||
    (tree.fate.kind === "stays" && tree.fate.reason === "choice")
  );
}

function PrivateBots(
  props: ReviewProps & { readonly available: readonly MoveTree[] },
): ReactNode {
  const { facts, available, actions } = props;
  const added = available.filter(
    (t) => t.fate.kind === "current" || t.fate.kind === "saved",
  );
  const visibility = `Everyone in ${facts.teamName} can read`;
  return (
    <ReviewRow
      title="Add private bots"
      icon={<LockKeyhole aria-hidden className="text-muted-foreground" />}
      summary={
        added.length > 0 ? (
          <>
            {botNames(added)}
            <WarningLine>
              {visibility} {added.length === 1 ? "it" : "them"}
            </WarningLine>
          </>
        ) : (
          "None added"
        )
      }
    >
      <p className="font-semibold">{visibility} what you add</p>
      <div className="divide-y rounded-lg border">
        {available.map((tree) => {
          const checked = selected(tree);
          const destination =
            checked && tree.offline?.answer !== "leave"
              ? `Goes to ${facts.teamName}`
              : "Stays with you, private";
          const reason = blockedCopy(tree, facts);
          return (
            <label
              key={botKey(tree)}
              className="flex cursor-pointer flex-wrap items-center gap-2.5 px-3.5 py-2.5"
            >
              <Checkbox
                disabled={props.locked}
                checked={checked}
                onCheckedChange={() =>
                  actions.onTogglePrivate(tree.root.chatId)
                }
              />
              <BotName tree={tree} taskId={props.taskId} />
              <span className="text-ui-xs text-muted-foreground">
                {tree.members.length > 1 &&
                  `${plural(tree.members.length - 1, "worker chat", "worker chats")} · `}
                {reason ??
                  (checked && tree.offline?.answer === null
                    ? "Choose in Goes"
                    : destination)}
              </span>
            </label>
          );
        })}
      </div>
    </ReviewRow>
  );
}

export function ReviewRows(
  props: ReviewProps & { readonly confirmedCopies: ReadonlySet<string> },
): ReactNode {
  const { facts, actions } = props;
  const moving = facts.trees.filter(
    (t) => t.fate.kind === "current" || t.fate.kind === "saved",
  );
  const staying = facts.trees.filter(
    (t) => t.fate.kind === "stays" && !inMovePreview(t),
  );
  const available = facts.trees.filter(
    (t) =>
      t.root.isPrivate &&
      t.owner === "viewer" &&
      t.fate.kind !== "already-at-target" &&
      (selected(t) || !blockedCopy(t, facts)),
  );
  const open =
    facts.trees.some((tree) => tree.offline !== null) ||
    (!props.setupOpen &&
      !available.length &&
      !staying.length &&
      moving.length <= 3 &&
      moving.every((t) => t.fate.kind === "current") &&
      !facts.work.some((w) => w.status === "dirty") &&
      !facts.setup.slackImpacts.some((row) => row.canConnectToPrevent));
  return (
    <div className="divide-y overflow-clip rounded-[0.625rem] border text-sm leading-5">
      <Goes {...props} moving={moving} defaultOpen={open} />
      <Stays {...props} staying={staying} />
      {available.length > 0 && <PrivateBots {...props} available={available} />}
      {moving.length > 0 && (
        <ReviewSetup
          facts={facts}
          open={props.setupOpen}
          onOpenChange={actions.onSetupOpenChange}
          onOpenConnectors={() =>
            actions.onOpenConnectors(props.confirmedCopies)
          }
          locked={props.locked}
          rechecking={props.rechecking}
          onCheckAgain={actions.onCheckAgain}
        />
      )}
    </div>
  );
}
