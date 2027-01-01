import { TASK_MOVE_MAX_ITEMS } from "@traycer/protocol/host/epic/task-move-cloud";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { BotSelection, MoveTree } from "@/lib/task-move/task-move-facts";
import { Laptop } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { plural } from "@/lib/task-move/task-move-dependencies";
import { savedOn } from "@/lib/task-move/task-move-overview";
import {
  pickCopies,
  type ChangeChoices,
  type OfflineComputer,
  type OfflineBot,
} from "@/lib/task-move/task-move-questions";
import {
  CheckAgain,
  WarningLine,
  type RecheckProps,
} from "./task-move-review-row";

type PickAnswer = (change: ChangeChoices) => void;
const card =
  "grid cursor-pointer grid-cols-[1rem_1fr] content-start gap-x-2.5 gap-y-1 rounded-lg border p-3.5 has-[[data-state=checked]]:border-ring has-[[data-state=checked]]:bg-primary/10 has-[[data-state=checked]]:inset-ring has-[[data-state=checked]]:inset-ring-ring";
const segment =
  "flex cursor-pointer items-center gap-1.5 px-2.5 py-1.25 text-[0.8125rem] font-medium has-[[data-state=checked]]:bg-foreground/8";
const sub = "text-[0.8125rem] leading-4.5 text-muted-foreground";

function owner(bot: OfflineBot): string {
  return bot.owner === "viewer"
    ? "you"
    : (bot.ownerName?.split(" ")[0] ?? "its owner");
}

function BotChoice({
  bot,
  onChoices,
}: {
  readonly bot: OfflineBot;
  readonly onChoices: PickAnswer;
}): ReactNode {
  const id = useId();
  const { root, offline } = bot;
  return (
    <RadioGroup
      aria-label={root.title}
      value={offline.pick ?? ""}

      onValueChange={(value) => {
        if (value === "sync" || value === "leave")
          onChoices(pickCopies([bot], value));
      }}
    >
      <div className="flex divide-x rounded-md border">
        <label htmlFor={id + "sync"} className={segment}>
          <RadioGroupItem
            id={id + "sync"}
            value="sync"
            aria-label={`Move copy of ${root.title}, ${savedOn(offline.publishedAt)}. Newer messages are lost for good.`}
          />
          Move copy
        </label>
        <label htmlFor={id + "leave"} className={segment}>
          <RadioGroupItem
            id={id + "leave"}
            value="leave"
            aria-label={`Keep ${root.title}. It becomes private to ${owner(bot)}.`}
          />
          Keep
        </label>
      </div>
    </RadioGroup>
  );
}

function savedDetail(bot: OfflineBot): string {
  const { disabledBy, publishedAt } = bot.offline;
  if (disabledBy) {
    if (disabledBy.reason === "owner-clash")
      return `Another bot has the same ID. Stays with ${owner(bot)}, private.`;
    const reason =
      disabledBy.reason === "no-synced-copy"
        ? "No saved copy."
        : "Can’t move right now.";
    return `${reason} Stays with ${owner(bot)}, private.`;
  }
  const workers = bot.members.length - 1;
  return [
    publishedAt === null
      ? "Saved copy"
      : savedOn(publishedAt).replace("as saved on", "Saved"),
    workers > 0 && plural(workers, "worker chat", "worker chats"),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function OfflineQuestion({
  computer,
  team,
  taskId,
  onChoices,
  ...check
}: RecheckProps & {
  readonly computer: OfflineComputer;
  readonly team: string;
  readonly taskId: string;
  readonly onChoices: PickAnswer;
}): ReactNode {
  const { name, bots, losses } = computer;

  const available = bots.filter((bot) => !bot.offline.disabledBy);
  const first = available[0]?.offline.pick;
  const mixed = available.some((bot) => bot.offline.pick !== first);
  const [each, setEach] = useState(mixed);
  const [expanded, setExpanded] = useState(false);
  const shared = bots.some(
    (bot) => bot.root.ownerUserId !== bots[0].root.ownerUserId,
  );
  const other = shared ? false : bots[0].owner === "other";
  const whom = owner(bots[0]);
  const count = plural(bots.length, "bot", "bots");
  const separate = shared || each || mixed;
  return (
    <section className="flex flex-col gap-4 text-sm leading-5">
      <OfflineHeading computer={computer} other={other} check={check} />
      {available.length > 0 && (
        <GroupChoices
          available={available}
          name={computer.locations}
          separate={separate}
          team={team}
          whom={shared ? "its owner" : whom}
          multiple={computer.split}
          other={other}
          onChoices={onChoices}
        />
      )}
      <ul className="divide-y rounded-lg border">
        <li className="flex flex-wrap items-center justify-between gap-2 rounded-t-lg bg-foreground/3 px-3.5 py-2">
          <span className="font-medium">
            {count} on {name}
          </span>
          {!shared && available.length > 1 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                if (mixed) onChoices(pickCopies(available, null));
                setEach(!separate);
              }}
            >
              {separate ? "Same for all" : "Choose for each"}
            </Button>
          )}
        </li>
        {(expanded ? bots : bots.slice(0, 4)).map((bot) => (
          <OfflineRow
            key={bot.root.ownerUserId + "\n" + bot.root.chatId}
            bot={bot}
            taskId={taskId}
            separate={separate}
            shared={shared}
            losses={losses}
            onChoices={onChoices}
          />
        ))}
        {!expanded && bots.length > 4 && (
          <li className="px-3.5 py-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setExpanded(true)}
            >
              Show {bots.length - 4} more
            </Button>
          </li>
        )}
      </ul>
    </section>
  );
}

