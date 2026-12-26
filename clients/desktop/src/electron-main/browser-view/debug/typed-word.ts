import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import { endsAtCaret, type FieldSelection } from "./field-reports";

/** Longer text would hold up everything typed behind it. */
const KEYS_AT_MOST = 100;
/** A line break sends a form, and a control character is no letter. */
const NO_LETTER = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** One Backspace takes several of these back together. */
const ERASED_TOGETHER =
  /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\p{Variation_Selector}\u200d\u20e3]/u;

export const TEXT_NOT_TYPED_MESSAGE =
  "Input not sent: the text can't be typed into the page while it loads";

/** The parameters of one `Input.dispatchKeyEvent`. */
export type TypedKey = Record<string, unknown>;

/** A key that deletes what is selected, and where nothing is, one letter. */
export type DeletingKey = "Backspace" | "Delete";

/**
 * What a text takes the place of: the word left open on the page, nothing, what
 * the page has `selected`, or the text `typedOver` before the caret.
 */
export type TextPlace =
  | "open word"
  | "caret"
  | { readonly selected: DeletingKey }
  | { readonly typedOver: string };

interface OpenWord {
  readonly text: string;
  /** Chromium holds it as a composition. One typed as letters is plain text. */
  readonly marked: boolean;
  /** Nothing since can have ended it or moved the caret away. */
  readonly sure: boolean;
  /** The page has shown it open since it was sent. */
  readonly seen: boolean;
}

/**
 * The word a viewer's typing left open on the page, and how the next text
 * takes its place. While a load runs, text goes in as key presses: inserted
 * text and an open word are meant for one page, and may meet the next.
 */
export class TypedWord {
  private word: OpenWord | null = null;
  /**
   * Keys took a composition back. The page goes on showing one until the next
   * begins.
   */
  private takenBack = false;

  /**
   * The keys that put `text` in its place, `"command"` when Chromium's own
   * command does, or `null` when it can't be put there: then nothing may go to
   * the page. `open` leaves it as the word that the next text replaces. Keys
   * and a command never go together, as a load could start in between.
   */
  replace(
    text: string,
    place: TextPlace,
    open: boolean,
    loading: boolean,
  ): readonly TypedKey[] | "command" | null {
    const left = open && text !== "";
    const marked = this.word?.marked === true;
    if (typeof place === "object" && "typedOver" in place) {
      // Keys would go into a word that Chromium still holds open.
      if (marked) return null;
      return this.typeKeys({ text: place.typedOver, marked }, text, text, left);
    }
    if (!loading && (place !== "open word" || this.word === null || marked)) {
      this.word = left ? { text, marked: true, sure: true, seen: false } : null;
      if (left) this.takenBack = false;
      return "command";
    }
    if (place === "open word") {
      const { word } = this;
      if (word?.sure === true) return this.typeKeys(word, text, text, left);
      this.word = null;
      return null;
    }
    // Behind a composition that still stands, its text has to be typed again:
    // left marked, the next word would take its place.
    if (place === "caret" && marked && this.word?.sure === true)
      return this.typeKeys(this.word, this.word.text + text, text, left);
    this.word = null;
    if (text === "") return place === "caret" ? null : press(place.selected);
    return this.typeKeys(null, text, text, left);
  }

  /** The keys that turn `shown` into `wanted`. Its end, `text`, is `left` open. */
  private typeKeys(
    shown: Pick<OpenWord, "text" | "marked"> | null,
    wanted: string,
    text: string,
    left: boolean,
  ): readonly TypedKey[] | null {
    const keys = keysBetween(shown, wanted);
    if (keys === null) {
      // Refused, the viewer drops its word, but a composition is still there.
      if (shown?.marked !== true) this.word = null;
      return null;
    }
    if (shown?.marked === true) this.takenBack = true;
    this.word = left ? { text, marked: false, sure: true, seen: false } : null;
    return keys;
  }

  /**
   * The open word where it was typed as letters, for the page to select: it is
   * no composition there. It is forgotten once it may have ended.
   */
  letters(): { readonly length: number; readonly sure: boolean } | null {
    const { word } = this;
    if (word === null || word.marked) return null;
    if (!word.sure) this.word = null;
    return { length: word.text.length, sure: word.sure };
  }

