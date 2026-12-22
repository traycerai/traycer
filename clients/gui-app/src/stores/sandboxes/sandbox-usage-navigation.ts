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
  readonly requestDialogCounts: Readonly<Record<string, number>>;
}

export const useSandboxUsageNavigation = create<SandboxUsageNavigation>(() => ({
  request: null,
  requestDialogCounts: {},
}));

export function registerSandboxUsageRequestDialog(epicId: string): () => void {
  useSandboxUsageNavigation.setState((state) => ({
    requestDialogCounts: {
      ...state.requestDialogCounts,
      [epicId]: (state.requestDialogCounts[epicId] ?? 0) + 1,
    },
  }));
  return () => {
    useSandboxUsageNavigation.setState((state) => {
      const next = (state.requestDialogCounts[epicId] ?? 0) - 1;
      const counts = { ...state.requestDialogCounts };
      if (next <= 0) delete counts[epicId];
      else counts[epicId] = next;
      return { requestDialogCounts: counts };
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
