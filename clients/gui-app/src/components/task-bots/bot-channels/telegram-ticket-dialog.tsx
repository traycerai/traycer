import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  TelegramChoice,
  TelegramTicketResponse,
} from "@traycer/protocol/environment/connector-telegram";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ReadFailed } from "@/components/task-bots/bot-people/read-failed";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BotConnectorSettingsError,
  botConnectorRefusal,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useTelegramAttachMutation,
  useTelegramTicketQuery,
} from "@/hooks/bot-connectors/use-telegram-ticket";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";

/**
 * Where a Telegram bot without a Traycer bot sends the person who made it, to
 * choose the bot it is for. The website has the same page.
 */
export function TelegramTicketDialog(props: {
  readonly ticket: string;
  readonly onClose: () => void;
}): ReactNode {
  const { ticket, onClose } = props;
  const read = useTelegramTicketQuery(ticket);
  const attach = useTelegramAttachMutation(ticket);
  const openLink = useOpenLink();
  const alive = useLiveFlag(true);
  const slot = useWriteSlot<"attach">();
  const offer = read.data;
  if (
    botConnectorRefusal(attach.error) === "not_found" ||
    (offer === undefined && botConnectorRefusal(read.error) === "not_found")
  )
    return <TicketEnded onClose={onClose} />;
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent showCloseButton={false} aria-describedby={undefined}>
        <DialogTitle>
          {offer === undefined
            ? "Connect Telegram"
            : `Connect @${offer.username}`}
        </DialogTitle>
        {offer === undefined ? (
          <TicketPending
            failed={read.isError}
            fetching={read.isFetching}
            onRetry={() => void read.refetch()}
            onClose={onClose}
          />
        ) : (
          <TicketChoice
            offer={offer}
            attaching={slot.holder !== null}
            refusal={
              attach.isError
                ? {
                    botId: choiceId({ bot: attach.variables }),
                    error: attach.error,
                  }
                : null
            }
            onAttach={(bot) => {
              const release = slot.take("attach");
              if (release === null) return;
              attach.mutate(bot, {
                onSuccess: (url) => {
                  if (!alive()) return;
                  void openLink(url, "auth", null);
                  onClose();
                },
                onError: (error) => {
                  if (
                    alive() &&
                    error instanceof BotConnectorSettingsError &&
                    error.failure.kind === "telegram_connected"
                  )
                    void read.refetch();
                },
                onSettled: release,
              });
            }}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function TicketEnded(props: { readonly onClose: () => void }): ReactNode {
  return (
    <Dialog open onOpenChange={props.onClose}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>Telegram request expired</DialogTitle>
        <DialogDescription>
          It ran out of time or was already used.
        </DialogDescription>
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="default-touch"
            onClick={props.onClose}
          >
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TicketPending(props: {
  readonly failed: boolean;
  readonly fetching: boolean;
  readonly onRetry: () => void;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <>
      {props.failed ? (
        <div className="-mx-3.5">
          <ReadFailed
            text="Couldn’t load your bots."
            fetching={props.fetching}
            onRetry={props.onRetry}
          />
        </div>
      ) : (
        <AgentSpinningDots
          className="self-start"
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      )}
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="default-touch"
          onClick={props.onClose}
        >
          Cancel
        </Button>
      </div>
    </>
  );
}

function choiceId({ bot }: Pick<TelegramChoice, "bot">): string {
  return [bot.taskId, bot.botOwnerKey, bot.botChatId].join("/");
}

function refusalText(refusal: Error): string {
  return refusal instanceof BotConnectorSettingsError &&
    refusal.failure.kind === "telegram_connected"
    ? "This bot is in Telegram already. Choose another."
    : "Couldn’t connect. Try again.";
}

function TicketChoice(props: {
  readonly offer: TelegramTicketResponse;
  readonly attaching: boolean;
  /** The bot that was refused, and why. */
  readonly refusal: {
    readonly botId: string;
    readonly error: Error;
  } | null;
  readonly onAttach: (bot: ConnectorBotKey) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { attaching, refusal } = props;
  const { choices, chosen: suggested } = props.offer;
  const [picked, setPicked] = useState(
    suggested === null ? "" : choiceId({ bot: suggested }),
  );
  const chosen = choices.find((choice) => choiceId(choice) === picked) ?? null;
  const shownRefusal =
    refusal !== null && refusal.botId === picked ? refusal.error : null;
  return (
    <>
      <Select
        value={chosen === null ? "" : picked}
        disabled={attaching || choices.length === 0}
        onValueChange={setPicked}
      >
        <SelectTrigger
          className="w-full pointer-coarse:data-[size=default]:h-11"
          aria-label="Traycer bot"
        >
          {chosen === null ? (
            <SelectValue
              placeholder={
                choices.length === 0
                  ? "No bots available"
                  : "Choose a Traycer bot"
              }
            />
          ) : (
            <span className="flex min-w-0 items-center gap-2">
              <ChoiceMascot choice={chosen} />
              <span className="truncate">{chosen.botName}</span>
            </span>
          )}
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choiceId(choice)} value={choiceId(choice)}>
              <ChoiceMascot choice={choice} />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{choice.botName}</span>
                {choice.taskName === "" ? null : (
                  <span className="truncate text-ui-xs text-muted-foreground">
                    {choice.taskName}
                  </span>
                )}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {shownRefusal === null || attaching ? null : (
        <p role="alert" className="text-ui-xs text-destructive">
          {refusalText(shownRefusal)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="default-touch"
          onClick={props.onClose}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="default-touch"
          disabled={chosen === null || attaching}
          onClick={() => {
            if (chosen !== null) props.onAttach(chosen.bot);
          }}
        >
          Connect
          {attaching ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <ArrowUpRight aria-hidden />
          )}
        </Button>
      </div>
    </>
  );
}

function ChoiceMascot({
  choice,
}: {
  readonly choice: TelegramChoice;
}): ReactNode {
  return (
    <span aria-hidden className="contents">
      <BotMascot
        chatId={choice.bot.botChatId}
        appearance={choice.appearance ?? null}
        taskId={choice.bot.taskId}
      />
    </span>
  );
}
