import type {
  SlackAppRefusal,
  SlackAppState,
} from "@traycer/protocol/environment/connector-slack-app";
import { ActivityIndicator, Linking } from "react-native";
import { CONNECT_FAILED } from "@/components/settings/environment/connector-refusal";
import { BOT_CHANNELS_COPY } from "@/components/task-bots/bot-channels/bot-channels-copy";
import {
  useSlackAppArrivalRefresh,
  type BotSlackApp,
} from "@/hooks/bot-connectors/use-bot-slack-app";
import { DISCONNECT_FAILED } from "@/hooks/environment/use-direct-connector-action";
import { useAppearance } from "../../../appearance";
import { useNavigator } from "../../../shell/navigator";
import { Group, Row } from "../../../shell/rows";
import { Confirm } from "../../sheets";
import { useConnectorPages } from "./forms";
import { CopyRow, ServiceMark } from "./parts";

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

type ConnectedSlackApp = Extract<
  SlackAppState,
  { readonly state: "connected" }
>;

/** A bot's own Slack app. Its switch applies at once, not with Save. */
export function SlackApp({
  slackApp,
  locked,
  onHandle,
}: {
  slackApp: BotSlackApp;
  locked: boolean;
  /** Connect found that this bot answers with its handle here. */
  onHandle: () => void;
}) {
  const pages = useConnectorPages();
  const go = useNavigator();
  const { colors } = useAppearance();
  useSlackAppArrivalRefresh(slackApp);
  const { query, holder, failed, refusal } = slackApp;
  const { data } = query;
  const slack = <ServiceMark provider="slack" />;
  const spinner = <ActivityIndicator size="small" color={colors.muted} />;

  if (data === undefined)
    return (
      <Group>
        <Row
          title="Slack"
          leading={slack}
          trailing={query.isFetching ? spinner : undefined}
          subtitle={query.isError ? BOT_CHANNELS_COPY.loadFailed : undefined}
        />
        {query.isError && (
          <Row
            title={BOT_CHANNELS_COPY.retry}
            tone="accent"
            disabled={query.isFetching}
            onPress={() => void query.refetch()}
          />
        )}
      </Group>
    );
  if (data.state === "unavailable")
    return (
      <Group>
        <Row title="Slack" leading={slack} />
      </Group>
    );

  const canceling = holder === "disconnect";
  // Null until the read names the install a running Connect made.
  const cancel = (installKey: string | null) => (
    <Row
      key="cancel"
      title="Cancel"
      tone="accent"
      trailing={canceling ? spinner : undefined}
      disabled={locked || installKey === null || canceling}
      onPress={() => {
        if (installKey !== null) void slackApp.disconnect(installKey);
      }}
    />
  );
  const cancelFailed = failed === "disconnect" && (
    <Row key="failed" title={FAILED_COPY.disconnect} tone="error" />
  );
  const starting =
    holder === "connect" && (data.state === "none" || data.state === "sign_in");
  if (data.state === "creating" || starting)
    return (
      <Group>
        <Row
          title="Slack"
          leading={slack}
          trailing={canceling ? undefined : spinner}
        />
        {cancelFailed}
        {cancel(data.state === "creating" ? data.installKey : null)}
      </Group>
    );
  if (data.state === "waiting")
    return (
      <Group>
        <Row
          title="Slack"
          subtitle="Waiting for approval in Slack"
          leading={slack}
        />
        {cancelFailed}
        {cancel(data.installKey)}
      </Group>
    );
  if (data.state === "install")
    return (
      <Group>
        <Row title="Slack" leading={slack} />
        <Row
          title="Install in Slack"
          symbol="arrow.up.right"
          tone="accent"
          onPress={() => void Linking.openURL(data.url)}
        />
        {cancelFailed}
        {cancel(data.installKey)}
      </Group>
    );

  const connected = data.state === "connected" ? data : null;
  const refused = refusal === null ? null : REFUSAL_COPY[refusal];
  const line = failed === null ? refused : FAILED_COPY[failed];
  const ask = (app: ConnectedSlackApp) =>
    go.present({
      title: "Disconnect Slack",
      detents: "fit",
      bare: true,
      render: () => (
        <Confirm
          title="Disconnect Slack?"
          body={`This removes @${app.name} from Slack.`}
          action="Disconnect"
          destructive
          refused={null}
          failure={FAILED_COPY.disconnect}
          run={() => slackApp.disconnect(app.installKey)}
        />
      ),
    });
  return (
    <Group>
      <Row
        title="Slack"
        leading={slack}
        disabled={locked}
        toggle={{
          on: connected !== null,
          onChange: (on) => {
            if (!on) {
              if (connected !== null) ask(connected);
              return;
            }
            slackApp.connect({
              signIn: (onConnected, onCancelled) =>
                pages.connect("slack", {
                  reconnect: true,
                  onConnected,
                  onCancelled,
                }),
              onHandle,
            });
          },
        }}
      />
      {line !== null && <Row title={line} tone="error" />}
      {connected !== null && (
        <CopyRow
          title={`@${connected.name}`}
          subtitle={undefined}
          copy={`@${connected.name}`}
        />
      )}
      {connected !== null && (
        <Row
          title="Open in Slack"
          symbol="arrow.up.right"
          onPress={() => void Linking.openURL(connected.openUrl)}
        />
      )}
    </Group>
  );
}
