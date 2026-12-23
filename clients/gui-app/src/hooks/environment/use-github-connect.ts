import { useLayoutEffect, useRef, useState } from "react";
import {
  ConnectorRevisionConflictError,
  disconnectConfigurationGithubAccount,
  unlinkConfigurationGithubPerson,
} from "@traycer-clients/shared/environment/configuration-connectors";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_CONNECT_COPY as COPY,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  dismissFailedReturn,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { runConnectorOperation } from "@/components/settings/environment/connector-return-operation";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import {
  githubRefusalLine,
  isAccessDenial,
} from "@/components/settings/environment/connector-refusal";
import type { GithubChoice } from "@/components/settings/environment/connector-selection";
import {
  useConnectorReturn,
  useGithubPersonReturn,
} from "@/components/settings/environment/use-connector-return";
import { invalidateConfigurationReads } from "./environment-host-list-key";
import {
  captureConnectorServicesContinuation,
  captureRenderedConnectorServices,
  connectorServicesScopeKey,
  connectorServicesViewerFilter,
  retireUnreplacedConnectorRead,
  useRenderedConnectorServicesRead,
  type ConnectorServicesRenderedContinuation,
  type ConnectorServicesResult,
} from "./use-connector-services";
import { invalidateBotConnectorSettings } from "./use-direct-connector-action";

