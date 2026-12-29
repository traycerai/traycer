import type { ReactNode } from "react";
import { toast } from "sonner";
import { ArrowUpRight, Copy, Trash2, X } from "lucide-react";
import type {
  Action,
  Key,
  Row,
} from "@traycer/protocol/environment/connector-linear-app";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import type { BotLinearApp } from "@/hooks/bot-connectors/use-bot-linear-app";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotChatServicesQuery } from "@/hooks/bot-connectors/use-bot-chat-services";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import { linearHandle, linearStatus } from "./linear-row-model";
import { useServiceNameEditor } from "./service-name-dialog";
import { LinearTeams } from "./linear-teams";
import { BotListeningPanel } from "./listening/bot-listening-panel";
import { useBotListening } from "./listening/use-bot-listening";
import {
  ServiceRow,
  ServiceRowActions,
  ServiceRowButton,
  type ServiceRowAction,
} from "./service-row";
import type { BotMentionsForm } from "./use-bot-mentions";

export interface LinearChannelArgs {
  readonly bot: Key;
  readonly app: BotLinearApp;
  readonly botName: string;
  readonly mentions: BotMentionsForm;
  readonly disabled: boolean;
  readonly sandboxRemoved: boolean;
  readonly leaveOthers: (then: () => void) => void;
  readonly onConnect: () => void;
}

type RowProps = LinearChannelArgs & { readonly row: Row };

function useLinearHearing({ bot, mentions }: RowProps, live: boolean) {
  const services = useBotChatServicesQuery(bot, live);
  const unread = services.isError || serviceUnread(services.data, "linear");
  const retry = () => {
    if (unread) void services.refetch();
    if (mentions.unread("linear")) mentions.retryService("linear");
  };
  const service = unread
    ? null
    : services.data?.services.find((entry) => entry.provider === "linear");
  return {
    teams: service?.everything,
    offersRemoval: !unread && service?.canEdit !== false,
    retry:
      live && (unread || mentions.unread("linear")) ? (
        <ServiceRowButton
          quiet={false}
          disabled={mentions.pending || services.isFetching}
          onClick={retry}
        >
          Retry
        </ServiceRowButton>
      ) : null,
  };
}

function nameEditorKeys({ app, row, sandboxRemoved }: RowProps) {
  // Keep the editor bound to this install during a background read retry.
  // Writes stay disabled until the read succeeds.
  if (sandboxRemoved || !app.canRename) return { installKey: null };
  const installKey = row.ref?.installKey ?? null;
  switch (row.state) {
    case "connected":
    case "no_teams":
    case "name_refused":
    case "naming":
      return { installKey };
    case "needs_approval":
      return { installKey: null, readOnlyInstallKey: installKey };
    default:
      return { installKey: null };
  }
}

export function LinearChannelRow(props: RowProps): ReactNode {
  const { bot, row, mentions, disabled, sandboxRemoved } = props;
  const { name } = row;
  const handle = linearHandle(row);
  const live = handle !== null;
  const hearing = useLinearHearing(props, live);
  const linear = mentions.services.find((entry) => entry.provider === "linear");
  const locked = disabled || sandboxRemoved || !mentions.canEdit;
  const editor = useServiceNameEditor({
    bot,
    provider: "linear",
    ...nameEditorKeys(props),
    disabled: disabled || props.app.busy || !props.app.allowed("disconnect"),
    onConnect: props.onConnect,
    // A lost naming grant can require Approve. Keep the inline error and
    // draft visible until the person closes the dialog.
    onFailedClose: () => void props.app.query.refetch(),
  });
  const listening = useBotListening({
    bot,
    provider: "linear",
    installKey: null,
    mentionsOnly: false,
    first: true,
    connected: live,
    teams: null,
    disabled,
    locked,
    settings: linear ? (
      <LinearTeams
        bot={bot}
        form={mentions}
        service={linear}
        profile={name ?? props.botName}
        locked={locked || mentions.pending || mentions.names.pending}
      />
    ) : undefined,
    leaveOthers: props.leaveOthers,
  });
  return (
    <>
      <ServiceRow
        provider="linear"
        status={
          editor.pending ??
          linearStatus(row, hearing.teams ?? listening.everythingIn)
        }
        menu={listening.menu}
      >
        {hearing.retry}
        <LinearControls
          {...props}
          handle={handle}
          offersRemoval={hearing.offersRemoval}
          nameActions={editor.actions}
        />
      </ServiceRow>
      {editor.dialog}
      {listening.panel === null ? null : (
        <BotListeningPanel {...listening.panel} />
      )}
    </>
  );
}

function nextPress({ app, row, onConnect, sandboxRemoved }: RowProps) {
  const { allowed, press } = app;
  const button = (action: Action, label: string) => ({
    label,
    pending: app.pending(action),
    run: () => press(action),
  });
  if (row.state === "waiting" && allowed("cancel"))
    return button("cancel", COPY.cancel);
  if (sandboxRemoved) return null;
  if (allowed("copy")) {
    const label =
      row.state === "waiting_admin" ? "Copy link again" : COPY.copyAdminLink;
    return button("copy", app.copied ? COPY.copied : label);
  }
  if (allowed("approve")) return button("approve", "Approve");
  if (allowed("reconnect")) return button("reconnect", COPY.reconnect);
  if (!allowed("connect")) return null;
  return row.state === "service"
    ? { label: COPY.reconnect, run: onConnect, pending: false }
    : button("connect", "Add");
}

function LinearControls(
  props: RowProps & {
    readonly handle: string | null;
    readonly offersRemoval: boolean;
    readonly nameActions: readonly ServiceRowAction[];
  },
): ReactNode {
  const { handle, disabled, row, app } = props;
  const { state, workspaceUrl } = row;
  const { allowed, press, busy } = app;
  const next = nextPress(props);
  const held = disabled || busy;
  const openLink = useOpenLink();
  const clipboard = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: () => toast.success(COPY.copied),
    onError: () => toast.error("Couldn’t copy. Try again."),
  });
  const actions: ServiceRowAction[] = [];
  if (handle !== null)
    actions.push({
      icon: Copy,
      label: `Copy ${handle}`,
      external: false,
      destructive: false,
      disabled: false,
      onSelect: () => clipboard.copy(handle),
    });
  if (allowed("cancel") && state !== "waiting")
    actions.push({
      icon: X,
      label: COPY.cancel,
      external: false,
      destructive: false,
      disabled: held,
      onSelect: () => press("cancel"),
    });
  actions.push(...props.nameActions);
  if (allowed("disconnect"))
    actions.push({
      icon: Trash2,
      label: "Remove from Linear",
      external: false,
      destructive: true,
      offersRemoval: props.offersRemoval,
      disabled: held,
      onSelect: () => press("disconnect"),
    });
  return (
    <>
      {next !== null ? (
        <ServiceRowButton quiet={false} disabled={held} onClick={next.run}>
          {next.label}
          {next.pending ? <MutedAgentSpinner /> : null}
        </ServiceRowButton>
      ) : null}
      {workspaceUrl && handle && next === null && state !== "waiting" ? (
        <ServiceRowButton
          quiet={false}
          onClick={(event) => void openLink(workspaceUrl, "service", event)}
        >
          Open in Linear
          <ArrowUpRight aria-hidden />
        </ServiceRowButton>
      ) : null}
      {actions.length > 0 ? (
        <ServiceRowActions
          provider="linear"
          handle={handle ?? props.botName}
          actions={actions}
          setButton={undefined}
        />
      ) : null}
    </>
  );
}
