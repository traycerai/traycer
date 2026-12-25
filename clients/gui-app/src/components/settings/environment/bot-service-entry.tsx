import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import { AddToBotPicker } from "./add-to-bot-picker";
import type { BotService } from "./bot-service";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import type { ConnectorUse } from "./connector-list-model";
import {
  ConnectorMenuButton,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  ConnectorTileButton,
} from "./connector-list-row";
import { pickableBots } from "./pickable-bots";
import { useNewServiceBot, type NewServiceBot } from "./use-new-service-bot";
import { useRowPanel } from "./use-row-panel";
import { useUsageBotLinks } from "./use-usage-bot-links";

interface BotServicePicking {
  /** Whether the bots it can be added to are open. */
  readonly picking: boolean;
  readonly onPicking: (picking: boolean) => void;
  /** Something else holds the list's actions for now. */
  readonly held: boolean;
  /** Null for somebody who can't change the environment's connectors. */
  readonly environmentId: string | null;
}

type NewServiceBotActions = Pick<NewServiceBot, "start" | "retry">;

/**
 * Whether a new bot can be started for a service, told to the picker beside
 * it. Drawn only while the picker is open, so a closed one reads nothing.
 */
function NewServiceBotReads(props: {
  readonly ref: Ref<NewServiceBotActions>;
  readonly service: BotService;
  readonly onRead: (read: NewServiceBot["read"]) => void;
}): ReactNode {
  const { ref, service, onRead } = props;
  const { read, start, retry } = useNewServiceBot(service);
  useImperativeHandle(ref, () => ({ start, retry }), [start, retry]);
  const tell = useEffectEvent(onRead);
  useEffect(() => tell(read), [read]);
  return null;
}

/** Picks the bot a service is added to. */
function BotServicePicker(
  props: BotServicePicking & {
    readonly service: BotService;
    readonly environmentId: string;
    /** The one button that opens it. */
    readonly children: ReactElement;
  },
): ReactNode {
  const { service, picking, held } = props;
  const { editing, editWebhooks } = useUsageBotLinks();
  const newBot = useRef<NewServiceBotActions>(null);
  const [newBotRead, setNewBotRead] =
    useState<NewServiceBot["read"]>("loading");
  if (!picking && newBotRead !== "loading") setNewBotRead("loading");
  const read = pickableBots(useEditableBots(props.environmentId, picking));
  const retryComputers = (): void => newBot.current?.retry();
  let bots = read;
  if (read.kind === "ready" && read.bots.length === 0) {
    // An open picker goes straight to a new bot, so whether one can be started
    // has to be known by then.
    if (newBotRead === "loading") bots = { kind: "loading" };
    if (newBotRead === "failed")
      bots = { kind: "failed", retry: retryComputers };
  }
  return (
    <>
      <AddToBotPicker
        title={service.addTo}
        headed
        open={picking}
        onOpenChange={(open) => props.onPicking(open && !held && !editing)}
        bots={bots}
        onPick={(bot, button) => editWebhooks(bot, service.opening, button)}
        onNewBot={newBotRead === "ready" ? () => newBot.current?.start() : null}
      >
        {props.children}
      </AddToBotPicker>
      {picking ? (
        <NewServiceBotReads
          ref={newBot}
          service={service}
          onRead={setNewBotRead}
        />
      ) : null}
    </>
  );
}

/** A service that no bot uses yet. Pressing it picks the bot. */
export function BotServiceTile(
  props: BotServicePicking & { readonly service: BotService },
): ReactNode {
  const { service, environmentId, held } = props;
  const tile = (
    <ConnectorTileButton
      connector={service.id}
      name={service.name}
      disabled={environmentId === null}
      aria-disabled={held || undefined}
    />
  );
  return (
    <li data-connector={service.id} className="min-w-0">
      {environmentId === null ? (
        tile
      ) : (
        <BotServicePicker {...props} environmentId={environmentId}>
          {tile}
        </BotServicePicker>
      )}
    </li>
  );
}

/** A service that bots use, with the way to add it to another. */
export function BotServiceRow(
  props: BotServicePicking & {
    readonly service: BotService;
    readonly usedBy: ConnectorUse;
  },
): ReactNode {
  const { service, usedBy, held, environmentId } = props;
  const [open, setOpen] = useRowPanel(usedBy);
  return (
    <>
      <ConnectorRowHead
        name={service.name}
        catalogueId={service.id}
        wraps={false}
        status={
          <ConnectorStatus
            name={service.name}
            tone="done"
            line={COPY.connected(null)}
          >
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            <ConnectorBotsButton
              usedBy={usedBy}
              whenNone={null}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {environmentId !== null ? (
              <BotServicePicker {...props} environmentId={environmentId}>
                <ConnectorMenuButton
                  name={service.name}
                  pending={false}
                  inert={held}
                />
              </BotServicePicker>
            ) : null}
          </>
        }
      />
      {open === "bots" ? (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={usedBy}
            catalogueId={service.id}
            canEdit={false}
          />
        </ConnectorRowPanel>
      ) : null}
    </>
  );
}
