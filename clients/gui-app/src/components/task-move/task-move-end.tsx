import {
  Bot,
  Check,
  Folder,
  Info,
  Laptop,
  KeyRound,
  Plug,
  Server,
  TriangleAlert,
  Undo2,
  User,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSendTaskMoveRequest } from "@/hooks/task-move/use-task-move-calls";
import type { TaskMoveProgressContext } from "@/hooks/task-move/use-task-move-progress";
import {
  plural,
  type TaskMovePostMoveSetupModel,
  type PostMoveSetupItem,
} from "@/lib/task-move/task-move-dependencies";
import {
  destinationComputer,
  endComputer,
  movedTrees,
  reviewedTeam,
  waitingForTarget,
  type MoveResult,
} from "@/lib/task-move/task-move-end";
import { type MoveFacts, type MoveTree } from "@/lib/task-move/task-move-facts";
import {
  listWords,
  savedDate,
  staySummary,
} from "@/lib/task-move/task-move-overview";
import { cn } from "@/lib/utils";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { Names, Principals } from "./task-move-comparison";
import {
  MoveRoute,
  TaskMoveFrame,
  type TaskMoveRoute,
} from "./task-move-frame";
import { BotName } from "./task-move-review";
import { SetupItem } from "./task-move-review-setup";
import {
  TaskMoveSetup,
  type TaskMoveSetupStripActions,
} from "./task-move-setup-strip";
import type { TaskMoveSurfaceLayer } from "./task-move-moving";

interface EndProps {
  readonly Surface: typeof TaskMoveSurfaceLayer;
  readonly taskId: string;
  readonly taskTitle: string;
  readonly route: TaskMoveRoute;
  readonly move: TaskMove;
  readonly facts: MoveFacts;
  readonly computerLabel?: string;
  readonly offlineSource: string | null;
  readonly onClose: () => void;
}
interface EndSetup {
  readonly waiting: boolean;
  readonly setup: TaskMovePostMoveSetupModel;
  readonly actions: TaskMoveSetupStripActions;
}

