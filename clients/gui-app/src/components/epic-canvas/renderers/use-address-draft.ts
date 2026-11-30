import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/**
 * The address-bar draft policy both browser chromes share. It follows
 * Chrome's omnibox, and it is one policy because the same toolbar renders
 * over both transports: text typed into one tile must not be kept or lost on
 * other rules than in the next.
 *
 * - Text the user TYPED stays until they let it go. Leaving the field keeps
 *   it, whether for elsewhere in the app, the page, or another app, and
 *   coming back shows it again.
 * - Escape discards the draft: the page's address comes back, selected.
 * - A navigation landing under the caret (an agent driving the page, a
 *   redirect) never rewrites typed text. One landing while the field is left
 *   discards the leftover text, and the field shows where the page now is.
 * - A SUBMITTED address is shown until the navigation it started ends: the
 *   page lands on an address, which the field then shows, or stops loading
 *   where it was (a reload, a download, an address with no page to show).
 * - A field the user has not edited follows the page, focused or not. While
 *   focused it is selected whenever it shows a new address, so typing still
 *   replaces what is shown.
 */
interface AddressDraft {
  readonly value: string;
  /**
   * `typed` waits on the user (Escape, or a navigation once the field is
   * left); `submitted` waits on the navigation it started to end.
   */
  readonly origin: "typed" | "submitted";
}

export interface AddressDraftController {
  /** What the address field renders: the draft while there is one. */
  readonly addressValue: string;
  /**
   * Callback ref for the rendered field. A plain function, not a `RefObject`:
   * `react-hooks/refs` rejects a ref object travelling through render, and
   * this controller is passed to the toolbar as a prop.
   */
  readonly setAddressInput: (node: HTMLInputElement | null) => void;
  /**
   * Put the caret in the address field - Cmd+L while a native guest holds
   * focus (see `@/lib/browser-view/reserved-chords-registration`; main takes
   * OS keyboard focus off the guest first, or the caret would render here
   * while typing still reached the page). Focus still ARRIVES as the input's
   * own event, so the draft policy above is unchanged by it.
   */
  readonly focusAddress: () => void;
  readonly onAddressChange: (value: string) => void;
  readonly onAddressFocusChange: (focused: boolean) => void;
  /** Holds `url` in the field until the navigation it started ends. */
  readonly onAddressSubmitted: (url: string) => void;
  /** Discards the draft (Escape); `null` while there is none to discard. */
  readonly onAddressRevert: (() => void) | null;
}

export function useAddressDraft(
  liveUrl: string,
  pageLoading: boolean,
): AddressDraftController {
  const [draft, setDraft] = useState<AddressDraft | null>(null);
  const [focused, setFocused] = useState(false);
  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const setAddressInput = useCallback((node: HTMLInputElement | null) => {
    addressInputRef.current = node;
  }, []);
  const focusAddress = useCallback(() => {
    const input = addressInputRef.current;
    if (input === null) return;
    input.focus();
    input.select();
  }, []);

  const [seenPage, setSeenPage] = useState({
    url: liveUrl,
    loading: pageLoading,
  });
  if (seenPage.url !== liveUrl || seenPage.loading !== pageLoading) {
    setSeenPage({ url: liveUrl, loading: pageLoading });
    const pageMoved = seenPage.url !== liveUrl;
    const loadEnded = seenPage.loading && !pageLoading;
    const draftEnds =
      draft?.origin === "typed"
        ? pageMoved && !focused
        : draft?.origin === "submitted" && (pageMoved || loadEnded);
    if (draftEnds) setDraft(null);
  }

  // Runs after commit, when the field already holds the page's address: the
  // page moved under an untouched field, or Escape just discarded the draft.
  const selectPageAddress = useEffectEvent(() => {
    if (focused && draft === null) addressInputRef.current?.select();
  });
  useLayoutEffect(() => {
    selectPageAddress();
  }, [liveUrl, draft]);

  return {
    addressValue: draft?.value ?? liveUrl,
    setAddressInput,
    focusAddress,
    onAddressChange: (value: string) => {
      setDraft({ origin: "typed", value });
    },
    onAddressFocusChange: setFocused,
    onAddressSubmitted: (url: string) => {
      setDraft({ origin: "submitted", value: url });
    },
    onAddressRevert:
      draft === null
        ? null
        : () => {
            setDraft(null);
          },
  };
}
