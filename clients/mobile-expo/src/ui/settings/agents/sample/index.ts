import type { StoreApi } from "zustand";
import { createAppQueryClient } from "@/lib/query-client";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostFetcher,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ComputerClient } from "../../../../client";
import type { Remote } from "../../../../live/directory/rpc";
import { connectionOf } from "../../../../live/sample/host/connection";
import { sampleCloudUrl } from "./cloud";
import { setSampleOpen } from "./mode";
import { sampleRecords } from "./records";

function reset<T>(store: StoreApi<T>): void {
  store.setState(store.getInitialState(), true);
}

/** Forgets where Settings was, which is one sign-in's own. */
function resetPlace(): void {
  reset(useSettingsEnvironmentPickStore);
  reset(useSettingsHostScopeStore);
  reset(useSettingsScopeStore);
  reset(useProvidersFocusStore);
}

/** Shows the pages the sample's person until the answer is called. */
export function openSampleSettings(): () => void {
  resetPlace();
  setSampleOpen(true);
  return () => {
    setSampleOpen(false);
    resetPlace();
  };
}

/** Reads kept for the sample alone. */
export const sampleQueries = createAppQueryClient();

export const sampleComputers: RemoteHostFetcher = async () => ({
  kind: "hosts",
  entries: sampleRecords().world.hosts.map((row) =>
    hostListItemToDirectoryEntry(row, sampleCloudUrl),
  ),
});

/** Carries the reference's calls to the sample's computers, and nowhere else. */
export function sampleMessenger(
  computer: ComputerClient,
): IHostMessenger<HostRpcRegistry> {
  const own = connectionOf(computer);
  const reach = async (hostId: string): Promise<Remote> => {
    const known = sampleRecords().world.hosts.some(
      (row) => row.hostId === hostId,
    );
    // Traycer cloud keeps no computer here, so the app's own one answers.
    const peer =
      !known || hostId === own?.hostId
        ? computer
        : await computer.peer?.(hostId);
    const remote = peer === undefined ? null : connectionOf(peer);
    if (remote === null) throw new Error("Couldn’t reach this computer.");
    return remote;
  };
  const request: IHostMessenger<HostRpcRegistry>["request"] = async (
    method,
    params,
    { authority, idempotencyKey },
  ) => {
    const { session } = await reach(authority.endpoint.hostId);
    return session.sendUnary(
      method,
      params,
      idempotencyKey,
      authority.abortSignal,
      null,
      undefined,
      false,
      null,
    );
  };
  return {
    request,
    requestWithResponseTimeout: (method, params, _, options) =>
      request(method, params, options),
  };
}
