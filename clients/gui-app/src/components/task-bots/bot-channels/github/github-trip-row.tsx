import type { ReactNode } from "react";
import { GITHUB_ACCOUNT_COPY as COPY } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import {
  githubAccountName,
  githubConnectRefusalView,
  type GithubAccountAction,
} from "@traycer/protocol/environment/github-account-view";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  AttemptWaysOn,
  CopyMessageButton,
  ReturnCodeEntry,
} from "@/components/settings/environment/connector-attempt";
import {
  attemptCancel,
  attemptPhase,
  attemptStatus,
  failedAttemptTone,
} from "@/components/settings/environment/connector-attempt-status";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import type { ConnectorTone } from "@/components/settings/environment/connector-list-row";
import {
  returnActions,
  returnNotice,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { GithubConnectWindows } from "@/components/settings/environment/github-questions";
import type { GithubConnection } from "@/hooks/environment/use-github-connect";
import type { GithubDirectConnect } from "@/stores/settings/github-accounts-store";
import type { ChannelRowMenu } from "../channel-row";
import { ServiceRowButton, type ServiceRowStatus } from "../service-row";
import { useCodeEntry } from "../use-slack-row";
import {
  AccountButton,
  GithubRowExit,
  GithubStatusRow,
} from "./github-bot-row";
import type { GithubTrip, GithubTrips } from "./use-github-trip";

const TONES: Readonly<Record<ConnectorTone, ServiceRowStatus["tone"]>> = {
  plain: "plain",
  done: "done",
  busy: "waiting",
  waiting: "asked",
  asked: "asked",
  attention: "attention",
  failed: "failed",
};

interface TripRowProps {
  readonly trips: GithubTrips;
  /** The window holds every control, Cancel too. */
  readonly locked: boolean;
  /** Opens the row's panel, while another account works. */
  readonly menu: ChannelRowMenu | null;
}

/** GitHub's row while an account is being connected, and when that failed. */
export function GithubTripRow(
  props: TripRowProps & {
    readonly trip: GithubTrip;
    /** The environment's name. Null when unknown. */
    readonly environment: string | null;
    /** Connects an account once more. Null while it can't be done here. */
    readonly onAdd: (() => void) | null;
    /** Takes an account that couldn't be connected further. */
    readonly onGoOn: (
      connect: GithubDirectConnect,
      action: GithubAccountAction,
    ) => void;
  },
): ReactNode {
  const { trip, trips, locked, menu, onAdd } = props;
  switch (trip.kind) {
    case "attempt":
      return trip.view.state.kind === "failed" ? (
        <FailedAttemptRow {...props} view={trip.view} />
      ) : (
        <AttemptRow {...props} view={trip.view} />
      );
    case "connect":
      return <DirectConnectRow {...props} connect={trip.connect} />;
    case "choosing":
      return (
        <GithubStatusRow
          status={{ tone: "waiting", text: COPY.chooseAccount }}
          menu={menu}
          notice={null}
          form={null}
          button={null}
        >
          <GithubRowExit
            label={CONNECTOR_LIST_COPY.cancel}
            disabled={locked}
            onPress={trips.leave}
          />
        </GithubStatusRow>
      );
    case "refused":
      return (
        <GithubStatusRow
          status={{ tone: "failed", text: trip.line }}
          menu={menu}
          notice={null}
          form={null}
          button={
            onAdd === null ? null : (
              <TryAgain disabled={locked} onPress={onAdd} />
            )
          }
        >
          <Dismiss trips={trips} disabled={locked} />
        </GithubStatusRow>
      );
  }
}

/** What GitHub asks on the way, over whatever is on screen. */
export function GithubTripWindows(props: {
  /** Null while the bot's environment isn't listed. */
  readonly source: ConfigurationSource | null;
  readonly connection: GithubConnection;
}): ReactNode {
  return props.source === null ? null : (
    <ConfigurationSourceContext.Provider value={props.source}>
      <GithubConnectWindows connection={props.connection} />
    </ConfigurationSourceContext.Provider>
  );
}

function TryAgain(props: {
  readonly disabled: boolean;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <ServiceRowButton
      quiet={false}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {COPY.tryAgain}
    </ServiceRowButton>
  );
}

function Dismiss(props: {
  readonly trips: GithubTrips;
  readonly disabled: boolean;
}): ReactNode {
  return (
    <GithubRowExit
      label={CONNECTOR_LIST_COPY.dismiss}
      disabled={props.disabled}
      onPress={props.trips.leave}
    />
  );
}

/** While GitHub's page is open in the browser. */
function AttemptRow(
  props: TripRowProps & { readonly view: ReturnView },
): ReactNode {
  const { view, trips, locked, menu } = props;
  const code = useCodeEntry(view);
  const phase = attemptPhase(view);
  if (phase === "failed") return null;
  const { tone, line } = attemptStatus(view, phase, "GitHub", COPY.waiting);
  const cancel = attemptCancel(view);
  return (
    <GithubStatusRow
      status={{ tone: TONES[tone], text: line }}
      menu={menu}
      // The field says itself what is wrong with a code.
      notice={code.view === null ? returnNotice(view) : null}
      form={
        code.view === null ? null : (
          <ReturnCodeEntry
            look="row"
            view={code.view}
            name="GitHub"
            onBack={code.close}
            locked={locked}
          />
        )
      }
      button={
        code.view === null ? (
          <AttemptWaysOn
            view={view}
            look="row"
            onEnterCode={code.open}
            onCopyRequest={null}
            onCancel={trips.leave}
            locked={locked}
            cancelLocked={locked}
          />
        ) : null
      }
    >
      {cancel === null ? null : (
        <GithubRowExit
          label={CONNECTOR_LIST_COPY.cancel}
          disabled={cancel === "waits" || locked}
          onPress={trips.leave}
        />
      )}
    </GithubStatusRow>
  );
}

function FailedAttemptRow(
  props: TripRowProps & {
    readonly view: ReturnView;
    readonly environment: string | null;
  },
): ReactNode {
  const { view, trips, locked, menu } = props;
  const { line, message, retry, waitsForSomeone } = attemptFailure(view, {
    catalogueId: "github",
    name: "GitHub",
    environment: props.environment,
    connectorsUrl: null,
  });
  return (
    <GithubStatusRow
      status={{
        tone: TONES[failedAttemptTone(view, waitsForSomeone)],
        text: line,
      }}
      menu={menu}
      notice={null}
      form={null}
      button={
        <>
          {message === null ? null : (
            <CopyMessageButton
              look="row"
              shown={false}
              message={message}
              label={CONNECTOR_LIST_COPY.copyMessage}
              describedBy={undefined}
            />
          )}
          {retry ? (
            <TryAgain disabled={locked} onPress={returnActions(view).again} />
          ) : null}
        </>
      }
    >
      <Dismiss trips={trips} disabled={locked} />
    </GithubStatusRow>
  );
}

/** One account, connected without a browser. */
function DirectConnectRow(
  props: TripRowProps & {
    readonly connect: GithubDirectConnect;
    readonly onGoOn: (
      connect: GithubDirectConnect,
      action: GithubAccountAction,
    ) => void;
  },
): ReactNode {
  const { connect, trips, locked, menu } = props;
  const name = githubAccountName(connect.accountLogin);
  if (connect.code === null)
    return (
      <GithubStatusRow
        status={{ tone: "waiting", text: `${name} · ${COPY.connecting}` }}
        menu={menu}
        notice={null}
        form={null}
        button={null}
      >
        {null}
      </GithubStatusRow>
    );
  const { tone, line, action, message } = githubConnectRefusalView(
    connect.code,
    name,
  );
  return (
    <GithubStatusRow
      status={{ tone: TONES[tone], text: `${name} · ${line}` }}
      menu={menu}
      notice={null}
      form={null}
      button={
        <>
          {message === null ? null : (
            <CopyMessageButton
              look="row"
              shown={false}
              message={message}
              label={CONNECTOR_LIST_COPY.copyMessage}
              describedBy={undefined}
            />
          )}
          {action === null ? null : (
            <AccountButton
              action={action}
              busy={trips.busy || locked}
              onPress={() => props.onGoOn(connect, action)}
            />
          )}
        </>
      }
    >
      <Dismiss trips={trips} disabled={locked} />
    </GithubStatusRow>
  );
}