function Fact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[min(40%,7rem)_minmax(0,1fr)] gap-3.5 px-3.5 py-2 @min-[31rem]:grid-cols-[8.25rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function SavedCopies({
  saved,
  taskId,
}: {
  readonly saved: readonly MoveTree[];
  readonly taskId: string;
}) {
  if (!saved.length) return null;
  const rows = saved.map((tree) => {
    const date = tree.fate.kind === "saved" ? tree.fate.publishedAt : null;
    return (
      <div
        key={tree.root.chatId}
        className="flex flex-wrap items-center gap-x-2"
      >
        {saved.length > 2 ? (
          <BotName tree={tree} taskId={taskId} />
        ) : (
          tree.root.title
        )}
        {date !== null && (
          <span className="text-[0.8125rem] font-normal text-muted-foreground">
            {saved.length > 2 && "Saved "}
            {savedDate(date)}
          </span>
        )}
      </div>
    );
  });
  return (
    <Fact label="Saved copies">
      {saved.length > 2 ? (
        <details>
          <summary className="w-fit cursor-pointer list-none rounded-sm underline decoration-dotted focus-visible:outline-2 focus-visible:outline-ring underline-offset-3">
            {plural(saved.length, "bot", "bots")}
          </summary>
          {rows}
        </details>
      ) : (
        rows
      )}
      <span className="mt-1 flex items-start gap-1.5 text-[0.8125rem] font-normal text-warning-foreground">
        <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        Their newer messages are lost for good
      </span>
    </Fact>
  );
}

function Stayed({
  facts,
  bots,
}: {
  readonly facts: MoveFacts;
  readonly bots: readonly MoveTree[];
}) {
  const { title, folders, privateCount } = staySummary(facts);
  const moved = new Set(bots);
  const staying = facts.trees.filter(
    (t) => t.fate.kind === "stays" && !moved.has(t),
  );
  if (!folders.length && !staying.length && !privateCount) return null;
  const names = staying.map((t) => t.root.title);
  const nowPrivate = staying.every((t) => !t.root.isPrivate);
  return (
    <Fact label={title.replace(/^Stays/, "Stayed")}>
      {names.length > 0 && (
        <>
          <span className="[&>details]:inline-block">
            <Names
              names={names}
              count={plural(names.length, "private bot", "private bots")}
            />
          </span>
          {names.length <= 2 && (nowPrivate ? ", now private" : ", private")}
        </>
      )}
      {privateCount ? (
        <div>
          {plural(
            facts.otherPrivateChats ?? 0,
            "private chat stayed with its owner",
            "private chats stayed with their owners",
          )}
        </div>
      ) : null}
      {folders.length > 0 && (
        <>
          {names.length && !privateCount ? ", " : ""}unpushed work in{" "}
          {plural(folders.length, "folder", "folders")}
        </>
      )}
    </Fact>
  );
}

function ChooseFolders({
  bots,
  open,
}: {
  readonly bots: readonly MoveTree[];
  readonly open: (id: string) => void;
}) {
  if (bots.length === 1)
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Choose: Bot folders"
        onClick={() => open(bots[0].root.chatId)}
      >
        Choose
      </Button>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Choose: Bot folders"
        >
          Choose
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {bots.map(({ root }) => (
          <DropdownMenuItem
            key={root.chatId}
            onSelect={() => open(root.chatId)}
          >
            {root.title}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LiveItem({
  item,
  actions,
}: {
  readonly item: PostMoveSetupItem;
  readonly actions: TaskMoveSetupStripActions;
}) {
  if (item.kind === "paused-binding")
    return (
      <SetupItem
        icon={<Zap aria-hidden />}
        name={[item.providerLabel, item.scopeLabel].filter(Boolean).join(" ")}
        bots={[item.bot]}
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={(event) =>
            actions.onOpenBotSettings(item, event.currentTarget)
          }
        >
          Bot Settings
        </Button>
      </SetupItem>
    );
  if (item.kind === "physical-secret")
    return (
      <SetupItem
        icon={<KeyRound aria-hidden />}
        name={item.key}
        bots={item.bots}
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => actions.onOpenBot(item.primaryChatId)}
        >
          Open bot
        </Button>
      </SetupItem>
    );
  const connector = item.kind === "mcp";
  const name = connector ? item.name : item.key;
  const action = connector ? "Connect" : "Add";
  return (
    <SetupItem
      icon={connector ? <Plug aria-hidden /> : <KeyRound aria-hidden />}
      name={name}
      bots={item.bots}
    >
      {item.canEdit ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${action}: ${name}`}
          onClick={connector ? actions.onOpenConnectors : actions.onOpenSecrets}
        >
          {action}
        </Button>
      ) : (
        item.readOnlyLine
      )}
    </SetupItem>
  );
}

function renamedTeam(side: MoveFacts["after"], name: string) {
  const owners = side.owners?.map((person) => ({ ...person, name })) ?? null;
  return { ...side, owners, readers: owners };
}

function Ownership(props: EndProps & { readonly waiting: boolean }) {
  const { facts, move, waiting } = props;
  const owner = props.route.to;
  const team = owner?.kind === "team" ? owner.name : null;
  const sameTeam = reviewedTeam(move, facts);
  const personal = owner?.kind === "personal";
  const sameOwner =
    sameTeam || (personal && facts.direction === "team-to-person");
  const after = sameTeam && team ? renamedTeam(facts.after, team) : facts.after;
  return (
    <>
      {sameOwner ? (
        <>
          <Fact label="Owns and pays">
            <Principals side={after} field="owners" now={false} />
          </Fact>
          <Fact label="Can open it">
            <Principals side={after} field="readers" now={false} />
          </Fact>
          {!waiting && (
            <Fact label="Can move it">
              <Principals side={after} field="canMove" now={false} />
            </Fact>
          )}
        </>
      ) : (
        owner &&
        owner.kind !== "loading" && (
          <Fact label="Owns and pays">{personal ? "You" : owner.name}</Fact>
        )
      )}
    </>
  );
}

function NextSteps(
  props: EndProps &
    EndSetup & {
      readonly bots: readonly MoveTree[];
      readonly computer: string | null;
    },
) {
  const { move, facts, setup, actions, bots, waiting, computer } = props;
  if (!bots.length && !setup.items.length) return null;
  const target = endComputer(move, facts);
  const count = plural(bots.length, "bot", "bots");
  const location = computer ? `${count} on ${computer}` : count;
  const model =
    target && target.hostId === facts.target?.hostId
      ? (facts.missingAccounts ?? []).filter((bot) =>
          bots.some((t) => t.root.chatId === bot.chatId),
        )
      : [];
  return (
    <section className="space-y-4">
      <h3 className="text-base font-semibold">Set up next</h3>
      <ul className="divide-y rounded-lg border [&_button]:text-foreground [&_[data-slot=setup-bots]]:block">
        {bots.length > 0 && (
          <SetupItem
            icon={<Folder aria-hidden />}
            name="Bot folders"
            bots={[]}
            detail={
              waiting ? "In the task, when the bots have arrived" : location
            }
          >
            {!waiting && <ChooseFolders bots={bots} open={actions.onOpenBot} />}
          </SetupItem>
        )}
        {model.length > 0 && (
          <SetupItem icon={<Bot aria-hidden />} name="Model" bots={model}>
            {model.length === 1
              ? "Asks on its next message"
              : "Ask on their next message"}
          </SetupItem>
        )}
        {setup.items.map((item) => (
          <LiveItem key={item.id} item={item} actions={actions} />
        ))}
      </ul>
    </section>
  );
}

function arrivalLine(count: number, computer: string | null, waiting: boolean) {
  if (!count || !computer) return null;
  if (waiting) return `Its bots arrive when ${computer} is on.`;
  return `${plural(count, "bot", "bots")} moved to ${computer}.`;
}

function Moved(props: EndProps & EndSetup) {
  const { move, facts, waiting } = props;
  const bots = movedTrees(move, facts);
  const count = plural(bots.length, "bot", "bots");
  const target = endComputer(move, facts);
  const computer = destinationComputer(move, facts, props.computerLabel);
  const sources = facts.work.map((c) => c.label ?? "another computer");
  const other = facts.after.computers
    .filter((c) => c.hostId !== facts.target?.hostId)
    .map((c) => c.label ?? "another computer");
  const computers = bots.length && computer ? [computer, ...other] : other;
  const owner = props.route.to;
  const personal = owner?.kind === "personal";
  const ownerTitle =
    owner?.kind === "team" ? `${owner.name} owns it now` : "The task has moved";
  const copied = new Set(
    move.chats.filter((c) => c.sourceHostId === null).map((c) => c.chatId),
  );
  return (
    <>
      <Hero success title={personal ? "It’s yours now" : ownerTitle}>
        {arrivalLine(bots.length, computer, waiting)}
      </Hero>
      <dl className="divide-y overflow-clip rounded-[0.625rem] border">
        <Ownership {...props} />
        {computers.length > 0 && (
          <Fact label="Bots run on">
            {listWords(computers)}
            {waiting ? (
              <div className="flex items-center gap-1.5 text-[0.8125rem] font-normal text-muted-foreground">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full border border-muted-foreground"
                />
                Offline. {count} waiting.
              </div>
            ) : null}
            {target?.sandbox ? (
              <div className="text-[0.8125rem] font-normal text-muted-foreground">
                {waiting
                  ? "Moving won’t wake it. The first message to a bot does. "
                  : null}
                Uses {personal ? "your" : "team"} credits while awake.
              </div>
            ) : null}
          </Fact>
        )}
        <SavedCopies
          saved={bots.filter((t) => copied.has(t.root.chatId))}
          taskId={props.taskId}
        />
        <Stayed facts={facts} bots={bots} />
      </dl>
      <NextSteps {...props} bots={bots} computer={computer} />
      <FolderNote sources={bots.length ? sources : []} waiting={waiting} />
    </>
  );
}

function Hero({
  success,
  title,
  children,
}: {
  readonly success: boolean;
  readonly title: string;
  readonly children: ReactNode;
}) {
  const Icon = success ? Check : Undo2;
  return (
    <div
      role={success ? "status" : "alert"}
      className="flex items-center gap-3.5 py-1.5"
    >
      <span
        className={cn(
          "grid size-11 shrink-0 place-items-center rounded-[0.625rem]",
          success ? "bg-success/20 text-success-foreground" : "bg-foreground/8",
        )}
      >
        <Icon aria-hidden className="size-5.5" />
      </span>
      <div>
        <h3 className="text-[1.1875rem] leading-6.5 font-semibold text-balance">
          {title}
        </h3>
        <DialogDescription>{children}</DialogDescription>
      </div>
    </div>
  );
}

function FailureReason({
  move,
  facts,
  offlineSource,
  computerLabel,
  route,
}: EndProps) {
  const sources = new Set(move.chats.map((c) => c.sourceHostId));
  const turnOn = facts.now.computers.filter(
    (c) => sources.has(c.hostId) && c.label,
  );
  const target = move.chats.length
    ? destinationComputer(move, facts, computerLabel)
    : null;
  const team = route.to?.kind === "team" ? route.to.name : null;
  const hasChecks = turnOn.length > 0 || target || team;
  return (
    <section className="space-y-4">
      {offlineSource ? (
        <>
          <h3 className="text-base font-semibold">Why it stopped</h3>
          <div className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-3">
            <TriangleAlert
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-warning-foreground"
            />
            <div>
              <p className="font-semibold">{offlineSource} went offline</p>
              Turn it on, then try again.
            </div>
          </div>
        </>
      ) : (
        <>
          <h3 className="text-base font-semibold">
            {hasChecks
              ? "We don’t know why. Before you try again:"
              : "We don’t know why."}
          </h3>
          {hasChecks ? (
            <ul className="divide-y rounded-lg border font-medium [&>li]:flex [&>li]:items-center [&>li]:gap-2.5 [&>li]:px-3.5 [&>li]:py-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
              {turnOn.map((c) => (
                <li key={c.hostId}>
                  <Laptop aria-hidden />
                  Turn on {c.label}
                </li>
              ))}
              {target ? (
                <li>
                  <Server aria-hidden />
                  Turn on {target}, or choose another computer
                </li>
              ) : null}
              {team ? (
                <li>
                  <User aria-hidden />
                  Ask an admin whether you can still add tasks to {team}
                </li>
              ) : null}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

function Failed(props: EndProps) {
  const { facts } = props;
  const hosts = facts.now.computers.map((c) => c.label ?? "another computer");
  return (
    <>
      <Hero success={false} title="Everything is back as it was">
        Nothing is lost. You can work in the task again.
      </Hero>
      <FailureReason {...props} />
      <dl className="divide-y overflow-clip rounded-[0.625rem] border">
        {facts.now.owners ? (
          <Fact label="Owns and pays">
            <Principals side={facts.now} field="owners" now />
          </Fact>
        ) : null}
        <Fact label="Can open it">The same people and links as before</Fact>
        {hosts.length > 0 && (
          <Fact label="Bots run on">{listWords(hosts)}</Fact>
        )}
      </dl>
    </>
  );
}

interface Retry {
  readonly onRetry: (() => void) | null;
}

function EndFrame(props: EndProps & Retry & { readonly children: ReactNode }) {
  const failed = props.move.state === "cancelled";
  return (
    <props.Surface onHide={props.onClose}>
      <TaskMoveFrame
        title={
          failed ? "The move didn’t finish" : `“${props.taskTitle}” has moved`
        }
        subtitle={<MoveRoute {...props.route} />}
        bodyTestId="task-move-end"
        strip={null}
        footer={
          <>
            <Button
              type="button"
              variant={props.onRetry ? "ghost" : "default"}
              onClick={props.onClose}
            >
              {failed ? "Close" : "Done"}
            </Button>
            {props.onRetry ? (
              <Button type="button" onClick={props.onRetry}>
                Try again
              </Button>
            ) : null}
          </>
        }
      >
        <div
          data-slot="move-result"
          className="flex flex-1 flex-col gap-4 text-sm leading-5"
        >
          {props.children}
        </div>
      </TaskMoveFrame>
    </props.Surface>
  );
}

export function TaskMoveEndView(props: EndProps & EndSetup & Retry) {
  return (
    <EndFrame {...props}>
      {props.move.state === "cancelled" ? (
        <Failed {...props} />
      ) : (
        <Moved {...props} />
      )}
    </EndFrame>
  );
}

function FailedEnd(props: EndProps) {
  const { taskId, taskTitle, move, route } = props;
  const team = move.to.kind === "team" ? move.to : move.from;
  const place = move.to.kind === "team" ? route.to : route.from;
  const target = {
    taskId,
    taskTitle,
    environmentId: team.kind === "team" ? team.environmentId : "",
    teamName: place?.kind === "team" ? place.name : "the team",
  };
  const { viewerId, request } = useSendTaskMoveRequest(target, taskTitle, null);
  const retry = () => {
    props.onClose();
    if (move.to.kind === "team")
      useTaskMoveDialogStore.getState().openOverview(target);
    else request(viewerId);
  };
  const allowed =
    move.to.kind === "team" ||
    (move.to.kind === "personal" &&
      move.to.userId === viewerId &&
      move.requestedByUserId === viewerId &&
      move.from.kind === "team");
  return (
    <EndFrame {...props} onRetry={allowed ? retry : null}>
      <Failed {...props} />
    </EndFrame>
  );
}

export function TaskMoveEnd(props: {
  readonly Surface: typeof TaskMoveSurfaceLayer;
  readonly result: MoveResult;
  readonly route: TaskMoveRoute;
  readonly move: TaskMove;
  readonly surroundings: TaskMoveProgressContext;
}) {
  const { move, surroundings, result } = props;
  const { review } = result;
  if (
    !review ||
    result.moveId !== move.moveId ||
    result.viewerId !== surroundings.viewer.userId
  )
    return null;
  const { viewerId, taskId, moveId, facts, taskTitle } = review;
  const source = facts.now.owners?.[0];
  const from =
    move.from.kind === "team" && source?.kind === "team" && source.name
      ? { kind: "team" as const, name: source.name }
      : props.route.from;
  const reviewedName = reviewedTeam(move, facts);
  const to =
    move.to.kind === "team" && reviewedName
      ? {
          kind: "team" as const,
          name: surroundings.names.get(move.to.environmentId) ?? reviewedName,
        }
      : props.route.to;
  const common = {
    Surface: props.Surface,
    taskId,
    taskTitle,
    facts,
    move,
    route: { from, to },
    offlineSource: result.offlineSource,
    computerLabel: move.targetHostId
      ? surroundings.hostLabels.get(move.targetHostId)
      : undefined,
    onClose: () =>
      useTaskMoveDialogStore.getState().forgetMove(viewerId, taskId, moveId),
  };
  if (move.state === "cancelled") return <FailedEnd {...common} />;
  return (
    <TaskMoveSetup
      epicId={taskId}
      forMove={moveId}
      render={(setup, actions) => (
        <TaskMoveEndView
          {...common}
          waiting={waitingForTarget(move, facts, surroundings)}
          setup={setup}
          actions={{
            ...actions,
            onOpenBot: (id) => {
              useTaskMoveDialogStore
                .getState()
                .setMoveHidden(taskId, moveId, true);
              actions.onOpenBot(id);
            },
          }}
          onRetry={null}
        />
      )}
    />
  );
}

function FolderNote({
  sources,
  waiting,
}: {
  readonly sources: readonly string[];
  readonly waiting: boolean;
}) {
  return waiting || sources.length > 0 ? (
    <p className="mt-auto flex items-start gap-2 text-[0.8125rem] leading-4.5 text-muted-foreground [&>svg]:mt-0.5 [&>svg]:size-3.5 [&>svg]:shrink-0">
      {waiting ? (
        <>
          <Info aria-hidden />
          You can read the bots’ chats until they arrive. The task can’t move
          again before that.
        </>
      ) : (
        <>
          <Folder aria-hidden />
          The bots’ old folders and their files stay on {listWords(sources)}.
        </>
      )}
    </p>
  ) : null;
}
