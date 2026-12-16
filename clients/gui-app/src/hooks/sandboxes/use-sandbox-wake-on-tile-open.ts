import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { isSandboxAsleep } from "@traycer-clients/shared/host-client/sandbox-control";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { useHostBinding } from "@/lib/host";
import {
  startFiniteSandboxWake,
  startSandboxWake,
} from "@/lib/sandboxes/sandbox-wake";

/**
 * Wakes a tile's sandbox host. Mounted only for a tile that was OPENED in this
 * session (`SandboxWakeOnTileOpen` gates on the open provenance), never for
 * one a layout restored: opening a tab is the inbound action that wakes it,
 * while a restore (or a session's reconnect loop) waking every sandbox a
 * canvas ever showed would keep forgotten machines awake on the meter.
 *
 * An automatic open can join a wake in flight, but starts only a finite wake.
 * A person can later open that same mounted tile and request a capacity wait.
 * The wake is recorded under the tile's `gesture` (Open terminal, Open files).
 */
export function useSandboxWakeForOpenedTile(
  hostId: string,
  gesture: SandboxVerbGesture | null,
  provenance: NestedFocusProvenance,
): void {
  const entry = useHostDirectoryEntry(hostId);
  const facts =
    entry !== null && isRemoteHostDirectoryEntry(entry) ? entry.sandbox : null;
  const needsWake =
    facts !== null && (facts.frozen || isSandboxAsleep(facts.state));

  const binding = useHostBinding();
  const queryClient = useQueryClient();
  // Spend each open on its first directory answer, even when already awake.
  // Only a person following an automatic open gets another attempt. A later
  // idle suspension or a host push must never restart an open tile.
  const handled = useRef<NestedFocusProvenance | null>(null);
  const known = entry !== null;
  useEffect(() => {
    if (!known || handled.current === "user" || handled.current === provenance)
      return;
    handled.current = provenance;
    // No row of its own: the directory entry says whether it asks.
    if (!needsWake) return;
    const wake =
      provenance === "user" ? startSandboxWake : startFiniteSandboxWake;
    void wake(queryClient, binding, hostId, gesture);
  }, [binding, gesture, hostId, known, needsWake, provenance, queryClient]);
}
