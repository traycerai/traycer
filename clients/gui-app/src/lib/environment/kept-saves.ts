import type { QueryKey } from "@tanstack/react-query";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";

type Method = keyof HostRpcRegistry & string;

/**
 * A setting the service saved, drawn over the list of the computer it was made
 * on until that computer has it.
 */
export interface KeptSave<List> {
  readonly hostId: string;
  readonly environmentId: string;
  readonly viewerId: string;
  /** The setting it is a value of: a later save of it takes this one's place. */
  readonly row: string;
  /** The list with the saved value in it. */
  readonly show: (list: List) => List;
}

export interface KeptChange<List> extends Pick<KeptSave<List>, "row" | "show"> {
  /** What else the computer answers differently once it has the save. */
  readonly alsoRead: readonly Method[];
}

/**
 * The kept saves of one list a computer answers. The list itself is never
 * edited, so whoever acts on what the computer will do reads only what the
 * computer said.
 */
export interface KeptSaves<List> {
  readonly method: Method;
  readonly listKey: (hostId: string) => QueryKey;
  readonly store: StoreApi<readonly KeptSave<List>[]>;
}

function keptSavesOf<M extends Method>(
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
): KeptSaves<ResponseOfMethod<HostRpcRegistry, M>> {
  return {
    method,
    listKey: (hostId) =>
      hostQueryKeys.method<HostRpcRegistry, M>(hostId, method, params),
    store: createStore<
      readonly KeptSave<ResponseOfMethod<HostRpcRegistry, M>>[]
    >(() => []),
  };
}

export const keptProviderSaves = keptSavesOf("providers.list", {
  native: null,
});
export const keptVariableSaves = keptSavesOf("config.env.list", {});
export const keptBrowserSaves = keptSavesOf("config.browser.get", {});

export function keepSave<List>(
  kept: KeptSaves<List>,
  save: KeptSave<List>,
): void {
  kept.store.setState(
    (saves) => [
      ...saves.filter(
        (other) =>
          other.hostId !== save.hostId ||
          other.viewerId !== save.viewerId ||
          other.row !== save.row,
      ),
      save,
    ],
    true,
  );
}

/** Whether a page already draws the save of `row` that was just answered. */
export function isSaveKept<List>(
  kept: KeptSaves<List>,
  hostId: string,
  row: string,
): boolean {
  return kept.store
    .getState()
    .some((save) => save.hostId === hostId && save.row === row);
}

/** Ends `save` alone. False when a later save, or a refresh, already had. */
export function endKeptSave<List>(
  kept: KeptSaves<List>,
  save: KeptSave<List>,
): boolean {
  if (!kept.store.getState().includes(save)) return false;
  kept.store.setState((saves) => saves.filter((other) => other !== save), true);
  return true;
}

export function keptSavesOn<List>(
  kept: KeptSaves<List>,
  hostId: string,
): readonly KeptSave<List>[] {
  return kept.store.getState().filter((save) => save.hostId === hostId);
}

function endSavesInEnvironment<List>(
  kept: KeptSaves<List>,
  environmentId: string,
  viewerId: string,
): void {
  kept.store.setState(
    (saves) =>
      saves.filter(
        (save) =>
          save.environmentId !== environmentId || save.viewerId !== viewerId,
      ),
    true,
  );
}

/** An undo in one environment may take back any kept save there for that viewer. */
export function endEnvironmentKeptSaves(
  environmentId: string,
  viewerId: string,
): void {
  endSavesInEnvironment(keptProviderSaves, environmentId, viewerId);
  endSavesInEnvironment(keptVariableSaves, environmentId, viewerId);
  endSavesInEnvironment(keptBrowserSaves, environmentId, viewerId);
}

/** `variables` with `key` set to `entry`, last when it is new, or without it for null. */
export function withVariable<Entry extends { readonly key: string }>(
  variables: readonly Entry[],
  key: string,
  entry: Entry | null,
): Entry[] {
  if (entry === null)
    return variables.filter((variable) => variable.key !== key);
  return variables.some((variable) => variable.key === key)
    ? variables.map((variable) => (variable.key === key ? entry : variable))
    : [...variables, entry];
}
