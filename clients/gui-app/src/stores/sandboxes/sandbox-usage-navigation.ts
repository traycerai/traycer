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
}

export const useSandboxUsageNavigation = create<SandboxUsageNavigation>(() => ({
  request: null,
}));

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
