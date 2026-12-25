import {
  useEffect,
  useEffectEvent,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { ChevronRight, Plus } from "lucide-react";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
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
  /** Whether the menu shows its title, for a button that doesn't say it. */
  readonly headed: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly bots: PickableBots;
  readonly onPick: (bot: PickableBot, button: HTMLElement | null) => void;
  /** Null where a new bot can't be made from here. */
  readonly onNewBot: ((button: HTMLElement | null) => void) | null;
  /** The button that opens the picker. */
  readonly children: ReactElement;
}): ReactNode {
  const { bots, onOpenChange, title } = props;
  const phone = useIsMobileViewport();
  const button = useRef<HTMLButtonElement>(null);
  const newBot = props.onNewBot;
  const straightToNew = props.open && newBot !== null && noneToPick(bots);
  const open = props.open && !straightToNew;
  // A closing picker is still drawn for a moment, and a press there is late.
  const onPick = (bot: PickableBot): void => {
    if (!open) return;
    onOpenChange(false);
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
          {props.headed ? (
            <DropdownMenuLabel>
              <span className="tracking-normal normal-case">{title}</span>
            </DropdownMenuLabel>
          ) : null}
          <PickerMenu bots={bots} onPick={onPick} onNewBot={onNewBot} />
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
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 overflow-y-auto px-4 pb-4">
          <PickerRows bots={bots} onPick={onPick} onNewBot={onNewBot} />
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

function PickerRows({ bots, onPick, onNewBot }: PickProps): ReactNode {
  return (
    <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
      {noneToPick(bots) && onNewBot === null ? (
        <li className="p-3 text-muted-foreground">No bots you can edit.</li>
      ) : null}
      {bots.kind === "ready" ? (
        bots.bots.map((bot) => (
          <PickerRow key={usageBotKey(bot)} onPress={() => onPick(bot)}>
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
        <PickerRow onPress={onNewBot}>
          <NewBotLine />
        </PickerRow>
      )}
    </ul>
  );
}

function PickerRow(props: {
  readonly onPress: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg p-3 text-left text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/8"
        onClick={props.onPress}
      >
        {props.children}
        <ChevronRight
          aria-hidden
          className="ml-auto size-4 shrink-0 text-muted-foreground"
        />
      </button>
    </li>
  );
}

function BotLine({ bot }: { readonly bot: PickableBot }): ReactNode {
  return (
    <>
      <UsageBotMascot bot={bot} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{bot.title}</span>
        <span className="truncate text-ui-xs text-muted-foreground">
          {displayTitle(bot.taskTitle, "epic")}
        </span>
      </span>
    </>
  );
}

function NewBotLine(): ReactNode {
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