function GroupChoices({
  available,
  separate,
  name,
  team,
  whom,
  multiple,
  other,
  onChoices,
}: {
  readonly available: readonly OfflineBot[];
  readonly separate: boolean;
  readonly name: string;
  readonly team: string;
  readonly whom: string;
  readonly multiple: boolean;
  readonly other: boolean;
  readonly onChoices: PickAnswer;
}): ReactNode {
  const id = useId();
  const loss = multiple
    ? `Newer messages on ${name} are lost for good`
    : "Newer messages are lost for good";
  return (
    <>
      <p>Or choose how to go on without it:</p>
      {separate ? (
        <div className="grid gap-2.5 @min-[31rem]:grid-cols-2">
          <p className={sub}>
            <b>Move copy:</b> {team} gets its chats as last saved.{" "}
            <span className="text-warning-foreground">{loss}.</span> Files stay
            on {name}.
          </p>
          <p className={sub}>
            <b>Keep:</b> it stays on {name} with everything and becomes private
            to {whom}.
          </p>
        </div>
      ) : (
        <RadioGroup
          aria-label={`Bots on ${name}`}
          value={available[0].offline.pick ?? ""}
          className="@min-[31rem]:grid-cols-2"
          onValueChange={(value) => {
            if (value === "sync" || value === "leave")
              onChoices(pickCopies(available, value));
          }}
        >
          <label htmlFor={id + "sync"} className={card}>
            <RadioGroupItem id={id + "sync"} value="sync" className="mt-0.5" />
            <span className="font-medium">Move the saved copies</span>
            <span className="col-start-2 space-y-1 text-[0.8125rem] leading-4.5 text-muted-foreground">
              <span className="block">
                {team} gets their chats as last saved
              </span>
              <WarningLine>{loss}</WarningLine>
              <span className="block">Files stay on {name}</span>
            </span>
          </label>
          <label htmlFor={id + "leave"} className={card}>
            <RadioGroupItem
              id={id + "leave"}
              value="leave"
              className="mt-0.5"
            />
            <span className="font-medium">
              Keep them with {other ? whom : "me"}
            </span>
            <span className="col-start-2 space-y-1 text-[0.8125rem] leading-4.5 text-muted-foreground">
              <span className="block">They stay on {name} with everything</span>
              <span className="block">
                {other
                  ? `They become private to ${whom}`
                  : `They become private: ${team} can’t see them`}
              </span>
            </span>
          </label>
        </RadioGroup>
      )}
    </>
  );
}

function OfflineRow({
  bot,
  taskId,
  separate,
  shared,
  losses,
  onChoices,
}: {
  readonly bot: OfflineBot;
  readonly taskId: string;
  readonly separate: boolean;
  readonly shared: boolean;
  readonly losses: ReadonlySet<string>;
  readonly onChoices: PickAnswer;
}): ReactNode {
  return (
    <li className="flex flex-wrap items-center gap-2.5 px-3.5 py-2">
      <BotMascot
        taskId={taskId}
        chatId={bot.root.chatId}
        appearance={bot.root.appearance}
        size="xs"
      />
      <div className="min-w-0 flex-1 @max-[31rem]:basis-1/2">
        <p className="font-medium">{bot.root.title}</p>
        <p className={sub}>{savedDetail(bot)}</p>
        {shared ? (
          <p className={sub}>
            Owned by{" "}
            {bot.owner === "viewer" ? "you" : (bot.ownerName ?? "its owner")}
          </p>
        ) : null}
        {losses.has(bot.root.ownerUserId) && (
          <WarningLine>{owner(bot)} won’t be able to open it.</WarningLine>
        )}
      </div>
      {separate && !bot.offline.disabledBy ? (
        <BotChoice bot={bot} onChoices={onChoices} />
      ) : null}
    </li>
  );
}

