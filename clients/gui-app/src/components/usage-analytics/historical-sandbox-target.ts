import type {
  QueryClient,
  QueryState,
  UseQueryResult,
} from "@tanstack/react-query";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { ServingPeer } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type {
  HostSandboxResourcesResponse,
  UsageOwnerScope,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";

export function historicalSelection(
  selected: string,
  roster:
    | readonly { readonly sandboxId: string; readonly label: string }[]
    | null,
) {
  if (selected === "all" || roster === null) return null;
  const matches = roster.filter((row) => row.sandboxId === selected);
  if (matches.length !== 1) return null;
  const row = matches[0];
  const name = row.label.trim();
  if (
    !name ||
    roster.some((other) => other !== row && other.label.trim() === name)
  )
    return null;
  return row;
}

type Observer = Pick<
  UseQueryResult<unknown, unknown>,
  "isSuccess" | "isPlaceholderData" | "refetch"
>;
export interface Selection {
  readonly sandboxId: string;
  readonly label: string;
  readonly owner: UsageOwnerScope;
  readonly roster: Observer & { readonly entryHash: string };
}

export function scopeEnvironment(
  owner: UsageOwnerScope,
  viewer: string,
  environments: readonly SettingsEnvironment[],
) {
  const matches = environments.filter((env) =>
    owner.kind === "environment"
      ? env.environmentId === owner.environmentId
      : env.ownerKind === "user" && env.ownerId === viewer,
  );
  if (matches.length !== 1) return null;
  const env = matches[0];
  return env.ownerKind === "user" && env.ownerId !== viewer ? null : env;
}

export function inactive(list: SandboxListResponse, id: string) {
  return !list.sandboxes.some(
    (row) => row.id === id && row.state !== "destroyed",
  );
}

export interface ReadProps extends Selection {
  readonly auth: AuthService;
  readonly peer: ServingPeer;
  readonly viewer: string;
  readonly environmentId: string | null;
  readonly personal: boolean;
  readonly list: Observer;
  readonly directory: Observer;
}

function matchingRoster(client: QueryClient, props: ReadProps) {
  const roster = client
    .getQueryCache()
    .get<HostSandboxResourcesResponse>(props.roster.entryHash)?.state;
  if (roster?.data?.coverage !== "complete") return null;
  const row = historicalSelection(props.sandboxId, roster.data.sandboxes);
  return row?.label === props.label ? roster : null;
}

type Purpose = "read" | "display" | "checking";

// Use the current query states even if React has yet to deliver the new render.
// A retained match permits a refresh only. Exact reads need successful queries.
export function target(
  client: QueryClient,
  props: ReadProps,
  purpose: Purpose,
) {
  if (!authorized(props)) return null;
  const { viewer, sandboxId, auth } = props;
  const roster = matchingRoster(client, props);
  const directory = client.getQueryState<{
    environments: SettingsEnvironment[];
  }>(
    settingsEnvironmentListKey(viewer, useAuthStore.getState().shareableTeams),
  );
  const list = client.getQueryState<SandboxListResponse | null>(
    sandboxQueryKeys.list(auth, viewer),
  );
  if (!roster || !directory || !list) return null;
  if (!canCheckDirectory(props, directory, purpose)) return null;
  if (list.data ? !inactive(list.data, sandboxId) : !canRecover(list, purpose))
    return null;
  return [
    { state: roster, query: props.roster, maxAge: 300_000 },
    { state: directory, query: props.directory, maxAge: 60_000 },
    { state: list, query: props.list, maxAge: 60_000 },
  ];
}

export function needsRefresh(input: {
  state: Pick<
    QueryState,
    "status" | "isInvalidated" | "fetchStatus" | "dataUpdatedAt"
  >;
  maxAge: number;
}) {
  const { state, maxAge } = input;
  const age = Date.now() - state.dataUpdatedAt;
  return (
    state.status !== "success" ||
    state.isInvalidated ||
    state.fetchStatus !== "idle" ||
    age < 0 ||
    age >= maxAge
  );
}

export function verified(
  entries: readonly { state: Pick<QueryState, "status"> }[],
) {
  return entries.every(({ state }) => state.status === "success");
}

export function available(props: ReadProps) {
  return [props.roster, props.directory, props.list].every(
    (q) => !q.isPlaceholderData,
  );
}

// An empty pending cache keeps an existing check visible. It never offers a first press.
function canRecover(state: Pick<QueryState, "status">, purpose: Purpose) {
  return (
    state.status === "error" ||
    (purpose === "checking" && state.status === "pending")
  );
}

function canCheckDirectory(
  props: ReadProps,
  directory: QueryState<{ environments: SettingsEnvironment[] }>,
  purpose: Purpose,
) {
  // A cold failure permits only a retry of the viewer's directory. A
  // successful answer must resolve the selected scope before Details appears.
  if (!directory.data)
    return canRecover(directory, purpose) && props.environmentId === null;
  const env = scopeEnvironment(
    props.owner,
    props.viewer,
    directory.data.environments,
  );
  if (purpose !== "read" && props.environmentId === null) return env !== null;
  return (
    env?.environmentId === props.environmentId &&
    (env.ownerKind === "user") === props.personal
  );
}

function authorized(props: ReadProps) {
  const state = useAuthStore.getState();
  const peer = useSelectionAuthorityStore.getState().servingPeer;
  return (
    peer?.kind === props.peer.kind &&
    (peer.kind !== "computer" ||
      (props.peer.kind === "computer" && props.peer.hostId === peer.hostId)) &&
    getHostBindingSnapshot()?.auth === props.auth &&
    props.auth.currentAuthEra().identity === props.viewer &&
    state.status === "signed-in" &&
    state.contextMetadata?.userId === props.viewer
  );
}
