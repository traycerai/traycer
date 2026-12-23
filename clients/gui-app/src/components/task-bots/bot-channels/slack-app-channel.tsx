import { useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import type {
  SlackAppRefusal,
  SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import { CONNECT_FAILED } from "@/components/settings/environment/connector-refusal";
import { BOT_CHANNELS_COPY } from "@/components/task-bots/bot-channels/bot-channels-copy";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Switch } from "@/components/ui/switch";
import {
  useSlackAppArrivalRefresh,
  type BotSlackApp,
} from "@/hooks/bot-connectors/use-bot-slack-app";
import { DISCONNECT_FAILED } from "@/hooks/environment/use-direct-connector-action";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";

const REFUSAL_COPY: Readonly<Record<SlackAppRefusal, string>> = {
  name_needs_latin: "Slack needs a name in Latin letters.",
  name_reserved: "Slack doesn't allow this name.",
  admin_denied: "A Slack admin turned this down.",
  app_limit: "This workspace has reached Slack's app limit.",
  guest: "A Slack guest can't do this.",
};

const FAILED_COPY = {
  connect: CONNECT_FAILED,
  disconnect: DISCONNECT_FAILED,
} as const;

export interface BotChannelConnectOptions {
  /** Go through the service's own page even where it is already connected. */
  readonly reconnect: boolean;
  readonly onCancel: () => void;
}

type ConnectedSlackApp = Extract<
  SlackAppState,
  { readonly state: "connected" }
>;

/**
 * A bot's own Slack app: all of its row to the right of the mark and name.
 * The switch applies at once; the editor's Save has no part in it.
 */
export function SlackAppChannel(props: {
  readonly slackApp: BotSlackApp;
  readonly locked: boolean;
  readonly onConnect: (
    provider: "slack",
    success: () => void,
    options: BotChannelConnectOptions,
  ) => void;
  /** Connect found that this bot answers with its handle here. */
  readonly onHandle: () => void;
}): ReactNode {
  const { slackApp, locked, onConnect, onHandle } = props;
  useSlackAppArrivalRefresh(slackApp);
  return (
    <div className="flex min-h-6 min-w-0 flex-1 items-center justify-end gap-2 text-ui-sm">
      <SlackAppControls
        slackApp={slackApp}
        locked={locked}
        onSwitchOn={() =>
          slackApp.connect({
            signIn: (onSignedIn, onCancelled) =>
              onConnect("slack", onSignedIn, {
                reconnect: true,
                onCancel: onCancelled,
              }),
            onHandle,
          })
        }
      />
    </div>
  );
}

function SlackAppControls(props: {
  readonly slackApp: BotSlackApp;
  readonly locked: boolean;
  readonly onSwitchOn: () => void;
}): ReactNode {
  const { slackApp, locked } = props;
  const { data } = slackApp.query;
  const cancel = (installKey: string | null): ReactNode => (
    <CancelConnect
      slackApp={slackApp}
      installKey={installKey}
      locked={locked}
    />
  );
  if (data === undefined) return <SlackAppUnread slackApp={slackApp} />;
  if (data.state === "unavailable") return null;
  const starting =
    slackApp.holder === "connect" &&
    (data.state === "none" || data.state === "sign_in");
  if (data.state === "creating" || starting)
    return (
      <>
        {slackApp.holder === "disconnect" ? null : (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        )}
        {cancel(data.state === "creating" ? data.installKey : null)}
      </>
    );
  if (data.state === "waiting")
    return (
      <>
        <span
          role="status"
          className="min-w-0 text-right text-ui-xs text-muted-foreground"
        >
          Waiting for approval in Slack
        </span>
        {cancel(data.installKey)}
      </>
    );
  if (data.state === "install")
    return (
      <>
        <SlackLink url={data.url} label="Install in Slack" variant="default" />
        {cancel(data.installKey)}
      </>
    );
  return (
    <SlackAppSwitch
      slackApp={slackApp}
      connected={data.state === "connected" ? data : null}
      refusal={data.state === "none" ? data.refusal : null}
      locked={locked}
      onSwitchOn={props.onSwitchOn}
    />
  );
}

function SlackAppSwitch(props: {
  readonly slackApp: BotSlackApp;
  readonly connected: ConnectedSlackApp | null;
  readonly refusal: SlackAppRefusal | null;
  readonly locked: boolean;
  readonly onSwitchOn: () => void;
}): ReactNode {
  const { slackApp, connected, refusal, locked } = props;
  const [control, setControl] = useState<HTMLButtonElement | null>(null);
  const [asked, setAsked] = useState<ConnectedSlackApp | null>(null);
  const disconnecting = slackApp.holder === "disconnect";
  const refused = refusal === null ? null : REFUSAL_COPY[refusal];
  const line =
    slackApp.failed === null ? refused : FAILED_COPY[slackApp.failed];
  const alert = line === null ? null : <SlackAppAlert line={line} />;
  return (
    <>
      {connected === null ? (
        alert
      ) : (
        <ConnectedApp app={connected} alert={alert} />
      )}
      <Switch
        ref={setControl}
        aria-label="Slack"
        checked={connected !== null}
        disabled={locked}
        onCheckedChange={(on) => {
          if (on) props.onSwitchOn();
          else setAsked(connected);
        }}
      />
      <ConfirmDestructiveDialog
        open={asked !== null && !locked}
        returnFocusTo={control}
        onOpenChange={(open) => {
          if (!open) setAsked(null);
        }}
        title="Disconnect Slack?"
        description={`This deletes @${asked?.name ?? ""} and its direct messages in Slack.`}
        cascadeSummary={null}
        blockedReason={null}
        actionLabel="Disconnect"
        isPending={disconnecting}
        onConfirm={() => {
          if (asked === null) return;
          void slackApp.disconnect(asked.installKey).then(() => setAsked(null));
        }}
      />
    </>
  );
}

function SlackAppAlert(props: { readonly line: string }): ReactNode {
  return (
    <p role="alert" className="min-w-0 text-right text-ui-xs text-destructive">
      {props.line}
    </p>
  );
}

function ConnectedApp(props: {
  readonly app: ConnectedSlackApp;
  /** Wraps with the rest, which has no room beside it on a phone. */
  readonly alert: ReactNode;
}): ReactNode {
  const text = `@${props.app.name}`;
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: null,
  });
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-x-2 gap-y-1">
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 text-right wrap-anywhere">{text}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={clipboard.copied ? "Copied" : "Copy"}
          onClick={() => clipboard.copy(text)}
        >
          {clipboard.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </span>
      <SlackLink
        url={props.app.openUrl}
        label="Open in Slack"
        variant="outline"
      />
      {props.alert}
    </div>
  );
}

