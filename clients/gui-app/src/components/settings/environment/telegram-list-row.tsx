import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { TelegramBotsResponse } from "@traycer/protocol/environment/connector-telegram";
import { ServiceRowButton } from "@/components/task-bots/bot-channels/service-row";
import { TelegramSetupActions } from "@/components/task-bots/bot-channels/telegram-setup-actions";
import { telegramSetupStatus } from "@/components/task-bots/bot-channels/telegram-setup-status";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useBotTelegram,
  type BotTelegram,
  type TelegramStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import { useTelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import { AddToBotPicker, type PickableBots } from "./add-to-bot-picker";
import {
  ConnectorRowHead,
  ConnectorStatus,
  ConnectorTileButton,
  type ConnectorTone,
} from "./connector-list-row";
import {
  telegramBotKey,
  type TelegramListing,
  type TelegramSetupBot,
} from "./use-telegram-listing";

const TELEGRAM = "telegram";
const NAME = "Telegram";

interface TelegramEntryProps {
  readonly environmentId: string;
  readonly telegram: TelegramListing;
  /** Something else holds the list's actions for now. */
  readonly held: boolean;
}

/** Telegram while none of the bots is there. Pressing it asks which to add. */
export function TelegramTile(
  props: TelegramEntryProps & { readonly onPicked: () => void },
): ReactNode {
  return (
    <li data-connector={TELEGRAM} className="min-w-0">
      <TelegramBotPicker {...props}>
        <ConnectorTileButton
          connector={TELEGRAM}
          name={NAME}
          aria-disabled={props.held || undefined}
          aria-label={`${COPY.connect} ${NAME}`}
        />
      </TelegramBotPicker>
    </li>
  );
}

/** Telegram's row: how many bots are there, or the one on its way. */
export function TelegramListRow(props: TelegramEntryProps): ReactNode {
  const { telegram } = props;
  const { connected, setup } = telegram;
  if (setup !== null)
    return (
      <TelegramSetupRow
        key={telegramBotKey(setup.bot)}
        setup={setup}
        onConnected={telegram.onConnected}
        onOver={telegram.onOver}
      />
    );
  return (
    <ConnectorRowHead
      name={NAME}
      catalogueId={TELEGRAM}
      wraps={false}
      status={
        <ConnectorStatus
          name={NAME}
          tone="done"
          line={COPY.connected(connected === 1 ? "1 bot" : `${connected} bots`)}
        >
          {null}
        </ConnectorStatus>
      }
      actions={
        <TelegramBotPicker {...props} onPicked={null}>
          <Button type="button" variant="outline" disabled={props.held}>
            Add a bot
          </Button>
        </TelegramBotPicker>
      }
    />
  );
}

/** Asks which bot to add to Telegram. `children` is the button that asks. */
function TelegramBotPicker(
  props: TelegramEntryProps & {
    readonly onPicked: (() => void) | null;
    readonly children: ReactElement;
  },
): ReactNode {
  const { telegram } = props;
  const [asked, setAsked] = useState(false);
  const open = asked && !props.held;
  const editable = useEditableBots(props.environmentId, open);
  return (
    <AddToBotPicker
      title={NAME}
      open={open}
      onOpenChange={setAsked}
      bots={botsToAdd(editable, telegram.read)}
      onPick={(bot) => {
        props.onPicked?.();
        telegram.pick(bot);
      }}
      onNewBot={null}
    >
      {props.children}
    </AddToBotPicker>
  );
}

/** The person's bots that aren't in Telegram yet. */
function botsToAdd(
  editable: UseQueryResult<readonly ConnectorEditableBot[]>,
  inTelegram: UseQueryResult<TelegramBotsResponse>,
): PickableBots {
  const taken = new Set(inTelegram.data?.taken.map(telegramBotKey));
  const bots =
    inTelegram.data === undefined
      ? []
      : (editable.data ?? []).filter((bot) => !taken.has(telegramBotKey(bot)));
  if (bots.length > 0) return { kind: "ready", bots };
  const failed = [editable, inTelegram].filter(({ isError }) => isError);
  if (
    editable.isPending ||
    editable.isFetching ||
    inTelegram.isPending ||
    failed.some(({ isFetching }) => isFetching)
  )
    return { kind: "loading" };
  if (failed.length === 0) return { kind: "ready", bots };
  return {
    kind: "failed",
    retry: () => {
      for (const read of failed) void read.refetch();
    },
  };
}

/** One bot on its way into Telegram. */
function TelegramSetupRow(props: {
  readonly setup: TelegramSetupBot;
  readonly onConnected: () => void;
  readonly onOver: () => void;
}): ReactNode {
  const { setup, onOver } = props;
  const telegram = useBotTelegram({
    bot: setup.bot,
    offered: true,
    canEdit: true,
  });
  const press = useTelegramCodePress(telegram);
  const { standing, unread } = telegram;
  const opened = useRef(!setup.picked);
  const followed = useRef<TelegramStanding["kind"] | null>(null);
  const follow = useEffectEvent((kind: TelegramStanding["kind"]): void => {
    if (followed.current === kind) return;
    followed.current = kind;
    // A bot that was made already is finished, not made again.
    const opens = !opened.current && telegram.canEdit && kind !== "unfinished";
    opened.current = true;
    if (kind === "connected") props.onConnected();
    else if (opens) press.press(false);
    else if (kind === "none") onOver();
  });
  const kind = standing?.kind ?? null;
  useEffect(() => {
    if (kind !== null) follow(kind);
  }, [kind]);
  const { line, tone } = setupLine(telegram, setup.botName);
  return (
    <ConnectorRowHead
      name={NAME}
      catalogueId={TELEGRAM}
      wraps
      status={
        <ConnectorStatus name={NAME} tone={tone} line={line}>
          {null}
        </ConnectorStatus>
      }
      actions={
        standing === null ? (
          <>
            {unread === null ? null : (
              <ServiceRowButton
                quiet={false}
                disabled={unread.fetching}
                onClick={unread.retry}
              >
                {COPY.tryAgain}
                {unread.fetching ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId={undefined}
                    variant={undefined}
                  />
                ) : null}
              </ServiceRowButton>
            )}
            <ServiceRowButton quiet onClick={onOver}>
              {COPY.cancel}
            </ServiceRowButton>
          </>
        ) : (
          <TelegramSetupActions
            telegram={telegram}
            press={press}
            locked={false}
          />
        )
      }
    />
  );
}

function setupLine(
  { standing, unread }: BotTelegram,
  botName: string,
): { readonly line: string; readonly tone: ConnectorTone } {
  if (unread !== null)
    return { line: `Couldn't load ${NAME}.`, tone: "failed" };
  if (
    standing === null ||
    standing.kind === "none" ||
    standing.kind === "connected" ||
    standing.kind === "waiting"
  )
    return { line: `${COPY.waiting(NAME)} · ${botName}`, tone: "busy" };
  const { text, tone } = telegramSetupStatus(standing);
  return {
    // How many bots a person may make is not about this one.
    line:
      standing.kind === "limit"
        ? text
        : `${text.replace(/\.$/, "")} · ${botName}`,
    tone: tone === "failed" ? "failed" : "plain",
  };
}