export {
  githubChoiceMatches,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";

async function invalidateReads(
  read: ConnectorServicesRenderedContinuation,
  change: "unchanged" | "environment" | "viewer",
) {
  const { client, environmentId, viewerId } = read;
  invalidateConfigurationReads(client, environmentId, [
    "environment.configuration.mcpServers.list",
    "environment.configuration.items",
  ]);
  if (change !== "unchanged") {
    void invalidateBotConnectorSettings(client);
    // Connect, Link and Unlink change the viewer's identity across environments.
    const grants = { queryKey: ["auth", "sandbox-grants"] };
    void client
      .cancelQueries(grants)
      .then(() => client.invalidateQueries(grants));
  }
  const scope =
    change === "viewer"
      ? connectorServicesViewerFilter(viewerId)
      : { queryKey: connectorServicesScopeKey(environmentId, viewerId) };
  await client.cancelQueries(scope);
  await client.invalidateQueries(scope);
}

async function refreshAfterRefusal(
  read: ConnectorServicesRenderedContinuation,
  error: unknown,
  ownsView: () => boolean,
) {
  if (!read.cloud.onOriginSignIn()) return;
  const denied =
    error instanceof EnvironmentCloudError && isAccessDenial(error.kind);
  if (!denied && !ownsView()) return;
  await invalidateReads(read, "unchanged");
  // An explicit access denial applies to the original read even after unmount.
  if (denied || read.query.isActive())
    await retireUnreplacedConnectorRead(read);
}

export interface GithubConnection {
  readonly row: GithubConnectorSummary | undefined;
  readonly isFetching: boolean;
  readonly busy: boolean;
  readonly waiting: boolean;
  readonly opener: Element | null;
  readonly message: string | null;
  readonly install: ReturnView | null;
  readonly person: ReturnView | null;
  readonly connect: () => void;
  readonly link: () => void;
  readonly unlink: () => void;
  readonly disconnect: (account: GithubConnectorAccount) => void;
}

type Action =
  | { kind: "install" | "person-link" }
  | { kind: "disconnect"; account: GithubConnectorAccount }
  | { kind: "unlink" };

function maySend(action: Action, canEdit: boolean): boolean {
  return canEdit || action.kind === "person-link" || action.kind === "unlink";
}

function isStrictGithubAction(
  action: Action,
): action is Extract<Action, { kind: "disconnect" | "unlink" }> {
  return action.kind === "disconnect" || action.kind === "unlink";
}

function selectGithubActionRead(
  rendered: ConnectorServicesRenderedContinuation,
  strict: boolean,
): ConnectorServicesRenderedContinuation | null {
  if (strict) {
    return captureRenderedConnectorServices({ ...rendered, authorized: true });
  }
  return rendered.accessCurrent() ? rendered : null;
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
  const install = useConnectorReturn(
    canEdit ? environmentId : null,
    "github",
    null,
  );
  const person = useGithubPersonReturn(
    scope === "settings" ? environmentId : null,
  );
  const waiting =
    (install !== null && install.state.kind !== "failed") ||
    (person !== null && person.state.kind !== "failed");
  const identity = JSON.stringify([
    services.viewKey,
    services.answer?.generation,
    services.accessRefused,
    viewAllowed,
    scope,
    canEdit,
  ]);
  const mounted = useRef<string | null>(null);
  const held = useRef<Action | null>(null);
  const [owner, setOwner] = useState(identity);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [opener, setOpener] = useState<Element | null>(null);
  if (owner !== identity) {
    setOwner(identity);
    setNotice(null);
    setRemoving(false);
    setOpener(null);
  }
  useLayoutEffect(() => {
    mounted.current = identity;
    return () => {
      mounted.current = null;
      held.current = null;
    };
  }, [identity]);

  // Connect and Link outlive a token refresh, which moves `identity`.
  const view = JSON.stringify([services.viewKey, scope, canEdit]);
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    shown.current = view;
    return () => {
      shown.current = null;
    };
  }, [view]);

  function send(action: Action) {
    if (
      waiting ||
      held.current !== null ||
      mounted.current !== identity ||
      !row ||
      !rendered ||
      !maySend(action, canEdit)
    )
      return;
    const strict = isStrictGithubAction(action);
    const read = selectGithubActionRead(rendered, strict);
    if (!read) {
      if (strict) {
        setNotice(COPY.changed);
        void services.refetch();
      }
      return;
    }
    const lifetime = captureConnectorServicesContinuation({
      ...read,
      authorized: true,
    });
    if (!lifetime) return;
    const live = strict
      ? () => mounted.current === identity && lifetime.current()
      : () => shown.current === view && services.isViewAllowed();
    const ownsView = () => held.current === action && live();
    const current = () =>
      ownsView() && (strict ? read.current() : read.accessCurrent());
    held.current = action;
    setNotice(null);
    if (install) dismissFailedReturn(install);
    if (person) dismissFailedReturn(person);
    const { cloud, environmentId } = read;
    if (isStrictGithubAction(action)) {
      setRemoving(true);
      void runConnectorOperation(read.client, async () => {
        if (!current()) {
          if (ownsView()) setNotice(COPY.changed);
          return;
        }
        try {
          if (action.kind === "unlink")
            await unlinkConfigurationGithubPerson(
              cloud,
              environmentId,
              row.github.selectionVersion,
            );
          else
            await disconnectConfigurationGithubAccount(
              cloud,
              environmentId,
              action.account,
            );
          // The write outlives the view. Only its original sign-in owns the refresh.
          if (!cloud.onOriginSignIn()) return;
          await invalidateReads(
            read,
            action.kind === "unlink" ? "viewer" : "environment",
          );
          if (ownsView() && read.query.isActive())
            await retireUnreplacedConnectorRead(read);
        } catch (error) {
          await refreshAfterRefusal(read, error, ownsView);
          if (!ownsView()) return;
          const failure =
            action.kind === "unlink"
              ? COPY.unlinkFailed
              : COPY.disconnectFailed;
          setNotice(
            error instanceof ConnectorRevisionConflictError
              ? COPY.changed
              : failure,
          );
        }
      }).finally(() => {
        if (held.current !== action) return;
        held.current = null;
        setRemoving(false);
      });
      return;
    }
    setOpener(document.activeElement);
    void connectFromSettings({
      cloud,
      environmentId,
      read,
      name: "GitHub",
      current,
      lifetime: live,
      target: { kind: "github", row, purpose: action.kind, connected },
      refused: (code, _serverId, failed) => {
        if (!failed && live()) setNotice(githubRefusalLine(code, null));
      },
    }).finally(() => {
      if (held.current === action) held.current = null;
    });
  }

  return {
    row,
    isFetching: services.isFetching,
    waiting,
    busy: removing || waiting,
    message: notice,
    opener,
    install,
    person,
    connect: () => send({ kind: "install" }),
    link: () => send({ kind: "person-link" }),
    unlink: () => send({ kind: "unlink" }),
    disconnect: (account) => send({ kind: "disconnect", account }),
  };
}
