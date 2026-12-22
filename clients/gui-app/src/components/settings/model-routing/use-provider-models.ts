import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";

/** One provider's models across every account on the answering computer. */
export interface ProviderModels {
  readonly models: readonly GuiAgentModelOption[];
  readonly accountsPending: number;
  readonly error: string | null;
  readonly loaded: boolean;
  readonly refresh: () => void;
}

const NO_MODELS: ProviderModels = {
  models: [],
  accountsPending: 0,
  error: null,
  loaded: false,
  refresh: () => {},
};

/**
 * `harnessId`'s merged list from `client`, read only while `enabled`.
 * `client` null (no computer online) lists nothing.
 */
export function useProviderModels(
  _client: HostClient<HostRpcRegistry> | null,
  _harnessId: GuiHarnessId,
  _enabled: boolean,
): ProviderModels {
  return NO_MODELS;
}
