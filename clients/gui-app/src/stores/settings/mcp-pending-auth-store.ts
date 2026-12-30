import { create } from "zustand";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { dismissBlockedLink } from "@/lib/links/blocked-link-toast";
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
  /** The link this press opened, so a blocked tab's offer ends with it. */
  readonly authorizationUrl: string | null;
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

export const useMcpPendingAuthStore = create<McpPendingAuthStore>()(
  (set, get) => ({
    entries: {},
    replace: (id, expected, next) => {
      const { entries: held } = get();
      if (held[id] !== expected) return;
      const ended =
        next === null && Object.hasOwn(held, id)
          ? held[id].authorizationUrl
          : null;
      if (ended !== null) dismissBlockedLink(ended);
      set((state) => {
        const entries = { ...state.entries };
        if (next === null) delete entries[id];
        else entries[id] = next;
        return { entries };
      });
    },
  }),
);
