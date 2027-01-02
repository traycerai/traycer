import { create } from "zustand";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";

export interface Created {
  userId: string;
  id: string;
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

export function followCreatedEnvironment(userId: string, id: string) {
  if (!sameAccount(userId)) return;
  const page = useEnvironmentsPageStore.getState();
  if (page.searchQuery) page.setSearchQuery("");
  useWaiting.setState(
    (rows) => [...rows.filter((row) => row.id !== id), { userId, id }],
    true,
  );
}
