import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { create } from "zustand";

interface CreatedSandbox {
  readonly summary: SandboxSummary;
  readonly listBoundary: number;
}

interface SandboxDetailsStore {
  /** The sandbox the Details drawer is open for, or `null` when closed. */
  readonly sandboxId: string | null;
  /** Evidence for the drawer until a list requested after creation answers. */
  readonly created: CreatedSandbox | null;
}

export const useSandboxDetailsStore = create<SandboxDetailsStore>(() => ({
  sandboxId: null,
  created: null,
}));

/**
 * Opens the Details drawer for one sandbox (`SandboxDetailsDrawerHost`,
 * mounted once at the app root). Callable outside React: a Sandboxes row, the
 * hover card and a notification all open it the same way. Reading Details
 * never wakes or spends.
 */
export function openSandboxDetails(sandbox: string | CreatedSandbox): void {
  useSandboxDetailsStore.setState(
    typeof sandbox === "string"
      ? { sandboxId: sandbox, created: null }
      : { sandboxId: sandbox.summary.id, created: sandbox },
  );
}

export function closeSandboxDetails(): void {
  useSandboxDetailsStore.setState({ sandboxId: null, created: null });
}
