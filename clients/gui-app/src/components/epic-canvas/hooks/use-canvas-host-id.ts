import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";

/**
 * The host currently serving the canvas: the Epic SESSION's host, falling back
 * to the window's effective host where there is no session.
 *
 * The session can keep showing the previous host during a switch or
 * after a failure. Even when the tiles are read-only, other surfaces
 * can send subscriptions to the wrong machine or bind a tile to the
 * wrong host for life if they use the window host.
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
