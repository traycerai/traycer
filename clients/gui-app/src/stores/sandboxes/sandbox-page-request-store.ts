import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { create } from "zustand";
import type { HostPageReturn } from "@/stores/settings/hosts-page-store";

interface CreatedSandbox {
  readonly summary: SandboxSummary;
  /** The newest sandbox-list read already sent when the create answered. */
  readonly listBoundary: number;
}

export interface SandboxPageRequest {
  readonly sandboxId: string;
  /** Evidence for the sandbox until a list read sent after its creation answers. */
  readonly created: CreatedSandbox | null;
  readonly returnTo: HostPageReturn | null;
}

interface SandboxPageRequestStore {
  /** The sandbox whose page a person asked for, until it opens or they close it. */
  readonly request: SandboxPageRequest | null;
}

/** The way back from a page opened on Settings ▸ Sandboxes. */
export const RETURN_TO_SANDBOXES: HostPageReturn = {
  section: "sandboxes",
  label: "Sandboxes",
};

export const useSandboxPageRequestStore = create<SandboxPageRequestStore>(
  () => ({ request: null }),
);

/**
 * Asks for one sandbox's page, Settings ▸ Hosts ▸ Overview. Callable outside
 * React. `SandboxPageRequestHost`, mounted once at the app root, opens the
 * page or says why there is none, so a caller needs only the sandbox's id.
 */
export function requestSandboxPage(
  sandbox: string | CreatedSandbox,
  returnTo: HostPageReturn | null,
): void {
  useSandboxPageRequestStore.setState({
    request:
      typeof sandbox === "string"
        ? { sandboxId: sandbox, created: null, returnTo }
        : { sandboxId: sandbox.summary.id, created: sandbox, returnTo },
  });
}

export function clearSandboxPageRequest(): void {
  useSandboxPageRequestStore.setState({ request: null });
}
