import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useOpenEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";

/**
 * The address-bar draft policy both browser chromes share. It follows
 * Chrome's omnibox, and it is one policy because the same toolbar renders
 * over both transports: text typed into one tile must not be kept or lost on
 * other rules than in the next.
 *
 * - Text the user TYPED stays until they let it go. Leaving the field keeps
 *   it, whether for elsewhere in the app, the page, or another app, and
 *   coming back shows it again.
 * - Escape discards the draft: the page's address comes back, selected. The
 *   Reload button discards it too, so the field shows the page it reloads.
 * - A navigation landing under the caret (an agent driving the page, a
 *   redirect) never rewrites typed text. One landing while the field is left
 *   discards the leftover text, and the field shows where the page now is.
 * - A SUBMITTED address is shown until the navigation it started ends,
 *   focused or not, since Enter hands the keyboard to the page. The field
 *   then shows where the page is: where it landed, or where it stayed when
 *   the navigation never moved it (a download, an address with no page to
 *   show, a failure or a Stop).
 * - A field the user has not edited follows the page, focused or not. While
 *   focused it is selected whenever it shows a new address, so typing still
 *   replaces what is shown.
 *
 * `navigationsEnded` is the tile's count of navigations that have ended,
 * counted as each end is reported rather than read from a rendered loading
 * flag: an address that answers with no page starts and stops loading
 * between two renders, and a flag never shows it.
 */
type AddressDraft =
  | { readonly origin: "typed"; readonly value: string }
  | {
      readonly origin: "submitted";
      readonly value: string;
      /** `navigationsEnded` at the submit; any later count means it ended. */
      readonly submittedAtEndCount: number;
    };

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
  /**
   * The tab refused `url` before loading anything (a malformed address, a
   * scheme it may not open): that submission becomes typed text again, to
   * be corrected. Anything typed or submitted since stays.
   */
  readonly onAddressRefused: (url: string) => void;
  /** Discards the draft (Escape, Reload); `null` while there is none. */
  readonly onAddressRevert: (() => void) | null;
}

export function useAddressDraft(
  liveUrl: string,
  navigationsEnded: number,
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

  const [seenLiveUrl, setSeenLiveUrl] = useState(liveUrl);
  if (seenLiveUrl !== liveUrl) {
    setSeenLiveUrl(liveUrl);
    if (draft?.origin === "typed" && !focused) setDraft(null);
  }
  useOpenEpicDraftGuard(
    draft?.origin === "typed" && draft.value !== "" && draft.value !== liveUrl,
  );
  if (
    draft?.origin === "submitted" &&
    draft.submittedAtEndCount !== navigationsEnded
  ) {
    setDraft(null);
  }

  // Runs after commit, when the field already holds the page's address: the
  // page moved under an untouched field, a submitted navigation ended, or
  // Escape just discarded the draft.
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
      setDraft({
        origin: "submitted",
        value: url,
        submittedAtEndCount: navigationsEnded,
      });
    },
    onAddressRefused: (url: string) => {
      setDraft((current) =>
        current?.origin === "submitted" && current.value === url
          ? { origin: "typed", value: current.value }
          : current,
      );
    },
    onAddressRevert:
      draft === null
        ? null
        : () => {
            setDraft(null);
          },
  };
}
