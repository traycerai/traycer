import {
  notifyManager,
  replaceEqualDeep,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  HostListItem,
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxLifecycleVerb,
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";

type PressVerb = SandboxLifecycleVerb | "destroy";

interface PressScope {
  readonly client: QueryClient;
  readonly auth: object;
  readonly userId: string | null;
}

interface SandboxPress {
  readonly token: symbol;
  readonly verb: PressVerb;
  readonly location: PressLocation;
  hostId: string | null;
  listed: SandboxSummary | undefined;
  registered: HostSandboxState | undefined;
}

interface PressLocation {
  readonly sandboxId: string;
  readonly presses: Map<string, SandboxPress>;
}

const openPresses = new WeakMap<
  QueryClient,
  Map<string, Map<string, SandboxPress>>
>();

const projectedRows = new WeakMap<object, PressLocation>();
const editedRegistries = new WeakSet<object>();

export const sandboxListReads = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();

const pressStates: Readonly<
  Record<PressVerb, readonly [HostSandboxState, HostSandboxState]>
> = {
  suspend: ["suspending", "suspended"],
  stop: ["stopping", "stopped"],
  resume: ["resuming", "awake"],
  start: ["starting", "awake"],
  destroy: ["destroying", "destroyed"],
};

function pressedState(
  state: HostSandboxState,
  verb: PressVerb,
): HostSandboxState {
  const [moving, destination] = pressStates[verb];
  // A settled destination is stronger evidence than the unanswered request.
  if (state === destination) return state;
  switch (state) {
    case "awake":
    case "suspended":
    case "stopped":
    case "failed":
    case "released":
      return moving;
    default:
      return state;
  }
}

function patchRows<T>(rows: T[], patch: (row: T) => T): T[];
function patchRows<T>(rows: readonly T[], patch: (row: T) => T): readonly T[];
function patchRows<T>(rows: readonly T[], patch: (row: T) => T): readonly T[] {
  let changed: T[] | undefined;
  for (const [index, row] of rows.entries()) {
    const next = patch(row);
    if (next === row) continue;
    changed ??= [...rows];
    changed[index] = next;
  }
  return changed ?? rows;
}

function patchSandboxList(
  data: SandboxListResponse,
  patch: (row: SandboxSummary) => SandboxSummary,
): SandboxListResponse {
  const sandboxes = patchRows(data.sandboxes, patch);
  if (sandboxes === data.sandboxes) return data;
  const updated = { ...data, sandboxes };
  const read = sandboxListReads.get(data);
  if (read !== undefined) sandboxListReads.set(updated, read);
  return updated;
}

function patchRegisteredHosts(
  data: HostListResponse,
  patch: (host: HostListItem, state: HostSandboxState) => HostListItem,
): HostListResponse {
  const hosts = patchRows(data.hosts, (host) => {
    if (
      host.kind !== "sandbox" ||
      host.sandboxState === null ||
      host.sandboxState === undefined
    ) {
      return host;
    }
    return patch(host, host.sandboxState);
  });
  if (hosts === data.hosts) return data;
  const updated = { ...data, hosts };
  editedRegistries.add(updated);
  return updated;
}

function scopeHash(
  client: QueryClient,
  auth: object,
  userId: string | null,
): string {
  return client.defaultQueryOptions({
    queryKey: sandboxQueryKeys.list(auth, userId),
  }).queryHash;
}

function scopePresses(
  client: QueryClient,
  auth: object,
  userId: string | null,
) {
  return openPresses.get(client)?.get(scopeHash(client, auth, userId));
}

function pressForProjectedRow(row: object): SandboxPress | undefined {
  const location = projectedRows.get(row);
  return location?.presses.get(location.sandboxId);
}

export function isServerSandboxRow(row: SandboxSummary): boolean {
  return !projectedRows.has(row);
}

/** Lifecycle decisions use the last server row while this window's press is open. */
export function serverSandboxRow<T extends SandboxSummary | undefined | null>(
  row: T,
): SandboxSummary | T;
export function serverSandboxRow<T extends HostListItem | null>(
  row: T,
): HostListItem | T;
export function serverSandboxRow(
  row: SandboxSummary | HostListItem | undefined | null,
): SandboxSummary | HostListItem | undefined | null {
  if (row === undefined || row === null) return row;
  const press = pressForProjectedRow(row);
  if (press === undefined) return row;
  if ("state" in row) return press.listed ?? row;
  const sandboxState = press.registered;
  return sandboxState === undefined || sandboxState === row.sandboxState
    ? row
    : { ...row, sandboxState };
}

function showSandboxPress(
  row: SandboxSummary,
  press: SandboxPress,
  serverState: HostSandboxState,
) {
  const state = pressedState(serverState, press.verb);
  const next = row.state === state ? row : { ...row, state };
  if (state !== serverState) projectedRows.set(next, press.location);
  return next;
}

function showRegisteredPress(
  host: HostListItem,
  press: SandboxPress,
  serverState: HostSandboxState,
) {
  const sandboxState = pressedState(serverState, press.verb);
  const next =
    host.sandboxState === sandboxState ? host : { ...host, sandboxState };
  if (sandboxState !== serverState) projectedRows.set(next, press.location);
  return next;
}

function hostRows(data: unknown): readonly object[] {
  if (
    typeof data !== "object" ||
    data === null ||
    !("hosts" in data) ||
    !Array.isArray(data.hosts)
  ) {
    return [];
  }
  return data.hosts.filter(
    (row: unknown) => typeof row === "object" && row !== null,
  );
}

export function shareRegisteredHostData(
  previous: unknown,
  data: unknown,
): unknown {
  const shared = replaceEqualDeep(previous, data);
  if (
    shared === data ||
    typeof data !== "object" ||
    data === null ||
    !editedRegistries.has(data)
  )
    return shared;
  const input = hostRows(data);
  const result = hostRows(shared);
  for (const [index, host] of result.entries()) {
    const location = projectedRows.get(input[index]);
    if (location !== undefined) projectedRows.set(host, location);
  }
  return shared;
}

export function optimisticSandboxList(
  scope: PressScope,
  data: SandboxListResponse,
  readAborted: () => boolean,
): SandboxListResponse {
  const { client, auth, userId } = scope;
  const presses = scopePresses(client, auth, userId);
  if (presses === undefined || readAborted()) return data;
  const discovered = new Map<string, SandboxPress>();
  const patched = patchSandboxList(data, (row) => {
    const press = presses.get(row.id);
    if (press === undefined) return row;
    press.listed = row;
    if (press.hostId !== row.hostId) discovered.set(row.hostId, press);
    press.hostId = row.hostId;
    return showSandboxPress(row, press, row.state);
  });
  if (discovered.size !== 0) {
    editCachedLists(
      scope,
      (list) => list,
      (registry) =>
        patchRegisteredHosts(registry, (host, state) => {
          const press = discovered.get(host.hostId);
          if (press === undefined) return host;
          press.registered = state;
          return showRegisteredPress(host, press, state);
        }),
    );
  }
  return patched;
}

export function optimisticRegisteredHosts(
  { client, auth, userId }: PressScope,
  data: HostListResponse | null,
  readAborted: () => boolean,
): HostListResponse | null {
  const presses = scopePresses(client, auth, userId);
  if (presses === undefined || data === null || readAborted()) return data;
  const byHost = new Map(
    [...presses.values()].map((press) => [press.hostId, press]),
  );
  return patchRegisteredHosts(data, (host, state) => {
    const press = byHost.get(host.hostId);
    if (press === undefined) return host;
    press.registered = state;
    return showRegisteredPress(host, press, state);
  });
}

interface SandboxPressTarget {
  readonly sandboxId: string;
  readonly hostId: string | null;
}

function editCachedLists(
  { client, auth, userId }: PressScope,
  patchList: (data: SandboxListResponse) => SandboxListResponse,
  patchRegistry: (data: HostListResponse) => HostListResponse,
): void {
  notifyManager.batch(() => {
    const listKey = sandboxQueryKeys.list(auth, userId);
    const list = client.getQueryState<SandboxListResponse | null>(listKey);
    if (list?.data !== null && list?.data !== undefined) {
      const updated = patchList(list.data);
      if (updated !== list.data) {
        client.setQueryData(listKey, updated, {
          updatedAt: list.dataUpdatedAt,
        });
      }
    }
    const registryKey = authQueryKeys.registeredHosts(auth, userId);
    const registry = client.getQueryState<HostListResponse | null>(registryKey);
    if (registry?.data !== null && registry?.data !== undefined) {
      const updated = patchRegistry(registry.data);
      if (updated !== registry.data) {
        client.setQueryData(registryKey, updated, {
          updatedAt: registry.dataUpdatedAt,
        });
      }
    }
  });
}

function cancelListReads(
  client: QueryClient,
  auth: object,
  userId: string | null,
) {
  return Promise.all([
    client.cancelQueries({
      queryKey: sandboxQueryKeys.list(auth, userId),
      exact: true,
    }),
    client.cancelQueries({
      queryKey: authQueryKeys.registeredHosts(auth, userId),
      exact: true,
    }),
  ]);
}

export async function beginSandboxPress(
  { client, auth, userId }: PressScope,
  target: SandboxPressTarget,
  verb: PressVerb,
): Promise<symbol> {
  let scopes = openPresses.get(client);
  if (scopes === undefined) {
    scopes = new Map();
    openPresses.set(client, scopes);
  }
  const key = scopeHash(client, auth, userId);
  let presses = scopes.get(key);
  if (presses === undefined) {
    presses = new Map();
    scopes.set(key, presses);
  }
  const previous = presses.get(target.sandboxId);
  const press: SandboxPress = {
    token: Symbol(),
    verb,
    location: { sandboxId: target.sandboxId, presses },
    hostId: target.hostId ?? previous?.hostId ?? null,
    listed: previous?.listed,
    registered: previous?.registered,
  };
  presses.set(target.sandboxId, press);
  if (previous !== undefined) {
    previous.listed = undefined;
    previous.registered = undefined;
  }
  await cancelListReads(client, auth, userId);
  if (presses.get(target.sandboxId) !== press) return press.token;

  editCachedLists(
    { client, auth, userId },
    (data) =>
      patchSandboxList(data, (row) => {
        if (row.id !== target.sandboxId) return row;
        press.hostId = row.hostId;
        const listed = press.listed ?? row;
        press.listed = listed;
        return showSandboxPress(row, press, listed.state);
      }),
    (data) =>
      patchRegisteredHosts(data, (host, state) => {
        if (host.hostId !== press.hostId) return host;
        const registered = press.registered ?? state;
        press.registered = registered;
        return showRegisteredPress(host, press, registered);
      }),
  );
  return press.token;
}

export async function finishSandboxPress(
  { client, auth, userId }: PressScope,
  sandboxId: string,
  token: symbol,
  failed: boolean,
): Promise<boolean> {
  const key = scopeHash(client, auth, userId);
  const scopes = openPresses.get(client);
  const presses = scopes?.get(key);
  const press = presses?.get(sandboxId);
  if (scopes === undefined || presses === undefined || press?.token !== token)
    return false;

  // Reads issued before the reply cannot settle this press's cache state.
  await cancelListReads(client, auth, userId);
  if (presses.get(sandboxId) !== press) return false;
  presses.delete(sandboxId);
  if (presses.size === 0) scopes.delete(key);
  if (scopes.size === 0) openPresses.delete(client);
  const { hostId, listed, registered } = press;
  press.listed = undefined;
  press.registered = undefined;
  if (!failed) return false;
  const [moving] = pressStates[press.verb];
  editCachedLists(
    { client, auth, userId },
    (data) =>
      patchSandboxList(data, (row) =>
        row.id === sandboxId && row.state === moving && listed !== undefined
          ? listed
          : row,
      ),
    (data) =>
      patchRegisteredHosts(data, (host, state) =>
        host.hostId === hostId && state === moving && registered !== undefined
          ? { ...host, sandboxState: registered }
          : host,
      ),
  );
  return listed !== undefined || registered !== undefined;
}
