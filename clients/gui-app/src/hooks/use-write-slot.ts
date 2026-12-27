import { useCallback, useRef, useState } from "react";

interface WriteSlot<Kind extends string> {
  /** The write holding the slot, as last drawn; null while none does. */
  readonly holder: Kind | null;
  /** Whether a write holds the slot right now, before the next render. */
  readonly isHeld: () => boolean;
  /**
   * Claims the slot at the press, synchronously, so a second press before
   * the next render sends nothing. Returns its release, which the holder
   * calls once its write has settled, or null while another write holds it.
   */
  readonly take: (kind: Kind) => (() => void) | null;
}

/** One write at a time for a form or a row, from the press to its settling. */
export function useWriteSlot<Kind extends string>(): WriteSlot<Kind> {
  const held = useRef(false);
  const [holder, setHolder] = useState<Kind | null>(null);
  const isHeld = useCallback((): boolean => held.current, []);
  const take = useCallback((kind: Kind): (() => void) | null => {
    if (held.current) return null;
    held.current = true;
    setHolder(kind);
    return () => {
      held.current = false;
      setHolder(null);
    };
  }, []);
  return { holder, isHeld, take };
}