  /**
   * The page's `sample` as whoever types has it. A word typed as letters is
   * still open for them, and one that keys took back is not, whatever the page
   * shows.
   */
  shownOpen(sample: BrowserFieldReaderSample): BrowserFieldReaderSample {
    const { word } = this;
    if (word?.marked === true) return sample;
    const { selectionStart: end } = sample;
    if (
      word?.sure === true &&
      sample.selectionEnd === end &&
      endsAtCaret(sample, word.text)
    )
      return {
        ...sample,
        composingStart: end - word.text.length,
        composingEnd: end,
      };
    return this.takenBack
      ? { ...sample, composingStart: null, composingEnd: null }
      : sample;
  }

  /** Other input went to the page: it may have ended the word. */
  touched(): void {
    if (this.word !== null) this.word = { ...this.word, sure: false };
  }

  /**
   * Where a plain key's text goes: it takes the place of an open word. One
   * typed as letters is plain text once it may have ended.
   */
  placeForPlainText(): TextPlace {
    const { word } = this;
    return word !== null && (word.marked || word.sure) ? "open word" : "caret";
  }

  /**
   * The page reported whether it holds a composition. A report of none from
   * before it has shown the word can be from before the word was sent. A word
   * typed as letters never was a composition.
   */
  reported(composing: boolean): void {
    if (this.word?.marked !== true) return;
    if (composing) this.word = { ...this.word, seen: true };
    else if (this.word.seen) this.word = null;
  }

  /** As `reported`, asked of the page after the word was sent. */
  answered(composing: boolean): void {
    if (this.word?.marked !== true) return;
    this.word = composing ? { ...this.word, seen: true } : null;
  }

  /** The word is no longer open. */
  over(): void {
    this.word = null;
  }

  /** Another page is there. */
  pageGone(): void {
    this.word = null;
    this.takenBack = false;
  }
}

/**
 * The key presses that turn the open word into `text`, or `null` where keys
 * can't. A marked word goes whole: what stayed of it would stay marked, and
 * the next word would take its place.
 */
function keysBetween(
  word: Pick<OpenWord, "text" | "marked"> | null,
  text: string,
): readonly TypedKey[] | null {
  const shown = [...(word?.text ?? "")];
  const wanted = [...text];
  let kept = 0;
  if (word?.marked === false)
    while (kept < shown.length && shown[kept] === wanted[kept]) kept += 1;
  const erased = shown.slice(kept);
  const typed = wanted.slice(kept);
  if (
    erased.length + typed.length > KEYS_AT_MOST ||
    erased.some((letter) => ERASED_TOGETHER.test(letter)) ||
    typed.some((letter) => NO_LETTER.test(letter))
  )
    return null;
  return [
    ...erased.flatMap(() => press("Backspace")),
    ...typed.map((letter) => ({
      type: "char",
      key: letter,
      text: letter,
      unmodifiedText: letter,
    })),
  ];
}

/** Where `keys` leave the caret of `field`. */
export function caretAfterKeys(
  keys: readonly TypedKey[],
  field: FieldSelection,
): number {
  let caret = field.selectionStart;
  let selects = field.selectionEnd !== caret;
  for (const { type, text } of keys) {
    if (type === "keyUp") continue;
    if (typeof text === "string") caret += text.length;
    // The first Backspace takes only what is selected.
    else if (!selects) caret -= 1;
    selects = false;
  }
  return caret;
}

function press(key: DeletingKey): readonly TypedKey[] {
  const base = {
    key,
    code: key,
    windowsVirtualKeyCode: key === "Backspace" ? 0x08 : 0x2e,
  };
  const command = key === "Backspace" ? "deleteBackward" : "deleteForward";
  return [
    {
      type: "rawKeyDown",
      ...base,
      // macOS: the editing command Chromium sends with the typed key.
      ...(process.platform === "darwin" ? { commands: [command] } : {}),
    },
    { type: "keyUp", ...base },
  ];
}
