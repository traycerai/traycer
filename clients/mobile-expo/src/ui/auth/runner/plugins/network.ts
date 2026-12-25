import {
  addNetworkStateListener,
  getNetworkStateAsync,
  NetworkStateType,
  type NetworkState,
} from "expo-network";
import type { PluginListenerHandle } from "./core";

export interface ConnectionStatus {
  readonly connected: boolean;
  readonly connectionType: "wifi" | "cellular" | "none" | "unknown";
}

function connectionType(
  type: NetworkStateType | undefined,
): ConnectionStatus["connectionType"] {
  switch (type) {
    case NetworkStateType.WIFI:
      return "wifi";
    case NetworkStateType.CELLULAR:
      return "cellular";
    case NetworkStateType.NONE:
      return "none";
    default:
      return "unknown";
  }
}

function statusOf(state: NetworkState): ConnectionStatus {
  return {
    connected: state.isConnected === true,
    connectionType: connectionType(state.type),
  };
}

export const Network = {
  async getStatus(): Promise<ConnectionStatus> {
    return statusOf(await getNetworkStateAsync());
  },
  async addListener(
    _name: "networkStatusChange",
    listener: (status: ConnectionStatus) => void,
  ): Promise<PluginListenerHandle> {
    const subscription = addNetworkStateListener((state) => {
      listener(statusOf(state));
    });
    return { remove: async () => subscription.remove() };
  },
};
