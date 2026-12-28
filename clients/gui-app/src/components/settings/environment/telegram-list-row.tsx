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
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { ServiceRowButton } from "@/components/task-bots/bot-channels/service-row";
import { TelegramSetupActions } from "@/components/task-bots/bot-channels/telegram-setup-actions";
import { telegramSetupStatus } from "@/components/task-bots/bot-channels/telegram-setup-status";
import {
  botWindowUp,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useBotTelegram,
  type BotTelegram,
  type TelegramStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import { useTelegramActivityQuery } from "@/hooks/bot-connectors/use-telegram-bots-query";
import { useTelegramCodePress } from "@/hooks/bot-connectors/use-telegram-code-press";
import {
  connectorAnchor,
  subscribeBotChoice,
} from "@/stores/settings/connectors-page-store";
import type { PickableBot, PickableBots } from "./add-to-bot-picker";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { ServiceBotList } from "./service-bot-list";
import { TeamReadFailed } from "./team-read-failed";
import { BotCountButton, ConnectorBotList } from "./connector-bots";
import { newBotMessage } from "@/lib/new-bot-message";
import {
  ConnectorLine,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  ConnectorTileButton,
  type ConnectorTone,
} from "./connector-list-row";
import { useNewBotWindow } from "./new-bot-context";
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
    <li
      data-connector={TELEGRAM}
      data-settings-anchor={connectorAnchor(TELEGRAM)}
      className="min-w-0"
    >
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
  const { setup } = telegram;
  return setup === null ? (
    <TelegramConnectedRow {...props} />
  ) : (
    <TelegramSetupRow
      key={telegramBotKey(setup.bot)}
      setup={setup}
      begin={telegram.begin}
      onConnected={telegram.onConnected}
      onOver={telegram.onOver}
    />
  );
}

function TelegramConnectedRow(props: TelegramEntryProps): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ConnectorRowHead
        name={NAME}
        catalogueId={TELEGRAM}
        wraps={false}
        status={
          <ConnectorStatus name={NAME} tone="done" line={COPY.connected(null)}>
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            <BotCountButton
              count={props.telegram.connected}
              expanded={open}
              onToggle={() => setOpen(!open)}
            />
            <TelegramBotPicker {...props} onPicked={null}>
              <Button
                data-connector-add=""
                type="button"
                variant="outline"
                aria-disabled={props.held || undefined}
                className="aria-disabled:opacity-50"
              >
                {COPY.addBot}
              </Button>
            </TelegramBotPicker>
          </>
        }
      />
      {open ? (
        <ConnectorRowPanel>
          <TelegramBots {...props} />
        </ConnectorRowPanel>
      ) : null}
    </>
  );
}

/** The bots in Telegram that this person may change. */
function TelegramBots(props: TelegramEntryProps): ReactNode {
  const { environmentId, telegram } = props;
  const activity = useTelegramActivityQuery(
    environmentId,
    telegram.read.data?.taken,
  );
  const bots = editableBots(
    useEditableBots(environmentId, true),
    telegram.read,
    "in Telegram",
  );
  const timed = (known: readonly PickableBot[]): readonly PickableBot[] =>
    known.map((bot) => ({
      ...bot,
      activity: activity?.get(usageBotKey(bot)),
    }));
  return (
    <div className="flex min-w-0 flex-col divide-y text-ui-sm">
      <ListedTelegramBots
        environmentId={environmentId}
        connected={telegram.connected}
        bots={
          bots.kind === "ready" ? { ...bots, bots: timed(bots.bots) } : bots
        }
      />
    </div>
  );
}

function ListedTelegramBots(props: {
  readonly environmentId: string;
  readonly connected: number;
  readonly bots: PickableBots;
}): ReactNode {
  const { environmentId, connected, bots } = props;
  if (bots.kind === "loading")
    return (
      <div className="py-2">
        <MutedAgentSpinner />
      </div>
    );
  if (bots.kind === "failed")
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2 py-2">
        <ConnectorLine tone="failed">Couldn't load bots.</ConnectorLine>
        <Button type="button" size="sm" variant="outline" onClick={bots.retry}>
          {COPY.tryAgain}
        </Button>
      </div>
    );
  const others = connected - bots.bots.length;
  return (
    <>
      {bots.bots.length === 0 ? null : (
        <ConnectorBotList
          usedBy={{
            environmentId,
            installKey: null,
            connectedBy: null,
            // Only a paused trigger waits for this, and Telegram has none.
            connected: false,
            bots: bots.bots,
            more: 0,
          }}
          catalogueId={TELEGRAM}
          canEdit={false}
          adding={null}
        />
      )}
      {others > 0 ? (
        <div className="py-2">
          <ConnectorLine tone="plain">
            {`${COPY.bots(others)} you can't edit`}
          </ConnectorLine>
        </div>
      ) : null}
    </>
  );
}

