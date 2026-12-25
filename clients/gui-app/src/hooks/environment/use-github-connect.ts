import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ConnectorRevisionConflictError,
  disconnectConfigurationGithubAccount,
} from "@traycer-clients/shared/environment/configuration-connectors";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_CONNECT_COPY as COPY,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
  type GithubConnectTrip,
} from "@traycer/protocol/environment/connector-installs";
import type { GithubAccountAction } from "@traycer/protocol/environment/github-account-view";
import {
  dismissFailedReturn,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { runConnectorOperation } from "@/components/settings/environment/connector-return-operation";
import {
  connectFromSettings,
  openGithubAccounts,
} from "@/components/settings/environment/unified-connector-connect";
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
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  closeGithubAccountList,
  dropGithubConnect,
  githubConnecting,
  githubListAskers,
  useGithubEnvironment,
  type GithubAccountToConnect,
  type GithubDirectConnect,
  type GithubListAsker,
} from "@/stores/settings/github-accounts-store";
import {
  cancelGithubAccountList,
  connectGithubAccountDirectly,
  rereadGithub,
  type GithubOperationScope,
} from "./github-account-operations";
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

export interface GithubConnection {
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
  readonly attempt: ReturnView | null;
  /** The accounts to connect are shown. */
  readonly listOpen: boolean;
  /** The connections made without a browser that the row doesn't show yet. */
  readonly connects: readonly GithubDirectConnect[];
  /** The `linkId` of the account that is being disconnected. */
  readonly disconnecting: string | null;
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
  /** Takes an account that couldn't be connected further, for whoever asked. */
  readonly goOn: (
    connect: GithubDirectConnect,
    action: GithubAccountAction,
  ) => void;
  readonly dismissConnect: (installationId: string) => void;
  readonly closeList: () => void;
  /** Settles once what came of it is shown. */
  readonly disconnect: (account: GithubConnectorAccount) => Promise<void>;
  /** Puts what became of a write where `message` is shown. Null clears it. */
  readonly say: (message: string | null) => void;
}

