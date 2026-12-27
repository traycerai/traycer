import { create } from "zustand";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type {
  NativeAuthPollContext,
  NativeAuthResult,
} from "@traycer/protocol/host/provider-native-schemas";

/** A press survives leaving Settings. Only the matching panel consumes its answer. */
export type McpPendingAuthEntry = {
  readonly key: NativeAuthPollContext & { readonly providerId: ProviderId };
  readonly hostId: string;
  readonly startedAt: number;
  readonly start: Promise<NativeAuthResult> | null;
  readonly opened: boolean;
  readonly instruction: string | null;
};

export function mcpPendingAuthKeyString(
  hostId: string,
  key: McpPendingAuthEntry["key"],
): string {
  return JSON.stringify([
    hostId,
    key.providerId,
    key.scope,
    key.workspaceRoot,
    key.serverName,
  ]);
}

interface McpPendingAuthStore {
  readonly entries: Readonly<Record<string, McpPendingAuthEntry>>;
  readonly replace: (
    id: string,
    expected: McpPendingAuthEntry | undefined,
    next: McpPendingAuthEntry | null,
  ) => void;
}

export const useMcpPendingAuthStore = create<McpPendingAuthStore>()((set) => ({
  entries: {},
  replace: (id, expected, next) =>
    set((state) => {
      if (state.entries[id] !== expected) return state;
      const entries = { ...state.entries };
      if (next === null) delete entries[id];
      else entries[id] = next;
      return { entries };
    }),
}));