function OfflineHeading({
  computer,
  other,
  check,
}: {
  readonly computer: OfflineComputer;
  readonly other: boolean;
  readonly check: RecheckProps;
}): ReactNode {
  const { name, bots, multiple } = computer;
  const whom = owner(bots[0]);
  const count = plural(bots.length, "bot", "bots");
  const pronoun = multiple ? "them" : "it";
  return (
    <>
      <h3 className="text-base font-semibold">
        {name} {multiple ? "are" : "is"} off. What about{" "}
        {other ? `${bots[0].ownerName ?? "their owner"}’s` : "the"} {count} on{" "}
        {pronoun}?
      </h3>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-foreground/3 p-3.5">
        <Laptop aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 basis-44 font-medium">
          {other ? `Ask ${whom} to turn ${pronoun} on` : `Turn on ${name}`} to
          move everything as it is now
        </p>
        <CheckAgain {...check} />
      </div>
    </>
  );
}

function countLabel(count: number): string {
  const over = count - TASK_MOVE_MAX_ITEMS;
  if (count === 0) return "No bots go. Only the task and its artifacts move.";
  if (over > 0)
    return `${count.toLocaleString("en-US")} chats: ${over.toLocaleString("en-US")} too many. Untick a bot.`;
  return `${count.toLocaleString("en-US")} of 1,000 chats`;
}

function destination(tree: MoveTree, checked: boolean, team: string): string {
  if (!checked)
    return `Stays with ${tree.owner === "viewer" ? "you" : (tree.ownerName ?? "its owner")}, private`;
  const copy =
    tree.fate.kind === "saved"
      ? " " + savedOn(tree.fate.publishedAt).replace("saved on ", "saved ")
      : "";
  return `Moves to ${team}${copy}`;
}

export function SizeQuestion({
  taskId,
  team,
  selection,
  onChoices,
}: {
  readonly taskId: string;
  readonly team: string;
  readonly selection: BotSelection;
  readonly onChoices: PickAnswer;
}): ReactNode {
  const { count, bots, left } = selection;
  const over = count > TASK_MOVE_MAX_ITEMS;
  return (
    <section className="flex flex-col gap-4 text-sm leading-5">
      <h3 className="text-base font-semibold">
        Only 1,000 chats can move. Which bots go?
      </h3>
      <div className="space-y-2">
        <div className="h-1.5 overflow-hidden rounded-full bg-foreground/8">
          <div
            className={cn(
              "h-full rounded-full",
              over ? "bg-warning" : "bg-ring",
            )}
            style={{
              width: `${String(Math.min(100, (count / TASK_MOVE_MAX_ITEMS) * 100))}%`,
            }}
          />
        </div>
        <p className={cn(sub, over && "text-warning-foreground")} role="status">
          {countLabel(count)}
        </p>
      </div>
      <ul className="divide-y rounded-lg border">
        {bots.map((tree) => {
          const { root, members } = tree;
          const checked = !left.has(root.chatId);
          return (
            <li key={root.ownerUserId + "\n" + root.chatId}>
              <label className="flex items-center gap-2.5 px-3.5 py-2">
                <Checkbox
                  checked={checked}
                  disabled={!tree.canExclude}
                  onCheckedChange={() => {
                    const pendingExclusions = new Set(left);
                    if (checked) pendingExclusions.add(root.chatId);
                    else pendingExclusions.delete(root.chatId);
                    onChoices((current) => ({
                      ...current,
                      pendingExclusions,
                    }));
                  }}
                />
                <BotMascot
                  taskId={taskId}
                  chatId={root.chatId}
                  appearance={root.appearance}
                  size="xs"
                />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{root.title}</span>
                  <span className={sub}>
                    {destination(tree, checked, team)}
                  </span>
                </span>
                <span className={sub}>
                  {members.length.toLocaleString("en-US")}{" "}
                  {members.length === 1 ? "chat" : "chats"}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
