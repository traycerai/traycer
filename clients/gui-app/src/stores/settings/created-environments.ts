import type { ConfigurationPick } from "@/lib/settings-environment-pages";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";

export interface Created {
  userId: string;
  id: string;
  name: string;
  owner: string;
  pick: ConfigurationPick;
  viewer: number;
}

export const useWaiting = create<readonly Created[]>(() => []);

export function sameAccount(userId: string) {
  const state = useAuthStore.getState();
  return (
    state.status === "signed-in" &&
    state.contextMetadata?.userId === userId &&
    state.contextMetadata.actingEnvironmentId === undefined
  );
}

export function followCreatedEnvironment(entry: Created) {
  if (!sameAccount(entry.userId) || entry.viewer !== currentViewerGeneration())
    return;
  const page = useEnvironmentsPageStore.getState();
  if (page.searchQuery) page.setSearchQuery("");
  useWaiting.setState(
    (rows) => [
      ...rows.filter(
        (row) => row.viewer === entry.viewer && row.id !== entry.id,
      ),
      entry,
    ],
    true,
  );
  page.previewEnvironment(entry.pick);
}

export function useReceipts() {
  const viewer = useAuthStore((state) =>
    state.status === "signed-in" &&
    state.contextMetadata?.actingEnvironmentId === undefined
      ? state.contextMetadata?.userId
      : undefined,
  );
  const generation = currentViewerGeneration();
  return useWaiting(
    useShallow((entries) =>
      entries.filter(
        (row) => row.userId === viewer && row.viewer === generation,
      ),
    ),
  );
}

// The receipt establishes the name and ID for Manage. It cannot grant any
// of the permissions that the next directory read supplies.
export function useCreatedPreview() {
  const entries = useReceipts();
  const selected = useEnvironmentsPageStore((state) => state.selectedEnv);
  if (selected?.kind !== "personal" && selected?.kind !== "team") return;
  return entries.find(
    (row) =>
      row.id === selected.environmentId && row.pick.kind === selected.kind,
  );
}
