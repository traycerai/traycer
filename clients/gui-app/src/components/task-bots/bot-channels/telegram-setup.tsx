import { useState, type ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import type {
  BotTelegram,
  TelegramSetupStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import type { TelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import { useHeldTranscriptRow } from "@/hooks/chats/use-held-transcript-row";
import { cn } from "@/lib/utils";
import { TelegramSetupActions } from "./telegram-setup-actions";
import { telegramSetupStatus } from "./telegram-setup-status";

/** A setup's line and what helps with it, for a request in the bot's chat. */
export function TelegramSetup(props: {
  readonly standing: TelegramSetupStanding;
  readonly telegram: BotTelegram;
  readonly press: TelegramCodePress;
}): ReactNode {
  const { text, tone } = telegramSetupStatus(props.standing);
  const [line, setLine] = useState<HTMLDivElement | null>(null);
  useHeldTranscriptRow(props.press.open ? line : null);
  return (
    <div
      ref={setLine}
      className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-ui-sm"
      data-find-skip=""
    >
      <span
        role="status"
        className={cn(
          "flex min-w-0 items-center gap-1.5",
          tone === "failed" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {tone === "waiting" ? <MutedAgentSpinner /> : null}
        <span className="min-w-0 wrap-anywhere">{text}</span>
      </span>
      <span className="flex items-center gap-2">
        <TelegramSetupActions
          telegram={props.telegram}
          press={props.press}
          locked={false}
        />
      </span>
    </div>
  );
}
