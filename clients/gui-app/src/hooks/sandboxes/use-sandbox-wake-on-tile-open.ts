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
 * Fires at most once per mount, decided on the host's FIRST directory entry:
 * only when that entry says the sandbox is asleep or frozen. An automatic
 * open can join a wake already in flight, but starts only a finite wake.
 * A frozen sandbox is refused at once with the
 * typed `SANDBOX_FROZEN` refusal, instead of a dial that would wait out relay
 * timeouts. The wake is recorded under the tile's `gesture` (Open terminal,
 * Open files).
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
  // One shot, spent on the FIRST directory answer for the host, whatever it
  // says. The open is the inbound action; a sandbox that was awake then and
  // idles to `suspended` later was suspended by its idle timer, and waking it
  // again for a tab left open would defeat the suspension and keep the meter
  // running for a tab nobody is using.
  const firedRef = useRef(false);
  const known = entry !== null;
  useEffect(() => {
    if (!known || firedRef.current) return;
    firedRef.current = true;
    // No row of its own: the directory entry says whether it asks.
    if (!needsWake) return;
    const wake =
      provenance === "user" ? startSandboxWake : startFiniteSandboxWake;
    void wake(queryClient, binding, hostId, gesture);
  }, [binding, gesture, hostId, known, needsWake, provenance, queryClient]);
}
