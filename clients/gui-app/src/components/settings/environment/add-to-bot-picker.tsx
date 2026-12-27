import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Check, ChevronRight, Plus, SearchIcon } from "lucide-react";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { displayTitle } from "@/lib/display-title";
import { UsageBotMascot } from "./usage-bot-mascot";

/** A bot this person may change, and the task it works in. */
export type PickableBot = ConnectorUsageBot & { readonly taskTitle: string };

export type PickableBots =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "ready"; readonly bots: readonly PickableBot[] };

interface PickProps {
  readonly bots: PickableBots;
  readonly onPick: (bot: PickableBot) => void;
  readonly onNewBot: (() => void) | null;
}

interface SearchProps extends PickProps {
  readonly taken: ReadonlySet<string>;
}

const SEARCH_BOTS = "Search bots";

function noneToPick(bots: PickableBots): boolean {
  return bots.kind === "ready" && bots.bots.length === 0;
}

/**
 * Picks the bot a connector is added to: a menu on the button, or a sheet on a
 * phone. The caller owns the button, whether the picker is open, the read of
 * the bots and what a pick does. A pick comes with the button, for a dialog it
 * opens to give focus back to: the pressed row is gone by then.
 *
 * Without a bot to choose, a new one is all there is to press, so an open
 * picker goes straight to it, whatever opened it.
 */
