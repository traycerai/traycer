import { useState, type ReactNode } from "react";
import { ChevronRight, Search } from "lucide-react";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { displayTitle } from "@/lib/display-title";
import { NewBotLine } from "./add-to-bot-picker";
import { UsageBotMascot } from "./usage-bot-mascot";

interface Choice extends Omit<ConnectorEditableBot, "taskTitle"> {
  readonly taskTitle: string | undefined;
  readonly onPick: () => void;
  readonly disabled?: boolean;
  readonly detail?: string | null;
  readonly action?: string;
  readonly label?: string;
}

const ROW =
  "flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-foreground/8 disabled:pointer-events-none disabled:opacity-50";

/** One list for the services that start by asking which bot to use. */
export function ServiceBotList(props: {
  readonly service: "Telegram" | "Discord" | "Jira" | "Webhook";
  readonly bots: readonly Choice[];
  readonly onNewBot: (() => void) | null;
  readonly notice?: ReactNode;
  readonly other?: ReactNode;
}): ReactNode {
  const { service, bots, onNewBot, notice, other } = props;
  const [search, setSearch] = useState("");
  const searchable = bots.length >= 10;
  const query = searchable ? search.trim().toLowerCase() : "";
  const shown =
    query === ""
      ? bots
      : bots.filter(
          (bot) =>
            bot.title.toLowerCase().includes(query) ||
            taskName(bot).toLowerCase().includes(query),
        );
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {service === "Webhook"
            ? "Which bot should get the webhook?"
            : `Which bot should be in ${service}?`}
        </DialogTitle>
      </DialogHeader>
      {searchable ? (
        <InputGroup variant="search">
          <InputGroupInput
            type="search"
            size="default"
            aria-label="Search bots"
            placeholder="Search bots"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
        </InputGroup>
      ) : null}
      {notice}
      <ul className="max-h-[50dvh] min-w-0 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60 empty:hidden">
        {onNewBot === null ? null : (
          <li>
            <button type="button" className={ROW} onClick={onNewBot}>
              <NewBotLine />
            </button>
          </li>
        )}
        {shown.map((bot) => (
          <li key={usageBotKey(bot)}>
            <button
              type="button"
              className={ROW}
              onClick={bot.onPick}
              disabled={bot.disabled}
              aria-label={bot.label}
            >
              <UsageBotMascot bot={bot} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{bot.title}</span>
                <span className="truncate text-ui-xs text-muted-foreground empty:hidden">
                  {taskName(bot)}
                </span>
                {bot.detail ? (
                  <span className="text-ui-xs text-muted-foreground">
                    {bot.detail}
                  </span>
                ) : null}
              </span>
              {bot.action ?? (
                <ChevronRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
              )}
            </button>
          </li>
        ))}
        {shown.length === 0 && query !== "" ? (
          <li role="status" className="p-3 text-ui-sm text-muted-foreground">
            No bots match “{search.trim()}”
          </li>
        ) : null}
        {other}
      </ul>
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function taskName(bot: Choice): string {
  return bot.taskTitle === undefined ? "" : displayTitle(bot.taskTitle, "epic");
}