function SlackLink(props: {
  readonly url: string;
  readonly label: string;
  readonly variant: "default" | "outline";
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      size="xs"
      variant={props.variant}
      onClick={() => void openLink(props.url, "auth", null)}
    >
      {props.label}
      <ArrowUpRight aria-hidden />
    </Button>
  );
}

function CancelConnect(props: {
  readonly slackApp: BotSlackApp;
  /** Null until the read names the install a running Connect made. */
  readonly installKey: string | null;
  readonly locked: boolean;
}): ReactNode {
  const { slackApp, installKey, locked } = props;
  const canceling = slackApp.holder === "disconnect";
  return (
    // On a narrow phone Cancel goes under the line.
    <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
      {slackApp.failed === "disconnect" ? (
        <SlackAppAlert line={FAILED_COPY.disconnect} />
      ) : null}
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={locked || installKey === null || canceling}
        onClick={() => {
          if (installKey !== null) void slackApp.disconnect(installKey);
        }}
      >
        Cancel
        {canceling ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </div>
  );
}

function SlackAppUnread(props: { readonly slackApp: BotSlackApp }): ReactNode {
  const { isError, isFetching, refetch } = props.slackApp.query;
  return (
    <>
      {isError ? (
        <>
          <span className="min-w-0 text-ui-xs text-destructive">
            {BOT_CHANNELS_COPY.loadFailed}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {BOT_CHANNELS_COPY.retry}
          </Button>
        </>
      ) : null}
      {isFetching ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
    </>
  );
}