/** Asks which bot to add to Telegram. `children` is the button that asks. */
function TelegramBotPicker(
  props: TelegramEntryProps & {
    readonly onPicked: (() => void) | null;
    readonly children: ReactElement;
  },
): ReactNode {
  const { environmentId, held, telegram } = props;
  const newBot = useNewBotWindow();
  const [asked, setAsked] = useState(false);
  if (asked && (held || newBot?.opened)) setAsked(false);
  const open = asked && !held;
  const editable = useEditableBots(environmentId, open);
  const openChoice = useEffectEvent((): void => {
    // The choice would lie over an open bot, or over the New bot window.
    if (
      !held &&
      botWindowUp(useBotSettingsDialogStore.getState().target) === null &&
      newBot?.opened !== true
    )
      setAsked(true);
  });
  useEffect(
    () => subscribeBotChoice(environmentId, TELEGRAM, () => openChoice()),
    [environmentId],
  );
  const button = useRef<HTMLButtonElement>(null);
  const choices = editableBots(editable, telegram.read, "not in Telegram");
  const create = () => {
    if (!open) return;
    newBot?.open({
      environmentId,
      service: NAME,
      message: newBotMessage(TELEGRAM, null),
      opener: button.current,
    });
  };
  const straightToNew =
    open &&
    newBot !== null &&
    choices.kind === "ready" &&
    choices.bots.length === 0;
  const choosing = open && !straightToNew;
  const goStraightToNew = useEffectEvent(create);
  useEffect(() => {
    if (straightToNew) goStraightToNew();
  }, [straightToNew]);
  return (
    <Dialog open={choosing} onOpenChange={(next) => setAsked(next && !held)}>
      <DialogTrigger asChild ref={button}>
        {props.children}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <ServiceBotList
          service={NAME}
          bots={
            choices.kind === "ready"
              ? choices.bots.map((bot) => ({
                  ...bot,
                  onPick: () => {
                    if (!open) return;
                    setAsked(false);
                    props.onPicked?.();
                    telegram.pick(bot);
                  },
                }))
              : []
          }
          onNewBot={newBot === null ? null : create}
          notice={
            <>
              {choices.kind === "loading" ? <MutedAgentSpinner /> : null}
              {choices.kind === "failed" ? (
                <TeamReadFailed
                  message="Couldn't load bots."
                  onRetry={choices.retry}
                />
              ) : null}
            </>
          }
        />
      </DialogContent>
    </Dialog>
  );
}

/** The bots this person may change that are in Telegram, or that aren't yet. */
function editableBots(
  editable: UseQueryResult<readonly ConnectorEditableBot[]>,
  inTelegram: UseQueryResult<TelegramBotsResponse>,
  which: "in Telegram" | "not in Telegram",
): PickableBots {
  const taken = new Set(inTelegram.data?.taken.map(telegramBotKey));
  const bots =
    inTelegram.data === undefined
      ? []
      : (editable.data ?? []).filter(
          (bot) => taken.has(telegramBotKey(bot)) === (which === "in Telegram"),
        );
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
  readonly begin: () => boolean;
  readonly onConnected: () => void;
  readonly onOver: () => void;
}): ReactNode {
  const { setup, onOver } = props;
  const telegram = useBotTelegram({
    bot: setup.bot,
    offered: true,
    canEdit: true,
    listedLook: setup.listedLook,
  });
  const press = useTelegramCodePress(telegram);
  const { isFetchedAfterMount, unreadSinceMount: unread } = telegram;
  const standing = isFetchedAfterMount ? telegram.standing : null;
  const out = telegram.claiming || telegram.busy;
  const connected = useRef(false);
  const follow = useEffectEvent(
    (kind: TelegramStanding["kind"], stillOut: boolean): void => {
      if (kind === "connected") {
        if (!connected.current) {
          connected.current = true;
          props.onConnected();
        }
        return;
      }
      // What is still out could take the setup this would start with it.
      if (stillOut) return;
      // A bot that was made already is finished, not made again.
      if (props.begin() && telegram.canEdit && kind !== "unfinished")
        press.press(false);
      else if (kind === "none") onOver();
    },
  );
  const kind = standing?.kind ?? null;
  useEffect(() => {
    if (kind !== null) follow(kind, out);
  }, [kind, out]);
  const { line, tone } = setupLine(standing, unread, setup.botName);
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
  standing: TelegramStanding | null,
  unread: BotTelegram["unread"],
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
