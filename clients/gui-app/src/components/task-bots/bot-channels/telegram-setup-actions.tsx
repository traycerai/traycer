import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "sonner";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type {
  BotTelegram,
  TelegramSetupStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import type { TelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import { leaveFocusInPanel } from "./leave-focus-in-panel";
import { ServiceRowButton } from "./service-row";
import { TelegramCodePanel } from "./telegram-code-panel";

/**
 * What helps with a bot that isn't connected yet, beside the way out: nothing
 * for one that is, or that nobody started to add. Draws the code while it is
 * open.
 */
export function TelegramSetupActions(props: {
  readonly telegram: BotTelegram;
  readonly press: TelegramCodePress;
  readonly locked: boolean;
}): ReactNode {
  const { locked, press, telegram } = props;
  const { standing } = telegram;
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  if (
    standing === null ||
    standing.kind === "none" ||
    standing.kind === "connected"
  )
    return null;
  if (standing.kind !== "waiting")
    return (
      <>
        <HelpingAction
          telegram={telegram}
          standing={standing}
          press={press}
          locked={locked}
        />
        <ServiceRowButton
          quiet
          disabled={locked || telegram.busy}
          onClick={telegram.dismiss}
        >
          {standing.kind === "no_app" ? "Cancel" : "Dismiss"}
        </ServiceRowButton>
      </>
    );
  return (
    <>
      <HavingTrouble
        telegram={telegram}
        locked={locked}
        onOpen={() => press.press(false)}
        setAnchor={setAnchor}
      />
      <ServiceRowButton
        quiet
        disabled={locked || telegram.busy}
        onClick={telegram.cancel}
      >
        Cancel
      </ServiceRowButton>
      {press.open ? (
        <TelegramCodePanel
          telegram={telegram}
          anchor={anchor}
          onClose={press.close}
        />
      ) : null}
    </>
  );
}

function HelpingAction(props: {
  readonly telegram: BotTelegram;
  readonly standing: Exclude<
    TelegramSetupStanding,
    { readonly kind: "waiting" }
  >;
  readonly press: TelegramCodePress;
  readonly locked: boolean;
}): ReactNode {
  const { locked, press, standing, telegram } = props;
  const disabled = locked || telegram.busy;
  const again = (label: string): ReactNode => (
    <ServiceRowButton
      quiet={false}
      disabled={disabled}
      onClick={() => press.press(false)}
    >
      {label}
    </ServiceRowButton>
  );
  switch (standing.kind) {
    case "ran_out":
      return again("New code");
    case "gone":
      return again("Add again");
    case "no_code":
      return again("Try again");
    case "limit":
      return (
        <ServiceRowButton
          quiet={false}
          disabled={disabled}
          onClick={() => press.press(true)}
        >
          Try anyway
        </ServiceRowButton>
      );
    case "no_app":
      return (
        <ServiceRowButton
          quiet={false}
          disabled={disabled}
          onClick={press.getApp}
        >
          Get
          <ArrowUpRight aria-hidden />
        </ServiceRowButton>
      );
    case "unfinished":
      return (
        <ServiceRowButton
          quiet={false}
          disabled={disabled}
          onClick={telegram.finish}
        >
          Finish
          {telegram.finishing ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </ServiceRowButton>
      );
  }
}

function toastCopied(): void {
  toast.success("Copied");
}

function HavingTrouble(props: {
  readonly telegram: BotTelegram;
  readonly locked: boolean;
  readonly onOpen: () => void;
  readonly setAnchor: (element: HTMLButtonElement | null) => void;
}): ReactNode {
  const { locked, setAnchor, telegram } = props;
  const clipboard = useClipboardCopy({
    resetMs: 0,
    onSuccess: toastCopied,
    onError: () => toast.error("Couldn’t copy the link. Try again."),
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ServiceRowButton quiet={false} disabled={locked} ref={setAnchor}>
          Having trouble?
        </ServiceRowButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={leaveFocusInPanel}>
        <DropdownMenuItem onSelect={props.onOpen}>Open again</DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            clipboard.copyWith(() =>
              writeClipboardTextWhenReady(telegram.plainLink()),
            )
          }
        >
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
