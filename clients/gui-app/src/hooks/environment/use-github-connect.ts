import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  configurationGithubPressResult,
  ConnectorRevisionConflictError,
  ConnectorStartRefusal,
  disconnectConfigurationGithubAccount,
  listConfigurationConnectors,
  startConfigurationGithubConnect,
  unlinkConfigurationGithubPerson,
  type GithubPress,
} from "@traycer-clients/shared/environment/configuration-connectors";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_CONNECT_COPY as COPY,
  GITHUB_ACCOUNT_COPY,
  type GithubConnectorAccount,
  type GithubConnectorSummary,
  type GithubPressResponse,
} from "@traycer/protocol/environment/connector-installs";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useOpenLink } from "@/lib/links/open-link";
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

type Result = GithubPressResponse["result"];
export type GithubChoice = Extract<Result, { kind: "connected" }>;

export function githubChoiceMatches(
  row: GithubConnectorSummary,
  choice: GithubChoice,
): boolean {
  return row.github.accounts.some(
    (account) =>
      account.status === "connected" &&
      account.linkId === choice.linkId &&
      account.ownershipGeneration === choice.ownershipGeneration &&
      account.revision >= choice.revision &&
      account.installKey === choice.installKey,
  );
}

function refusal(result: Extract<Result, { kind: "refused" }>): string {
  switch (result.code) {
    case "github_identity_mismatch":
      return result.linkedLogin
        ? COPY.mismatch(result.linkedLogin)
        : COPY.failed;
    case "github_owner_required":
      return COPY.ownerRequired(result.accountLogin);
    case "connector_app_update_required":
      return COPY.update;
    case "revision_conflict":
      return COPY.changed;
    default:
      return COPY.failed;
  }
}

function startRefusal(error: unknown): string | null {
  if (!(error instanceof ConnectorStartRefusal)) return null;
  if (error.kind === "refused" && error.code === "github_connect_required")
    return GITHUB_ACCOUNT_COPY.reserved;
  return refusal({ kind: "refused", code: error.code });
}

function uncertainStart(error: unknown): boolean {
  if (error instanceof ConnectorStartRefusal) return false;
  return (
    !(error instanceof EnvironmentCloudError) ||
    error.kind === "no_response" ||
    error.kind === "unavailable"
  );
}

type Action =
  | { kind: "start"; press: GithubPress; opener: Element | null }
  | { kind: "disconnect"; account: GithubConnectorAccount }
  | { kind: "unlink" };

interface Attempt {
  readonly read: ConnectorServicesRenderedContinuation;
  readonly current: () => boolean;
  readonly action: Action;
  readonly selectionVersion: string;
  readonly connected: (choice: GithubChoice) => void;
  expires: number;
  operation: { kind: "start" | "status" | "cancel" } | null;
  cancelled: boolean;
  startFailure: string | null;
}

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

async function refresh(
  read: ConnectorServicesRenderedContinuation,
  change: "unchanged" | "viewer",
) {
  await invalidateReads(read, change);
  // A finished press can leave the page before the refresh. Inactive
  // queries keep their previous answer until someone observes them again.
  if (read.query.isActive()) await retireUnreplacedConnectorRead(read);
}

export interface GithubConnection {
  readonly row: GithubConnectorSummary | undefined;
  readonly isFetching: boolean;
  readonly busy: boolean;
  readonly waiting: boolean;
  readonly opener: Element | null;
  readonly message: string | null;
  readonly connect: () => void;
  readonly link: () => void;
  readonly unlink: () => void;
  readonly disconnect: (account: GithubConnectorAccount) => void;
  readonly refresh: () => void;
  readonly cancel: () => void;
}

type Operation = () => Promise<void>;