export function AddToBotPicker(props: {
  readonly title: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly bots: PickableBots;
  /**
   * The bots that have the connector already, ticked with nothing to press, by
   * `usageBotKey`. The picker has a search then. Null where a bot can be
   * picked again.
   */
  readonly taken: ReadonlySet<string> | null;
  readonly onPick: (bot: PickableBot, button: HTMLElement | null) => void;
  /** Null where a new bot can't be made from here. */
  readonly onNewBot: ((button: HTMLElement | null) => void) | null;
  /** When supplied, a pick stays open. Null shows the bots, then the next step replaces them. */
  readonly next?: ReactElement | null | undefined;
  /** The button that opens the picker. */
  readonly children: ReactElement;
}): ReactNode {
  const { bots, onOpenChange, taken, title } = props;
  const phone = useIsMobileViewport();
  const button = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const next = Boolean(props.next);
  const wasNext = useRef(false);
  useLayoutEffect(() => {
    if (wasNext.current && !next && props.open) {
      content.current
        ?.querySelector<HTMLElement>(phone ? "button:enabled" : "input")
        ?.focus();
    }
    wasNext.current = next;
  }, [next, phone, props.open]);
  const newBot = props.onNewBot;
  const straightToNew =
    !props.next && props.open && newBot !== null && noneToPick(bots);
  const open = props.open && !straightToNew;
  // A closing picker is still drawn for a moment, and a press there is late.
  const onPick = (bot: PickableBot): void => {
    if (!open) return;
    if (props.next === undefined) onOpenChange(false);
    props.onPick(bot, button.current);
  };
  const makeNew = (): void => {
    onOpenChange(false);
    newBot?.(button.current);
  };
  const onNewBot =
    newBot === null
      ? null
      : (): void => {
          if (open) makeNew();
        };
  const goStraightToNew = useEffectEvent(makeNew);
  useEffect(() => {
    if (straightToNew) goStraightToNew();
  }, [straightToNew]);
  const rows = { bots, onPick, onNewBot };
  if (!phone && taken !== null)
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger ref={button} asChild>
          {props.children}
        </PopoverTrigger>
        <PopoverContent
          ref={content}
          align="end"
          layout="bare"
          aria-label={title}
          className="w-62.5"
        >
          {props.next ?? <PickerSearch {...rows} taken={taken} />}
        </PopoverContent>
      </Popover>
    );
  if (!phone)
    return (
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger ref={button} asChild>
          {props.children}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label={title}
          aria-labelledby={undefined}
          className="w-auto max-w-72 min-w-56"
        >
          <PickerMenu {...rows} />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger ref={button} asChild>
        {props.children}
      </SheetTrigger>
      <SheetContent
        side="bottom"
        className="gap-0 pb-safe-bottom"
        aria-describedby={undefined}
        onOpenAutoFocus={declineListSearchAutoFocus}
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <div ref={content} className="min-h-0 overflow-y-auto px-4 pb-4">
          {props.next ??
            (taken === null ? (
              <PickerRows {...rows} taken={null} search="" />
            ) : (
              <SearchedRows {...rows} taken={taken} />
            ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function PickerMenu({ bots, onPick, onNewBot }: PickProps): ReactNode {
  return (
    <>
      {noneToPick(bots) && onNewBot === null ? (
        <div className="px-1.5 py-1 text-ui-sm text-muted-foreground">
          No bots you can edit.
        </div>
      ) : null}
      {bots.kind === "ready" ? (
        bots.bots.map((bot) => (
          <DropdownMenuItem
            key={usageBotKey(bot)}
            className="gap-2"
            textValue={bot.title}
            onSelect={() => onPick(bot)}
          >
            <BotLine bot={bot} />
          </DropdownMenuItem>
        ))
      ) : (
        <div className="px-1.5 py-1">
          <BotsNotRead bots={bots} />
        </div>
      )}
      {bots.kind === "failed" ? (
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            bots.retry();
          }}
        >
          Retry
        </DropdownMenuItem>
      ) : null}
      {onNewBot === null ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="gap-2" onSelect={onNewBot}>
            <NewBotLine />
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

/** What stands where there is no bot to show. */
function noneText(
  bots: PickableBots,
  search: string,
  canMakeOne: boolean,
): string | null {
  if (!noneToPick(bots)) return null;
  const typed = search.trim();
  if (typed !== "") return `No bots match “${typed}”`;
  return canMakeOne ? null : "No bots you can edit.";
}

/** The bots whose name or task has what was typed. */
function matching(bots: PickableBots, search: string): PickableBots {
  const typed = search.trim().toLowerCase();
  if (bots.kind !== "ready" || typed === "") return bots;
  return {
    kind: "ready",
    bots: bots.bots.filter((bot) =>
      [bot.title, taskNameOf(bot)].some((name) =>
        name.toLowerCase().includes(typed),
      ),
    ),
  };
}

const NEW_BOT_ROW = "new";

function rowOf(bot: PickableBot): string {
  return `bot:${usageBotKey(bot)}`;
}

/** The row Enter presses before a person has moved to another. */
function firstRow(bots: PickableBots, taken: ReadonlySet<string>): string {
  const bot =
    bots.kind === "ready"
      ? bots.bots.find((one) => !taken.has(usageBotKey(one)))
      : undefined;
  return bot === undefined ? NEW_BOT_ROW : rowOf(bot);
}

function PickerSearch({
  bots,
  taken,
  onPick,
  onNewBot,
}: SearchProps): ReactNode {
  const [search, setSearch] = useState("");
  // The marked row, and what was read when it was marked. Until the bots are
  // read, New bot is the only row, and its mark must not stay on it after.
  const [marked, setMarked] = useState({ on: bots.kind, row: "" });
  const shown = matching(bots, search);
  const none = noneText(shown, search, onNewBot !== null);
  return (
    <Command
      label={SEARCH_BOTS}
      variant="embedded"
      selection="flat"
      shouldFilter={false}
      value={
        marked.on === bots.kind && marked.row !== ""
          ? marked.row
          : firstRow(bots, taken)
      }
      onValueChange={(row) => setMarked({ on: bots.kind, row })}
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={SEARCH_BOTS}
      />
      <CommandList label="Bots" className="scroll-pb-12">
        <CommandGroup>
          {shown.kind === "ready" ? (
            shown.bots.map((bot) => {
              const key = usageBotKey(bot);
              return taken.has(key) ? (
                <TakenOption key={key} bot={bot} />
              ) : (
                <CommandItem
                  key={key}
                  value={rowOf(bot)}
                  onSelect={() => onPick(bot)}
                >
                  <BotLine bot={bot} />
                </CommandItem>
              );
            })
          ) : (
            <div className="flex items-center justify-between gap-2 px-2 py-1.5">
              <BotsNotRead bots={shown} />
              {shown.kind === "failed" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={shown.retry}
                >
                  Retry
                </Button>
              ) : null}
            </div>
          )}
          {none === null ? null : (
            <p
              role="status"
              className="px-2 py-1.5 text-ui-sm wrap-anywhere text-muted-foreground"
            >
              {none}
            </p>
          )}
        </CommandGroup>
        {onNewBot === null ? null : (
          <div className="sticky bottom-0 border-t border-border/60 bg-popover">
            <CommandGroup>
              <CommandItem value={NEW_BOT_ROW} onSelect={onNewBot}>
                <NewBotLine />
              </CommandItem>
            </CommandGroup>
          </div>
        )}
      </CommandList>
    </Command>
  );
}

/**
 * A bot that has the connector already. It reads as the rows around it do, and
 * the arrow keys pass it by: the search only knows its own items.
 */
function TakenOption({ bot }: { readonly bot: PickableBot }): ReactNode {
  return (
    <div
      role="option"
      aria-selected={false}
      aria-disabled
      className="flex cursor-default items-center gap-2 border border-transparent px-2 py-1.5 text-ui-sm select-none"
    >
      <BotLine bot={bot} />
      <PickMark pick="added" />
    </div>
  );
}

function SearchedRows(props: SearchProps): ReactNode {
  const [search, setSearch] = useState("");
  const shown = matching(props.bots, search);
  return (
    // The room above is for the field's focus ring, which the scroll cuts off.
    <div className="flex min-w-0 flex-col gap-3 pt-1">
      <InputGroup variant="search" className="h-auto">
        <InputGroupInput
          type="search"
          size="default"
          className="h-11"
          aria-label={SEARCH_BOTS}
          placeholder={SEARCH_BOTS}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
      </InputGroup>
      <PickerRows {...props} bots={shown} search={search} />
    </div>
  );
}

function PickerRows({
  bots,
  taken,
  search,
  onPick,
  onNewBot,
}: PickProps & {
  readonly taken: ReadonlySet<string> | null;
  readonly search: string;
}): ReactNode {
  const none = noneText(bots, search, onNewBot !== null);
  return (
    <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
      {none === null ? null : (
        <li className="p-3 wrap-anywhere text-muted-foreground">{none}</li>
      )}
      {bots.kind === "ready" ? (
        bots.bots.map((bot) => (
          <PickerRow
            key={usageBotKey(bot)}
            pick={pickOf(bot, taken)}
            onPress={() => onPick(bot)}
          >
            <BotLine bot={bot} />
          </PickerRow>
        ))
      ) : (
        <li className="flex min-h-11 flex-wrap items-center gap-3 p-3">
          <BotsNotRead bots={bots} />
          {bots.kind === "failed" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto"
              onClick={bots.retry}
            >
              Retry
            </Button>
          ) : null}
        </li>
      )}
      {onNewBot === null ? null : (
        <PickerRow pick="opens" onPress={onNewBot}>
          <NewBotLine />
        </PickerRow>
      )}
    </ul>
  );
}

type PickKind = "opens" | "added";

function pickOf(bot: PickableBot, taken: ReadonlySet<string> | null): PickKind {
  return taken?.has(usageBotKey(bot)) ? "added" : "opens";
}

function PickerRow(props: {
  readonly pick: PickKind;
  readonly onPress: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg p-3 text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/8 disabled:pointer-events-none"
        disabled={props.pick === "added"}
        onClick={props.onPress}
      >
        {props.children}
        <PickMark pick={props.pick} />
      </button>
    </li>
  );
}

function PickMark({ pick }: { readonly pick: PickKind }): ReactNode {
  if (pick === "added")
    return (
      <Check
        role="img"
        aria-label="Added"
        className="ml-auto size-4 shrink-0 text-primary"
      />
    );
  return (
    <ChevronRight
      aria-hidden
      className="ml-auto size-4 shrink-0 text-muted-foreground"
    />
  );
}

function taskNameOf({ taskTitle }: PickableBot): string {
  return displayTitle(taskTitle, "epic");
}

function BotLine({ bot }: { readonly bot: PickableBot }): ReactNode {
  return (
    <>
      <UsageBotMascot bot={bot} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{bot.title}</span>
        <span className="truncate text-ui-xs text-muted-foreground">
          {taskNameOf(bot)}
        </span>
      </span>
    </>
  );
}

export function NewBotLine(): ReactNode {
  return (
    <>
      {/* As wide as a mascot, so the names line up. */}
      <span className="flex size-5 shrink-0 items-center justify-center">
        <Plus aria-hidden className="size-3.5" />
      </span>
      New bot
    </>
  );
}

/** What stands where the bots would, until they are read. */
function BotsNotRead(props: {
  readonly bots: Exclude<PickableBots, { readonly kind: "ready" }>;
}): ReactNode {
  if (props.bots.kind === "loading")
    return (
      <AgentSpinningDots
        className={undefined}
        testId="bots-to-pick-loading"
        variant={undefined}
        tone="muted"
      />
    );
  return (
    <span role="status" className="text-ui-sm text-destructive">
      Couldn't load bots.
    </span>
  );
}
