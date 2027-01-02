import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ConnectorRevisionConflictError,
  disconnectConfigurationGithubAccount,
} from "@traycer-clients/shared/environment/configuration-connectors";
import { useHandOverAwaitingBoth } from "@/hooks/environment/use-environment-cloud";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_CONNECT_COPY as COPY,
  githubRequestGoesOn,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
  type GithubConnectTrip,
} from "@traycer/protocol/environment/connector-installs";
import {
  githubHeadView,
  type GithubAccountAction,
} from "@traycer/protocol/environment/github-account-view";
import {
  dismissFailedReturn,
  returnActions,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { runConnectorOperation } from "@/components/settings/environment/connector-return-operation";
import {
  useGithubAccountSetup,
  useSettingsConnect,
} from "@/components/settings/environment/scoped-connector-context";
import { openGithubAccounts } from "@/components/settings/environment/unified-connector-connect";
import {
  githubRefusalLine,
  isAccessDenial,
} from "@/components/settings/environment/connector-refusal";
import {
  githubConnectedFor,
  githubConnectTrip,
  githubInstallTrip,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";
import { useGithubDisconnect } from "@/components/settings/environment/use-server-writes";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  closeGithubAccountList,
  dropGithubConnect,
  githubConnectAskers,
  githubConnecting,
  githubInView,
  githubListAskers,
  noteGithubTakeOver,
  openGithubAccountListOverTrip,
  useGithubEnvironment,
  type GithubAccountToConnect,
  type GithubDirectConnect,
  type GithubListAsker,
} from "@/stores/settings/github-accounts-store";
import {
  cancelGithubAccountList,
  connectGithubAccountDirectly,
  tellGithubConnected,
  type GithubOperationScope,
} from "./github-account-operations";
import { rereadBesideGithub, rereadGithub } from "./github-reread";
import {
  captureConnectorServicesContinuation,
  captureRenderedConnectorServices,
  retireUnreplacedConnectorRead,
  useRenderedConnectorServicesRead,
  type ConnectorServicesRenderedContinuation,
  type ConnectorServicesResult,
} from "./use-connector-services";

export {
  githubChoiceMatches,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";

async function refreshAfterRefusal(
  read: ConnectorServicesRenderedContinuation,
  error: unknown,
  ownsView: () => boolean,
) {
  if (!read.cloud.onOriginSignIn()) return;
  const denied =
    error instanceof EnvironmentCloudError && isAccessDenial(error.kind);
  if (!denied && !ownsView()) return;
  await rereadGithub(read, false);
  // An explicit access denial applies to the original read even after unmount.
  if (denied || read.query.isActive())
    await retireUnreplacedConnectorRead(read);
}

/**
 * Ends `trip`, and starts in its place when no account came of it. GitHub
 * counts as being connected throughout.
 */
async function startInPlaceOf(
  trip: ReturnView,
  { environmentId, cloud }: GithubOperationScope,
  start: () => Promise<void>,
): Promise<void> {
  noteGithubTakeOver(environmentId, cloud, true);
  let started: Promise<void> | null = null;
  try {
    if (await returnActions(trip).giveWay()) started = start();
  } finally {
    noteGithubTakeOver(environmentId, cloud, false);
  }
  await started;
}

/** What a press can begin. */
export interface GithubStarts {
  /** Shows the accounts to connect, after GitHub's approval where it needs one. */
  readonly connect: () => void;
  /** The same, for whichever account, and not for one that lost its sign-in. */
  readonly choose: () => void;
  readonly start: (trip: GithubConnectTrip) => void;
  /** `version` is the sign-in the account was offered for. */
  readonly connectAccount: (
    account: GithubAccountToConnect,
    version: string,
  ) => void;
  /** Takes an account that couldn't be connected further, for whoever waits. */
  readonly goOn: (
    connect: GithubDirectConnect,
    action: GithubAccountAction,
  ) => void;
}

export interface GithubConnection extends GithubStarts {
  /** The current user cannot list accounts after sign-in ends or they unlink. */
  readonly listNeedsSignIn: boolean;
  /** The row menu also offers a choice of user after sign-in ends. */
  readonly anotherAccount: () => void;
  readonly row: GithubConnectorSummary | undefined;
  /** What the row was read with. Null while there is no row. */
  readonly scope: GithubOperationScope | null;
  readonly isFetching: boolean;
  readonly reread: () => Promise<void>;
  /** Something of GitHub's is under way here, and nothing else may start. */
  readonly busy: boolean;
  /** A trip to the browser is under way. */
  readonly waiting: boolean;
  readonly opener: Element | null;
  readonly message: string | null;
  /** Who waited for the account that `message` says wasn't connected. */
  readonly messageAskers: readonly GithubListAsker[];
  readonly attempt: ReturnView | null;
  readonly listOpen: boolean;
  /** Who waits for the account chosen from the connection list. */
  readonly listAskers: readonly GithubListAsker[];
  /** The connections made without a browser that the row doesn't show yet. */
  readonly connects: readonly GithubDirectConnect[];
  /** The `linkId` of the account that is being disconnected. */
  readonly disconnecting: string | null;
  /** What it begins is waited for by `asker` too, also once this view is gone. */
  readonly startsFor: (asker: GithubListAsker) => GithubStarts;
  readonly dismissConnect: (installationId: string) => void;
  /**
   * Leaves the list for an account it doesn't have. It opens again once, when
   * the person is back and GitHub has no answer yet.
   */
  readonly leaveList: () => void;
  /** The person is back in the app. `blocked`: something else is in their way. */
  readonly backToList: (blocked: () => boolean) => Promise<void>;
  readonly closeList: () => void;
  /** Settles once what came of it is shown. */
  readonly disconnect: (account: GithubConnectorAccount) => Promise<void>;
  /** Puts what became of a write where `message` is shown. Null clears it. */
  readonly say: (message: string | null) => void;
}

/** Why nothing was begun or connected, and who waited for it. */
interface ConnectNotice {
  readonly line: string | null;
  readonly askers: readonly GithubListAsker[];
}

const NO_NOTICE: ConnectNotice = { line: null, askers: [] };

function accountListNeedsSignIn(
  row: GithubConnectorSummary | undefined,
): boolean {
  if (row === undefined) return false;
  return (
    row.github.signIn?.status === "ended" ||
    githubHeadView(row.github).signsInFor !== null
  );
}

export function useGithubConnect(
  services: ConnectorServicesResult,
  canEdit: boolean,
  scope: string,
  connected: (choice: GithubChoice) => void,
): GithubConnection {
  const handOver = useHandOverAwaitingBoth();
  const connectFromSettings = useSettingsConnect();
  const withSetup = useGithubAccountSetup();
  const rendered = useRenderedConnectorServicesRead(services.answer);
  const viewAllowed = services.isViewAllowed();
  const row =
    services.isSuccess && viewAllowed && !services.accessRefused
      ? services.data?.connectors.find(
          (item): item is GithubConnectorSummary => "github" in item,
        )
      : undefined;
  const environmentId = row && rendered ? rendered.environmentId : null;
  const ownId = canEdit ? environmentId : null;
  const attempt = useConnectorReturn(ownId, "github", null);
  const {
    listOpen,
    askers: listAskers,
    connects: noted,
  } = useGithubEnvironment(ownId);
  const accounts = row?.github.accounts ?? [];
  const connects = noted.filter(
    (connect) => githubConnectedFor(accounts, connect) === null,
  );
  const waiting = attempt !== null && attempt.state.kind !== "failed";
  const identity = JSON.stringify([
    services.viewKey,
    services.answer?.generation,
    services.accessRefused,
    viewAllowed,
    scope,
    canEdit,
  ]);
  const mounted = useRef<string | null>(null);
  const held = useRef<object | null>(null);
  const [owner, setOwner] = useState(identity);
  const [notice, setNotice] = useState<ConnectNotice>(NO_NOTICE);
  const {
    shown: shownRow,
    disconnecting,
    take,
  } = useGithubDisconnect(ownId, row);
  const [opener, setOpener] = useState<Element | null>(null);
  if (owner !== identity) {
    setOwner(identity);
    setNotice(NO_NOTICE);
    setOpener(null);
  }
  useLayoutEffect(() => {
    mounted.current = identity;
    return () => {
      mounted.current = null;
      held.current = null;
    };
  }, [identity]);

  // Connect outlives a token refresh, which moves `identity`.
  const view = JSON.stringify([services.viewKey, scope, canEdit]);
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    shown.current = view;
    return () => {
      shown.current = null;
    };
  }, [view]);
  const shownStill = () => shown.current === view && services.isViewAllowed();
  // One function for as long as the view stands: asking twice, it is told once.
  const told = useRef<GithubListAsker | null>(null);
  const [asker] = useState<GithubListAsker>(
    () => (choice: GithubChoice) => told.current?.(choice),
  );
  useLayoutEffect(() => {
    told.current = (choice) => {
      if (canEdit && services.isViewAllowed()) connected(choice);
    };
    return () => {
      told.current = null;
    };
  });

  // One that failed is settled once the row shows its account connected, however
  // that came. Kept, it would come back after a Disconnect.
  useEffect(() => {
    if (ownId === null || !rendered) return;
    for (const connect of noted) {
      const account = githubConnectedFor(accounts, connect);
      if (connect.code === null || account === null) continue;
      if (!dropGithubConnect(ownId, rendered.cloud, connect.installationId))
        continue;
      void runConnectorOperation(rendered.client, async () => {
        await rereadGithub(rendered, true);
        tellGithubConnected(githubConnectAskers(connect), account);
      });
    }
  });

  // An owner ends a request without a press here. The answer that shows it read
  // only the row.
  const requests = useRef<{
    readonly environmentId: string;
    readonly linkIds: ReadonlySet<string>;
  } | null>(null);
  const givenUp = useRef<string | null>(null);
  useEffect(() => {
    if (row === undefined || !rendered) return;
    const { environmentId: place } = rendered;
    const before = requests.current;
    const linkIds = new Set(
      accounts.filter(githubRequestGoesOn).map(({ linkId }) => linkId),
    );
    requests.current = { environmentId: place, linkIds };
    if (
      before?.environmentId === place &&
      [...before.linkIds].some(
        (linkId) => linkId !== givenUp.current && !linkIds.has(linkId),
      )
    )
      rereadBesideGithub(rendered);
  });

  function say(line: string | null): void {
    setNotice({ line, askers: [] });
  }

  /**
   * What a press here may act on, when nothing else is under way. A press in
   * the list may, over the trip whose place it takes.
   */
  function pressed(): {
    readonly row: GithubConnectorSummary;
    readonly read: ConnectorServicesRenderedContinuation;
  } | null {
    if (
      (waiting && !listOpen) ||
      disconnecting !== null ||
      held.current !== null ||
      mounted.current !== identity ||
      !row ||
      !rendered?.accessCurrent() ||
      !canEdit ||
      githubConnecting(rendered.environmentId)
    )
      return null;
    setNotice(NO_NOTICE);
    if (attempt) dismissFailedReturn(attempt);
    return { row, read: rendered };
  }

  /** Starts at once, or in place of the trip that the list stands over. */
  function takeOver(start: () => Promise<void>): Promise<void> {
    return waiting && rendered
      ? startInPlaceOf(attempt, rendered, start)
      : start();
  }

  /**
   * False when nothing may start now. `others` wait for the account already and
   * are told with this view.
   */
  function begin(
    trip: GithubConnectTrip,
    others: readonly GithubListAsker[],
    fromList: boolean,
  ): boolean {
    const press = pressed();
    if (press === null) return false;
    const { read } = press;
    const { cloud } = read;
    // The list's own trips go on for whoever opened it.
    const askers = [
      ...new Set([...others, ...githubListAskers(read.environmentId), asker]),
    ];
    closeGithubAccountList(read.environmentId, cloud);
    const action = {};
    held.current = action;
    setOpener(document.activeElement);
    void takeOver(() =>
      connectFromSettings(
        {
          cloud,
          environmentId: read.environmentId,
          read,
          name: "GitHub",
          current: () =>
            held.current === action && shownStill() && read.accessCurrent(),
          lifetime: shownStill,
          needsBots: true,
          target: {
            kind: "github",
            row: press.row,
            trip,
            askers,
            fromList,
          },
          refused: (code, _serverId, failed) => {
            if (!failed && shownStill())
              setNotice({ line: githubRefusalLine(code, {}, null), askers });
          },
        },
        undefined,
      ),
    ).finally(() => {
      if (held.current === action) held.current = null;
    });
    return true;
  }

  function choose(
    trip: GithubConnectTrip | null,
    others: readonly GithubListAsker[],
  ): boolean {
    if (trip !== null) return begin(trip, others, false);
    const press = pressed();
    if (press === null) return false;
    const { cloud, environmentId } = press.read;
    const askers = [...new Set([...others, asker])];
    if (openGithubAccounts(environmentId, cloud, askers)) return true;
    setNotice({
      line: githubRefusalLine("connector_return_unavailable", {}, null),
      askers,
    });
    return false;
  }

  function connectAccount(
    account: GithubAccountToConnect,
    version: string,
    others: readonly GithubListAsker[],
  ): void {
    const press = pressed();
    if (press === null) return;
    const { read } = press;
    const { cloud, environmentId } = read;
    const askers = [...githubListAskers(environmentId), ...others, asker];
    closeGithubAccountList(environmentId, cloud);
    const action = {};
    held.current = action;
    void takeOver(async () => {
      const started = await withSetup(
        read,
        askers,
        () => held.current === action && shownStill() && read.accessCurrent(),
        (origin, waitingForAccount) =>
          connectGithubAccountDirectly(
            { ...read, cloud: origin },
            account,
            version,
            waitingForAccount,
          ),
      );
      if (!started && shownStill())
        setNotice({
          line: githubRefusalLine("connector_return_unavailable", {}, null),
          askers,
        });
    }).finally(() => {
      if (held.current === action) held.current = null;
    });
  }

  async function backToList(blocked: () => boolean): Promise<void> {
    if (ownId === null || !rendered || attempt === null) return;
    const trip = await returnActions(attempt).backToList();
    // Without a view that could show it, it would open by itself later.
    if (trip !== null && githubInView(ownId) && !blocked())
      openGithubAccountListOverTrip(ownId, rendered.cloud, trip.askers);
  }

  function chooseAny(others: readonly GithubListAsker[]): boolean {
    return row
      ? choose(githubConnectTrip(row) && { trip: "connect" }, others)
      : false;
  }

  function dismissConnect(installationId: string): void {
    if (ownId !== null && rendered)
      dropGithubConnect(ownId, rendered.cloud, installationId);
  }

  function goOn(
    connect: GithubDirectConnect,
    { kind }: GithubAccountAction,
    others: readonly GithubListAsker[],
  ): void {
    if (!row) return;
    const { installationId, accountLogin, accountType } = connect;
    const askers = [...others, ...githubConnectAskers(connect)];
    if (kind === "again") {
      connectAccount(
        { installationId, accountLogin, accountType },
        row.github.signIn?.version ?? row.github.selectionVersion,
        askers,
      );
      return;
    }
    const started =
      kind === "install"
        ? begin(githubInstallTrip(accountLogin, null), askers, false)
        : chooseAny(askers);
    if (started) dismissConnect(installationId);
  }

  async function disconnect(account: GithubConnectorAccount): Promise<void> {
    if (
      waiting ||
      held.current !== null ||
      mounted.current !== identity ||
      !row ||
      !rendered ||
      !canEdit
    )
      return;
    const read = captureRenderedConnectorServices({
      ...rendered,
      authorized: true,
    });
    if (!read) {
      say(COPY.changed);
      await services.refetch();
      return;
    }
    const lifetime = captureConnectorServicesContinuation({
      ...read,
      authorized: true,
    });
    if (!lifetime) return;
    const release = take(account);
    if (!release) return;
    const action = {};
    const ownsView = () =>
      held.current === action &&
      mounted.current === identity &&
      lifetime.current();
    held.current = action;
    setNotice(NO_NOTICE);
    if (attempt) dismissFailedReturn(attempt);
    await runConnectorOperation(read.client, async () => {
      if (!ownsView() || !read.current()) {
        if (ownsView()) say(COPY.changed);
        return;
      }
      try {
        await disconnectConfigurationGithubAccount(
          read.cloud,
          read.environmentId,
          account,
        );
        await handOver(read.environmentId);
        givenUp.current = account.linkId;
        // The write outlives the view. Only its original sign-in owns the refresh.
        if (!read.cloud.onOriginSignIn()) return;
        await rereadGithub(read, true);
        if (ownsView() && read.query.isActive())
          await retireUnreplacedConnectorRead(read);
      } catch (error) {
        await refreshAfterRefusal(read, error, ownsView);
        if (!ownsView()) return;
        say(
          error instanceof ConnectorRevisionConflictError
            ? COPY.changed
            : COPY.disconnectFailed,
        );
      }
    }).finally(() => {
      release();
      if (held.current === action) held.current = null;
    });
  }

  function startsFor(others: readonly GithubListAsker[]): GithubStarts {
    return {
      connect: () => {
        if (row) choose(githubConnectTrip(row), others);
      },
      choose: () => {
        chooseAny(others);
      },
      start: (trip) => {
        begin(trip, others, false);
      },
      connectAccount: (account, version) =>
        connectAccount(account, version, others),
      goOn: (connect, action) => goOn(connect, action, others),
    };
  }

  const listNeedsSignIn = accountListNeedsSignIn(row);
  return {
    listNeedsSignIn,
    anotherAccount: () => {
      if (listNeedsSignIn) choose(null, []);
      else chooseAny([]);
    },
    connect: () => startsFor([]).connect(),
    choose: () => startsFor([]).choose(),
    start: (trip) => startsFor([]).start(trip),
    connectAccount: (account, version) =>
      startsFor([]).connectAccount(account, version),
    goOn: (connect, action) => startsFor([]).goOn(connect, action),
    startsFor: (press) => startsFor([press]),
    row: shownRow,
    scope: row ? rendered : null,
    isFetching: services.isFetching,
    reread: services.refetch,
    waiting,
    busy:
      disconnecting !== null ||
      waiting ||
      noted.some(({ code }) => code === null),
    message: notice.line,
    messageAskers: notice.askers,
    opener,
    attempt,
    listOpen,
    listAskers,
    connects,
    disconnecting,
    dismissConnect,
    leaveList: () => {
      begin({ trip: "install" }, [], true);
    },
    backToList,
    closeList: () => {
      if (ownId === null || !rendered) return;
      // The trip under it still needs the sign-in.
      if (waiting) closeGithubAccountList(ownId, rendered.cloud);
      else cancelGithubAccountList(rendered, row?.github.signIn);
    },
    disconnect,
    say,
  };
}
