import { useState, type KeyboardEvent, type MouseEvent } from "react";

/** Long enough to see an offer that a press brought up. */
const OFFER_SEEN_MS = 500;

/**
 * `offer` names everything a control offers right now, its price included, and
 * is null while no price is on screen.
 */
export interface PricedPress {
  readonly begin: (offer: string | null) => void;
  /** Enter or Space. One that is held down begins no press and makes no click. */
  readonly key: (event: KeyboardEvent, offer: string | null) => void;
  /**
   * `key` for a box that holds a text editor beside its buttons. Typing is left
   * alone, and what a held key repeats answers no offer it did not begin on.
   */
  readonly boxKey: (event: KeyboardEvent, offer: string | null) => void;
  /** The press ends now; `answersOffer` is asked about it after a wait. */
  readonly take: (offer: string | null) => void;
  readonly isBegun: () => boolean;
  /** Whether the press that ends now began on this offer. */
  readonly answersOffer: (offer: string | null) => boolean;
  /** A press put the offer on screen. */
  readonly offerBroughtUp: () => void;
  /** Forgets a press that was let go elsewhere. */
  readonly reset: () => void;
}

/**
 * Tells a press that answers an offer from one that was already under way, or
 * already coming, when the offer appeared. Only the first may start anything,
 * and only the offer it began on: a refresh can put another one under a held
 * press, and a press can be let go over another control.
 */
export function usePricedPress(): PricedPress {
  const [press] = useState((): PricedPress => {
    let began: { readonly offer: string | null } | null = null;
    let taken: { readonly offer: string | null } | null = null;
    // An editor's Enter ends with its own event, so another key forgets it.
    let beganInEditor = false;
    let broughtUpAt = Number.NEGATIVE_INFINITY;
    const seen = (offer: string | null): string | null =>
      Date.now() - broughtUpAt >= OFFER_SEEN_MS ? offer : null;
    const begin = (offer: string | null): void => {
      began = { offer: seen(offer) };
      beganInEditor = false;
    };
    return {
      begin,
      key: (event, offer) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) event.preventDefault();
        else begin(offer);
      },
      boxKey: (event, offer) => {
        const onButton =
          event.target instanceof Element &&
          event.target.closest("button") !== null;
        if (event.key !== "Enter" && !(onButton && event.key === " ")) {
          if (beganInEditor) began = null;
          return;
        }
        if (event.repeat) {
          began ??= { offer: null };
          return;
        }
        begin(offer);
        beganInEditor = !onButton;
      },
      take: (offer) => {
        taken = began ?? { offer: seen(offer) };
        began = null;
      },
      isBegun: () => began !== null,
      answersOffer: (offer) => {
        // A press that has begun since the one taken stays for its own end.
        let pressed = taken;
        if (pressed === null) {
          // A screen reader's click has no pointer or key before it.
          pressed = began ?? { offer: seen(offer) };
          began = null;
        }
        taken = null;
        return pressed.offer !== null && pressed.offer === offer;
      },
      offerBroughtUp: () => {
        broughtUpAt = Date.now();
      },
      reset: () => {
        began = null;
        taken = null;
      },
    };
  });
  return press;
}

/** The second or later click of one double click. */
export function isRepeatClick(event: MouseEvent): boolean {
  return event.detail > 1;
}
