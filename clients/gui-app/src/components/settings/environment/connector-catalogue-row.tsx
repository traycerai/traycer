import { useConnectorReturn } from "./use-connector-return";
import { selectConnectorReturn } from "./connector-return-broker";
import { ConnectorReturnControls } from "./connector-return-controls";
import { useState, type ReactNode } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { connectorMentionProviderSchema } from "@traycer/protocol/environment/connector-mentions";
import {
  connectorUsageBots,
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { Button } from "@/components/ui/button";
import { NoMatchState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import {
  settleUsageBotSettings,
  openUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { closeSystemOverlay } from "@/lib/settings-navigation";
import { activateTabIntent, openEpicTabIntent } from "@/lib/tab-navigation";
import { ConnectorMark } from "./connector-mark";

export function ConnectorCatalogueList(props: {
  readonly loading: boolean;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  readonly rows: readonly {
    key: string;
    connected: boolean;
    content: ReactNode;
  }[];
}): ReactNode {
  const groups = [
    { label: "Connected", rows: props.rows.filter((row) => row.connected) },
    { label: "Available", rows: props.rows.filter((row) => !row.connected) },
  ];
  return (
    <>
      <Input
        type="search"
        aria-label="Search connectors"
        placeholder="Search connectors"
        value={props.search}
        onChange={(event) => props.onSearch(event.target.value)}
      />
      {!props.loading &&
      props.rows.length === 0 &&
      props.search.trim() !== "" ? (
        <NoMatchState
          things="connectors"
          query={props.search}
          note={null}
          onClear={() => props.onSearch("")}
          size="inline"
          testId={undefined}
        />
      ) : null}
      <ul className="flex min-w-0 flex-col gap-2">
        {groups.flatMap(({ label, rows }) => {
          if (rows.length === 0) return [];
          // Group changes keep the same keyed row mounted, including its
          // unsaved endpoint and tool edits.
          return [
            props.loading ? null : (
              <li key={"heading:" + label} role="presentation" className="pt-2">
                <h3 className="flex items-center gap-2 text-ui-sm font-medium">
                  {label}{" "}
                  <span className="text-muted-foreground">{rows.length}</span>
                </h3>
              </li>
            ),
            ...rows.map((row) => <li key={row.key}>{row.content}</li>),
          ];
        })}
      </ul>
    </>
  );
}

interface UsageProps {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly usage: ConnectorUsageRead;
}

export function ConnectorCatalogueRow(
  props: UsageProps & {
    readonly environmentId: string | null;
    readonly name: string;
    readonly catalogueId: string;
    readonly serverId: string | null;
    readonly canEdit: boolean;
    readonly connected: boolean;
    readonly subtitle?: string | null;
    readonly actions: ReactNode;
  },
): ReactNode {
  const byService = useConnectorReturn(
    props.environmentId,
    props.catalogueId,
    null,
  );
  const byServer = useConnectorReturn(
    props.environmentId,
    null,
    props.serverId,
  );
  const attempt = selectConnectorReturn(byService, byServer);
  const connection =
    !props.canEdit || (attempt?.state.kind === "failed" && props.connected)
      ? null
      : attempt;
  // A failed attempt took nothing from the row: its line joins the rest.
  const idle = !connection || connection.state.kind === "failed";
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 rounded-lg border border-border/60 p-3">
      <span className="flex min-w-0 grow items-center gap-3">
        <ConnectorMark name={props.name} catalogueId={props.catalogueId} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-ui-sm font-medium">{props.name}</span>
          {props.subtitle !== undefined && props.subtitle !== null ? (
            <span className="text-ui-xs text-muted-foreground">
              {props.subtitle}
            </span>
          ) : null}
        </span>
      </span>
      {props.connected && !connection ? (
        <span role="status" className="sr-only">
          Connected
        </span>
      ) : null}
      {idle ? (
        <ConnectorUsage service={props.service} usage={props.usage} />
      ) : null}
      {connection ? <ConnectorReturnControls view={connection} /> : null}
      {idle ? props.actions : null}
    </div>
  );
}

export function ConnectorUsage({ service, usage }: UsageProps): ReactNode {
  if (service?.events?.status !== "connected") return null;
  const account = service.events.installs.find(
    (install) =>
      install.id === service.actionSnapshot.install?.installKey &&
      install.status === "connected",
  )?.vendorAccountLabel;
  const bots = usage === "loading" ? null : connectorUsageBots(service, usage);
  const unavailable = usage === "loading" ? "Loading bots…" : "Unknown";
  return (
    <>
      {account ? (
        <span className="max-w-full truncate text-ui-sm text-muted-foreground">
          {account}
        </span>
      ) : null}
      {bots !== null && bots.length > 0 ? (
        <UsageDisclosure bots={bots} catalogueId={service.catalogueId} />
      ) : (
        <span className="text-ui-sm text-muted-foreground">
          {bots === null ? unavailable : "0 bots"}
        </span>
      )}
    </>
  );
}

function UsageDisclosure(props: {
  readonly bots: readonly ConnectorUsageBot[];
  readonly catalogueId: string;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const { bots } = props;
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <span aria-hidden="true" className="flex items-center gap-0.5">
          {bots.slice(0, 3).map((bot) => (
            <UsageBotMascot key={usageBotKey(bot)} bot={bot} size="xs" />
          ))}
        </span>
        {bots.length === 1 ? "1 bot" : bots.length + " bots"}
        <Chevron className="size-3.5" aria-hidden="true" />
      </Button>
      {expanded ? <UsageBotList {...props} /> : null}
    </>
  );
}

/** An open task's own row is newer than the picture the usage read carried. */
function UsageBotMascot(props: {
  readonly bot: ConnectorUsageBot;
  readonly size: "xs" | "sm";
}): ReactNode {
  const { bot, size } = props;
  return (
    <OpenTaskChatMark
      epicId={bot.taskId}
      chat={{
        chatId: bot.botChatId,
        ownerUserId: bot.botOwnerKey,
        hostId: null,
      }}
      className="size-3.5"
      mascotSize={size}
      fallback={
        <BotMascot
          chatId={bot.botChatId}
          appearance={bot.appearance ?? null}
          size={size}
        />
      }
    />
  );
}

function UsageBotList(props: {
  readonly bots: readonly ConnectorUsageBot[];
  readonly catalogueId: string;
}): ReactNode {
  const navigate = useNavigate();
  const router = useRouter();
  const busy = useBotSettingsDialogStore((state) => state.target !== null);
  const provider = connectorCatalogueProvider(props.catalogueId);
  const channels =
    provider === "slack" ||
    provider === "discord" ||
    provider === "teams" ||
    connectorMentionProviderSchema.safeParse(provider).success;
  function edit(bot: ConnectorUsageBot, opener: HTMLElement): void {
    if (!openUsageBotSettings(bot, channels ? "channels" : "triggers", opener))
      return;
    const pending = useBotSettingsDialogStore.getState().pendingUsage;
    if (!pending) return;
    const cancel = () => settleUsageBotSettings(pending, null);
    closeSystemOverlay();
    activateTabIntent(
      async (options) => {
        try {
          await navigate(options);
          const match = router.state.matches.at(-1);
          if (
            match?.routeId !== "/epics/$epicId/$tabId" ||
            match.params.epicId !== bot.taskId ||
            match.status !== "success"
          )
            cancel();
        } catch (error) {
          cancel();
          throw error;
        }
      },
      openEpicTabIntent({ epicId: bot.taskId, focus: undefined }),
      { onRejected: cancel },
    );
  }
  return (
    <ul className="order-last min-w-0 basis-full divide-y border-t">
      {props.bots.map((bot) => (
        <li
          key={usageBotKey(bot)}
          className="flex min-w-0 items-center gap-2 py-2"
        >
          <UsageBotMascot bot={bot} size="sm" />
          <span className="min-w-0 flex-1 truncate text-ui-sm">
            {bot.title}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={(event) => edit(bot, event.currentTarget)}
          >
            Edit bot
          </Button>
        </li>
      ))}
    </ul>
  );
}