// The press and browser URL stay in the operation, outside the query cache,
// mutation results and the chat. Status and cancellation share its lifetime.
export function useGithubConnect(
  services: ConnectorServicesResult,
  canEdit: boolean,
  scope: string,
  connected: (choice: GithubChoice) => void,
): GithubConnection {
  const open = useOpenLink();
  const rendered = useRenderedConnectorServicesRead(services.answer);
  const viewAllowed = services.isViewAllowed();
  const row =
    services.isSuccess && viewAllowed
      ? services.data?.connectors.find(
          (item): item is GithubConnectorSummary => "github" in item,
        )
      : undefined;
  const active = useRef<Attempt | null>(null);
  const [watch, setWatch] = useState<Action | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const identity = JSON.stringify([
    services.viewKey,
    services.answer?.generation,
    services.accessRefused,
    viewAllowed,
    scope,
    canEdit,
  ]);
  const [owner, setOwner] = useState(identity);
  if (owner !== identity) {
    setOwner(identity);
    setWatch(null);
    setNotice(null);
  }
  const mounted = useRef<string | null>(null);
  useLayoutEffect(() => {
    mounted.current = identity;
    return () => {
      mounted.current = null;
      active.current = null;
    };
  }, [identity]);

  const submitted = useSubmittedSecretInput<Operation>(COPY.failed);
  const { mutate: execute } = usePressCapturedMutation<
    void,
    Error,
    void,
    Operation
  >(submitted.read, {
    retry: false,
    gcTime: 0,
    networkMode: "always",
    mutationFn: (_input, run) => run(),
  });
  function mutate(run: Operation) {
    submitted.set(run);
    execute();
  }

  function finish(attempt: Attempt, message: string | null) {
    if (!attempt.current()) return;
    active.current = null;
    setWatch(null);
    setNotice(message);
  }

  function pending(attempt: Attempt, timeout: string) {
    attempt.operation = null;
    if (attempt.cancelled) finish(attempt, COPY.failed);
    else if (attempt.startFailure) finish(attempt, attempt.startFailure);
    else if (Date.now() >= attempt.expires) finish(attempt, timeout);
  }

  async function settle(
    attempt: Attempt,
    result: Result,
    current: () => boolean,
  ) {
    const { read } = attempt;
    if (result.kind === "pending") {
      pending(attempt, COPY.expired);
      return;
    }
    if (result.kind === "connected" || result.kind === "linked") {
      // This read begins after the committed result. A cached success,
      // another editor's install or a refreshed tools row is not proof.
      // An inactive identity also reads as linked. Linking changes the selection.
      const fresh = await listConfigurationConnectors(
        read.cloud,
        read.environmentId,
      );
      if (!current()) return;
      const github = fresh.connectors.find(
        (item): item is GithubConnectorSummary => "github" in item,
      );
      const verified =
        github !== undefined &&
        (result.kind === "connected"
          ? githubChoiceMatches(github, result)
          : github.github.personLinked &&
            github.github.selectionVersion !== attempt.selectionVersion);
      void refresh(read, verified ? "viewer" : "unchanged");
      if (!current()) return;
      finish(attempt, verified ? null : COPY.changed);
      if (verified && result.kind === "connected") attempt.connected(result);
      return;
    }
    void refresh(read, "unchanged");
    if (result.kind === "cancelled" && attempt.cancelled) finish(attempt, null);
    else
      finish(
        attempt,
        result.kind === "refused" ? refusal(result) : COPY[result.kind],
      );
  }

  function check(attempt: Attempt, operation: "status" | "cancel") {
    const { read, action } = attempt;
    if (
      action.kind !== "start" ||
      !attempt.current() ||
      attempt.operation?.kind === "cancel" ||
      (operation === "status" && attempt.operation !== null)
    )
      return;
    // Cancel can overtake an outstanding read (or the create itself).
    if (operation === "cancel") attempt.cancelled = true;
    const request = { kind: operation };
    attempt.operation = request;
    const current = () => attempt.current() && attempt.operation === request;
    mutate(async () => {
      if (!current()) return;
      try {
        const result = await configurationGithubPressResult(
          read.cloud,
          read.environmentId,
          action.press,
          operation,
        ).catch((error) => {
          if (operation !== "cancel" || !current()) throw error;
          // A lost cancellation response can conceal a winning commit.
          return configurationGithubPressResult(
            read.cloud,
            read.environmentId,
            action.press,
            "status",
          );
        });
        if (!current()) return;
        await settle(attempt, result, current);
      } catch {
        if (!current()) return;
        pending(attempt, COPY.failed);
      }
    });
  }

  function reconcile(action: Action | null, operation: "status" | "cancel") {
    const attempt = active.current;
    if (attempt && attempt.action === action) {
      if (operation === "status" && attempt.operation?.kind === "status")
        attempt.operation = null;
      check(attempt, operation);
    }
  }
  const recover = useEffectEvent((action: Action) => {
    const attempt = active.current;
    if (attempt?.action === action) check(attempt, "status");
    return attempt?.action === action && Date.now() < attempt.expires;
  });
  useEffect(() => {
    if (watch?.kind !== "start") return;
    const read = () => {
      recover(watch);
    };
    window.addEventListener("focus", read);
    const timer = window.setInterval(() => {
      if (!recover(watch)) window.clearInterval(timer);
    }, 5000);
    return () => {
      window.removeEventListener("focus", read);
      window.clearInterval(timer);
    };
  }, [watch]);

  async function remove(
    attempt: Attempt,
    action: Exclude<Action, { kind: "start" }>,
    row: GithubConnectorSummary,
  ) {
    const { read } = attempt;
    const { cloud, environmentId } = read;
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
      if (!attempt.current()) return;
      await retireUnreplacedConnectorRead(read);
      finish(attempt, null);
    } catch (error) {
      if (!attempt.current()) return;
      void refresh(read, "unchanged");
      const failure =
        action.kind === "unlink" ? COPY.unlinkFailed : COPY.disconnectFailed;
      finish(
        attempt,
        error instanceof ConnectorRevisionConflictError
          ? COPY.changed
          : failure,
      );
    }
  }

  function send(action: Action) {
    if (
      active.current !== null ||
      mounted.current !== identity ||
      rendered === null ||
      row === undefined
    )
      return;
    if (
      !canEdit &&
      (action.kind === "disconnect" ||
        (action.kind === "start" && action.press.purpose === "install"))
    )
      return;
    const read = captureRenderedConnectorServices({
      ...rendered,
      authorized: true,
    });
    if (!read) {
      setNotice(COPY.changed);
      void services.refetch();
      return;
    }
    const lifetime = captureConnectorServicesContinuation({
      ...read,
      authorized: true,
    });
    if (!lifetime) return;
    const attempt: Attempt = {
      read,
      action,
      selectionVersion: row.github.selectionVersion,
      connected,
      current: () => active.current === attempt && lifetime.current(),
      expires: Date.now() + 10 * 60_000,
      // Until start settles, authn may have no press to read. Cancel can
      // still create a cancelled press before the start request arrives.
      operation: action.kind === "start" ? { kind: "start" } : null,
      cancelled: false,
      startFailure: null,
    };
    active.current = attempt;
    setWatch(action);
    setNotice(null);
    mutate(async () => {
      if (!attempt.current()) return;
      if (!read.current()) {
        finish(attempt, COPY.changed);
        return;
      }
      const { cloud, environmentId } = read;
      if (action.kind !== "start") {
        await remove(attempt, action, row);
        return;
      }
      const { press } = action;
      const completeStart = () => {
        if (!attempt.current() || attempt.cancelled) return false;
        attempt.operation = null;
        return true;
      };
      const startOnce = () =>
        startConfigurationGithubConnect(cloud, environmentId, press, row);
      try {
        // An uncertain start may have committed. Reusing its press ID once
        // recovers the original URL without creating another press.
        const answer = await startOnce().catch((error) => {
          if (
            !uncertainStart(error) ||
            !attempt.current() ||
            attempt.cancelled ||
            Date.now() >= attempt.expires
          )
            throw error;
          return startOnce();
        });
        if (!completeStart()) return;
        attempt.expires = Math.min(attempt.expires, answer.expiresAtMs);
        if (Date.now() >= attempt.expires) check(attempt, "status");
        else {
          try {
            await open(answer.url, "github-connect", null);
          } catch {
            if (!attempt.cancelled) finish(attempt, COPY.browserFailed);
          }
        }
      } catch (error) {
        if (!completeStart()) return;
        const message = startRefusal(error);
        if (message !== null) {
          finish(attempt, message);
        } else if (error instanceof ConnectorRevisionConflictError) {
          attempt.startFailure = COPY.changed;
          void refresh(read, "unchanged");
          check(attempt, "status");
        } else if (!uncertainStart(error)) {
          finish(attempt, COPY.failed);
        } else {
          attempt.startFailure = COPY.failed;
          check(attempt, "status");
        }
      }
    });
  }

  function start(purpose: GithubPress["purpose"]) {
    // A native disabled button can lose focus before the waiting row mounts.
    send({
      kind: "start",
      press: { purpose, pressId: crypto.randomUUID() },
      opener: document.activeElement,
    });
  }

  return {
    row,
    isFetching: services.isFetching,
    busy: watch !== null,
    waiting: watch?.kind === "start",
    opener: watch?.kind === "start" ? watch.opener : null,
    message: notice,
    connect: () => start("install"),
    link: () => start("person-link"),
    unlink: () => send({ kind: "unlink" }),
    disconnect: (account) => send({ kind: "disconnect", account }),
    refresh: () => reconcile(watch, "status"),
    cancel: () => reconcile(watch, "cancel"),
  };
}