export function useGithubConnect(
  services: ConnectorServicesResult,
  canEdit: boolean,
  scope: string,
  connected: (choice: GithubChoice) => void,
): GithubConnection {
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
  const { listOpen, connects: noted } = useGithubEnvironment(ownId);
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
  const [notice, setNotice] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [opener, setOpener] = useState<Element | null>(null);
  if (owner !== identity) {
    setOwner(identity);
    setNotice(null);
    setDisconnecting(null);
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

  // One that failed is settled once the row shows its account connected, by a
  // lost answer or by somebody else. Kept, it would come back after a Disconnect.
  useEffect(() => {
    if (ownId === null || !rendered) return;
    for (const connect of noted) {
      const account = githubConnectedFor(accounts, connect);
      if (connect.code === null || account === null) continue;
      if (!dropGithubConnect(ownId, rendered.cloud, connect.installationId))
        continue;
      const { linkId, ownershipGeneration, revision, installKey } = account;
      void runConnectorOperation(rendered.client, async () => {
        // The answer that got lost would have read this again.
        await rereadGithub(rendered, true);
        if (installKey === null) return;
        for (const tell of connect.askers)
          tell({
            kind: "connected",
            linkId,
            ownershipGeneration,
            revision,
            installKey,
          });
      });
    }
  });

  /** What a press here may act on, when nothing else is under way. */
  function pressed(): {
    readonly row: GithubConnectorSummary;
    readonly read: ConnectorServicesRenderedContinuation;
  } | null {
    if (
      waiting ||
      held.current !== null ||
      mounted.current !== identity ||
      !row ||
      !rendered?.accessCurrent() ||
      !canEdit ||
      githubConnecting(rendered.environmentId)
    )
      return null;
    setNotice(null);
    if (attempt) dismissFailedReturn(attempt);
    return { row, read: rendered };
  }

  /**
   * False when nothing may start now. `others` wait for the account already and
   * are told with this view.
   */
  function begin(
    trip: GithubConnectTrip,
    others: readonly GithubListAsker[],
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
    void connectFromSettings({
      cloud,
      environmentId: read.environmentId,
      read,
      name: "GitHub",
      current: () =>
        held.current === action && shownStill() && read.accessCurrent(),
      lifetime: shownStill,
      target: {
        kind: "github",
        row: press.row,
        trip,
        askers,
      },
      refused: (code, _serverId, failed) => {
        if (!failed && shownStill())
          setNotice(githubRefusalLine(code, {}, null));
      },
    }).finally(() => {
      if (held.current === action) held.current = null;
    });
    return true;
  }

  function choose(
    trip: GithubConnectTrip | null,
    others: readonly GithubListAsker[],
  ): boolean {
    if (trip !== null) return begin(trip, others);
    const press = pressed();
    if (press === null) return false;
    const { cloud, environmentId } = press.read;
    const askers = [...new Set([...others, asker])];
    if (openGithubAccounts(environmentId, cloud, askers)) return true;
    setNotice(githubRefusalLine("connector_return_unavailable", {}, null));
    return false;
  }

  function connectAccount(
    account: GithubAccountToConnect,
    version: string,
  ): void {
    const press = pressed();
    if (press === null) return;
    void connectGithubAccountDirectly(press.read, account, version, asker);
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
  ): void {
    if (!row) return;
    const { installationId, accountLogin, accountType, askers } = connect;
    if (kind === "again") {
      connectAccount(
        { installationId, accountLogin, accountType },
        row.github.signIn?.version ?? row.github.selectionVersion,
      );
      return;
    }
    const started =
      kind === "install"
        ? begin(githubInstallTrip(accountLogin, null), askers)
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
      setNotice(COPY.changed);
      await services.refetch();
      return;
    }
    const lifetime = captureConnectorServicesContinuation({
      ...read,
      authorized: true,
    });
    if (!lifetime) return;
    const action = {};
    const ownsView = () =>
      held.current === action &&
      mounted.current === identity &&
      lifetime.current();
    held.current = action;
    setNotice(null);
    if (attempt) dismissFailedReturn(attempt);
    setDisconnecting(account.linkId);
    await runConnectorOperation(read.client, async () => {
      if (!ownsView() || !read.current()) {
        if (ownsView()) setNotice(COPY.changed);
        return;
      }
      try {
        await disconnectConfigurationGithubAccount(
          read.cloud,
          read.environmentId,
          account,
        );
        // The write outlives the view. Only its original sign-in owns the refresh.
        if (!read.cloud.onOriginSignIn()) return;
        await rereadGithub(read, true);
        if (ownsView() && read.query.isActive())
          await retireUnreplacedConnectorRead(read);
      } catch (error) {
        await refreshAfterRefusal(read, error, ownsView);
        if (!ownsView()) return;
        setNotice(
          error instanceof ConnectorRevisionConflictError
            ? COPY.changed
            : COPY.disconnectFailed,
        );
      }
    }).finally(() => {
      if (held.current !== action) return;
      held.current = null;
      setDisconnecting(null);
    });
  }

  return {
    row,
    scope: row ? rendered : null,
    isFetching: services.isFetching,
    reread: services.refetch,
    waiting,
    busy:
      disconnecting !== null ||
      waiting ||
      noted.some(({ code }) => code === null),
    message: notice,
    opener,
    attempt,
    listOpen,
    connects,
    disconnecting,
    connect: () => {
      if (row) choose(githubConnectTrip(row), []);
    },
    choose: () => {
      chooseAny([]);
    },
    start: (trip) => {
      begin(trip, []);
    },
    connectAccount,
    goOn,
    dismissConnect,
    closeList: () => {
      if (ownId !== null && rendered)
        cancelGithubAccountList(rendered, row?.github.signIn);
    },
    disconnect,
    say: setNotice,
  };
}
