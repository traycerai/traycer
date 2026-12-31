import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";

/**
 * The host currently serving the canvas: the Epic SESSION's host, falling back
 * to the window's effective host where there is no session.
 *
 * EpicSessionProvider keeps the previous handle rendered while a window
 * switches hosts and after a failed switch. Only the tile subtree goes
 * inert. Using the window host could send subscriptions to the wrong
 * machine or bind a tile to it for life.
 *
 * The fallback is NOT a fail-open. `useEpicSessionHostId()` reads a context, so
 * `null` means "no surrounding Epic session" - a Markdown reference rendered
 * outside a canvas, say - and there the effective host is the only answer there
 * has ever been and remains correct. Inside a session the fallback is
 * unreachable: the handle carries a construction host stamp or the provider
 * throws.
 *
 * Not `useTabHostId()`: that is a per-TILE binding, and this hook answers for
 * surfaces that sit above the tiles (the sidebar rail, the PR panel, the status
 * row). A tile that needs its own host still uses `useTabHostId()`.
 */
export function useCanvasHostId(): string | null {
  const sessionHostId = useEpicSessionHostId();
  const effectiveHostId = useEffectiveHostId();
  return sessionHostId ?? effectiveHostId;
}
