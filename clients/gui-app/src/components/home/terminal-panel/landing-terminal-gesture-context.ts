import { createContext, use } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { HomeWorkspaceSource } from "@/components/home/host-workspace-selector/use-home-workspace-source";
import type { LandingTerminalAvailability } from "./landing-terminal-availability";

/**
 * Read routing through the provider. A pending gesture captures draft,
 * host, client and initial availability. Availability can change while
 * the captured host stays selected. Folder metadata stays live for that
 * draft and host while the panel stays open. Generation zero follows
 * composer placement unless a request for this page or an unscoped
 * request targets another host.
 */
export interface LandingTerminalTarget {
  readonly draftId: string | null;
  readonly hostId: string | null;
  /** Workspace identities used by the primary badge and folder chooser. */
  readonly primaryWorkspacePath: string | null;
  readonly workspacePaths: ReadonlyArray<string>;
  /** Execution directory, including a selected existing worktree's path. */
  readonly launchWorkspacePath: string | null;
  readonly availability: LandingTerminalAvailability;
  readonly generation: number;
  readonly client: HostClient<HostRpcRegistry> | null;
}

export interface LandingTerminalGestureValue {
  /** The focused start page that owns the currently visible panel layout. */
  readonly focusedLandingPageId: string | null;
  /** The effective routing target (captured snapshot while pending, else live). */
  readonly target: LandingTerminalTarget;
  /** Whether an opening gesture is currently pinning the target. */
  readonly pending: boolean;
  /** The pending gesture's generation (for settlement matching), else `null`. */
  readonly pendingGeneration: number | null;
  /**
   * The workspace source for the EFFECTIVE draft (captured draft while pending).
   * Consumers (the folder picker) write through this so a folder lands in the
   * captured draft, not the focused partner.
   */
  readonly workspace: HomeWorkspaceSource;
  /**
   * Capture a fresh opening gesture from current live focus and return it. The
   * only path that reads live host/folder/client — used by panel-open and the
   * reveal-and-create chord. Consumers never capture; they read `target`.
   */
  readonly capture: () => LandingTerminalTarget;
  /** Select a currently attached path and advance the pending generation. */
  readonly selectWorkspacePath: (
    workspacePath: string,
  ) => LandingTerminalTarget | null;
  /** Clear the pending gesture (settlement, collapse, or user tab pick). */
  readonly clearPending: () => void;
}

export const LandingTerminalGestureContext =
  createContext<LandingTerminalGestureValue | null>(null);

/**
 * Read the landing-terminal gesture routing. Throws outside the provider so a
 * consumer can never silently fall back to reading live state.
 */
export function useLandingTerminalGesture(): LandingTerminalGestureValue {
  const value = use(LandingTerminalGestureContext);
  if (value === null) {
    throw new Error(
      "useLandingTerminalGesture must be used within a LandingTerminalGestureProvider",
    );
  }
  return value;
}

/** The effective routing target — the value every host/client/folder read goes through. */
export function useCapturedTerminalTarget(): LandingTerminalTarget {
  return useLandingTerminalGesture().target;
}
