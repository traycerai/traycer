import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

/**
 * The glyph has no tab stop of its own. A description alone cannot open
 * its tooltip, so hold it open on keyboard focus of the row target.
 * Pointer clicks also focus the row and must not start a hold.
 * Keep dismissal on the slot so a replacement glyph stays dismissed until
 * focus leaves and returns. Outside a row the hold defaults to null.
 */
export interface StatusGlyphFocusHold {
  /** The keyboard-focus session this hold belongs to; a new id per focus. */
  readonly session: number;
  /** Whether this session's hold was dismissed (Escape, or a close reported while held). */
  readonly dismissed: boolean;
  /** Records the dismissal for this session, in state that outlives the glyph. */
  readonly dismiss: () => void;
}

export const StatusGlyphFocusContext =
  createContext<StatusGlyphFocusHold | null>(null);

/**
 * The slot owns dismissal for one keyboard focus session.
 */
export function useStatusGlyphFocusHold(
  session: number | null,
): StatusGlyphFocusHold | null {
  const [dismissedSession, setDismissedSession] = useState<number | null>(null);
  return useMemo(() => {
    if (session === null) return null;
    return {
      session,
      dismissed: dismissedSession === session,
      dismiss: () => setDismissedSession(session),
    };
  }, [session, dismissedSession]);
}

/**
 * Controlled opening skips Radix's private TOOLTIP_OPEN event. Dispatch it
 * before starting a hold to close any hovered tooltip first. History tests
 * pin the event name because Radix does not export it.
 */
export const RADIX_TOOLTIP_OPEN_EVENT = "tooltip.open";

/** Closes every Radix tooltip currently open in `ownerDocument`. */
export function closeOpenTooltips(ownerDocument: Document): void {
  ownerDocument.dispatchEvent(new CustomEvent(RADIX_TOOLTIP_OPEN_EVENT));
}

export interface StatusGlyphTooltipOpen {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Keep the tooltip controlled across focus changes. Hover or a keyboard
 * hold opens it. Any Radix close, including Escape or another tooltip
 * opening, dismisses the hold for this focus session.
 */
export function useStatusGlyphTooltipOpen(): StatusGlyphTooltipOpen {
  const hold = useContext(StatusGlyphFocusContext);
  const [hoverOpen, setHoverOpen] = useState(false);
  const onOpenChange = useCallback(
    (open: boolean) => {
      setHoverOpen(open);
      if (!open && hold !== null) hold.dismiss();
    },
    [hold],
  );
  const heldOpen = hold !== null && !hold.dismissed;
  return { open: heldOpen || hoverOpen, onOpenChange };
}
