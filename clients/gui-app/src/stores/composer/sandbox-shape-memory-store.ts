import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import type { StageShape } from "@/lib/sandboxes/sandbox-stage-model";
import { preferenceStorage } from "@/lib/persist/preference-storage";

/**
 * Local sandbox choices. Shapes belong to the composer's host and
 * configuration. Automatic startup belongs to the signed-in person and
 * must also work before a host is connected.
 */
interface SandboxShapeMemoryState {
  /** Personal sandbox consent is local to this device and signed-in person. */
  readonly autoStartByUser: Readonly<Record<string, boolean>>;
  readonly setAutoStart: (userId: string, enabled: boolean) => void;
  /** hostId -> configuration key (`personal` or a team id) -> shape. */
  readonly byHost: Readonly<
    Record<string, Readonly<Record<string, StageShape>>>
  >;
  /**
   * hostId -> the configuration last staged, which heads the New group once
   * it collapses past two configurations.
   */
  readonly lastConfigurationByHost: Readonly<Record<string, string>>;
  readonly remember: (
    hostId: string | null,
    configurationKey: string,
    shape: StageShape,
  ) => void;
  readonly rememberConfiguration: (
    hostId: string | null,
    configurationKey: string,
  ) => void;
}

export const useSandboxShapeMemoryStore = create<SandboxShapeMemoryState>()(
  persistRouted(
    (set) => ({
      autoStartByUser: {},
      setAutoStart: (userId, enabled) =>
        set((state) => ({
          autoStartByUser: { ...state.autoStartByUser, [userId]: enabled },
        })),
      byHost: {},
      lastConfigurationByHost: {},
      remember: (hostId, configurationKey, shape) => {
        if (hostId === null) return;
        set((state) => ({
          byHost: {
            ...state.byHost,
            [hostId]: {
              ...state.byHost[hostId],
              [configurationKey]: shape,
            },
          },
        }));
      },
      rememberConfiguration: (hostId, configurationKey) => {
        if (hostId === null) return;
        set((state) => ({
          lastConfigurationByHost: {
            ...state.lastConfigurationByHost,
            [hostId]: configurationKey,
          },
        }));
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.sandboxShapeMemory)),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: (state) => ({
        autoStartByUser: state.autoStartByUser,
        byHost: state.byHost,
        lastConfigurationByHost: state.lastConfigurationByHost,
      }),
    },
  ),
);

/** The remembered shape for a configuration on this host, or `null`. */
export function rememberedSandboxShape(
  byHost: SandboxShapeMemoryState["byHost"],
  hostId: string | null,
  configurationKey: string,
): StageShape | null {
  if (hostId === null) return null;
  return byHost[hostId]?.[configurationKey] ?? null;
}
