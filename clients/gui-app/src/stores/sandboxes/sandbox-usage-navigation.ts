import { create } from "zustand";
import { useAuthStore } from "@/stores/auth/auth-store";

interface SandboxUsageNavigation {
  readonly request: {
    readonly epicId: string;
    readonly sandboxId: string;
    readonly name: string | null;
    readonly origin?: "card" | "task";
    readonly viewerId?: string | null;
  } | null;
  readonly openMenuDialogCounts: Readonly<Record<string, number>>;
}

export const useSandboxUsageNavigation = create<SandboxUsageNavigation>(() => ({
  request: null,
  openMenuDialogCounts: {},
}));

export function registerOpenUsageMenuDialog(epicId: string): () => void {
  useSandboxUsageNavigation.setState((state) => ({
    openMenuDialogCounts: {
      ...state.openMenuDialogCounts,
      [epicId]: (state.openMenuDialogCounts[epicId] ?? 0) + 1,
    },
  }));
  return () => {
    useSandboxUsageNavigation.setState((state) => {
      const next = (state.openMenuDialogCounts[epicId] ?? 0) - 1;
      const counts = { ...state.openMenuDialogCounts };
      if (next <= 0) delete counts[epicId];
      else counts[epicId] = next;
      return { openMenuDialogCounts: counts };
    });
  };
}

export function openSandboxUsage(
  epicId: string,
  sandboxId: string,
  name: string | null,
): void {
  useSandboxUsageNavigation.setState({
    request: {
      epicId,
      sandboxId,
      name,
      origin: "task",
      viewerId: useAuthStore.getState().contextMetadata?.userId ?? null,
    },
  });
}

export function openSandboxUsageFromCard(
  epicId: string,
  sandboxId: string,
  name: string | null,
): void {
  useSandboxUsageNavigation.setState({
    request: {
      epicId,
      sandboxId,
      name,
      origin: "card",
      viewerId: useAuthStore.getState().contextMetadata?.userId ?? null,
    },
  });
}

export function clearSandboxUsage(): void {
  useSandboxUsageNavigation.setState({ request: null });
}
