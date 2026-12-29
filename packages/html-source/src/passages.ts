// Nothing here is imported, as a page's own frame runs two of these functions:
// they are put into it as text, so each keeps all it needs inside.

/** A quote, and the words on each side of it. */
export interface Passage {
  readonly quote: string;
  /** "" where the quote starts the page. */
  readonly before: string;
  /** "" where the quote ends the page. */
  readonly after: string;
}

/** A passage of a page, and how often the page has its quote. */
export interface CountedPassage extends Passage {
  readonly quoteCount: number;
}

/** Some of a page's running text. */
export interface TextPiece {
  readonly text: string;
  /** Whether a line ends between the piece before it and this one. */
  readonly onNewLine: boolean;
}

interface PassageEnd<Piece> {
  readonly piece: Piece;
  /** In the piece's text. */
  readonly at: number;
}

export interface FoundPassage<Piece> {
  readonly start: PassageEnd<Piece>;
  readonly end: PassageEnd<Piece>;
  /** The words beside it, as the page has them: a space for each gap. */
  readonly before: string;
  readonly after: string;
  readonly quoteCount: number;
}

/**
 * Where the words beside a quote are from. They are `told` by a browser, which
 * has no space where only a line ends, or were `kept` as they were found. With
 * `edited` they were kept too, and the page may have changed since: then a
 * quote is found that is there once, if it is long or if the words on one side
 * still stand.
 */
export type PassageWords = "told" | "kept" | "edited";

/** Finds the one place where a quote stands with the words on both sides. */
export type FindPassage<Piece> = (
  passage: Passage,
  wordsAre: PassageWords,
) => FoundPassage<Piece> | null;

/** A longer page is not searched: neither its file nor its text. */
export const SEARCHED_PAGE_MAX_CHARS = 1024 * 1024;

export interface PageTextRules {
  /** Elements whose text is not part of the page's running text. */
  readonly outside: readonly string[];
  /** Elements that begin and end a line, unless a style says otherwise. */
  readonly lines: readonly string[];
}

export const PAGE_TEXT_RULES: PageTextRules = {
  outside: [
    "script",
    "style",
    "template",
    "noscript",
    "title",
    "textarea",
    "iframe",
    "xmp",
    "noembed",
    "noframes",
    "plaintext",
  ],
  lines:
    "address,article,aside,blockquote,body,br,caption,center,dd,details,dialog,dir,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,head,header,hgroup,hr,html,legend,li,main,menu,nav,ol,optgroup,option,p,pre,search,section,summary,table,tbody,td,tfoot,th,thead,tr,ul".split(
      ",",
    ),
};

/** The running text under a node, by its text nodes. */
export function* textPiecesIn(
  root: Node,
  rules: PageTextRules,
): Generator<TextPiece & { readonly node: Text }> {
  const outside = new Set(rules.outside);
  const lines = new Set(rules.lines);
  let onNewLine = true;
  let node: Node | null = root.firstChild;
  while (node !== null) {
    if (node instanceof Text) {
      yield { text: node.data, onNewLine, node };
      onNewLine = false;
    }
    let isLeft = !(node instanceof Element) || outside.has(node.localName);
    if (!isLeft && node instanceof Element) {
      if (lines.has(node.localName)) onNewLine = true;
      if (node.firstChild === null) isLeft = true;
      else node = node.firstChild;
    }
    while (isLeft && node !== null) {
      if (node instanceof Element && lines.has(node.localName))
        onNewLine = true;
      isLeft = node.nextSibling === null;
      node = node.nextSibling ?? node.parentNode;
      if (node === root) return;
    }
  }
}

/**
 * Reads a page's text once, for any number of passages. White space, case and
 * characters nobody sees can differ between a browser and a file. Where one
 * word ends and the next begins can not: "now here" is never "nowhere".
 */
export function passageFinder<Piece extends TextPiece>(
  pieces: Iterable<Piece>,
  maxChars: number,
): FindPassage<Piece> {
  /** What is between two letters. A line that ends can have no white space. */
  const NOTHING = 1;
  const SPACE = 2;
  const LINE_END = 4;
  const ANYTHING = NOTHING | SPACE | LINE_END;
  /** As many letters as this are kept of the words on each side. */
  const SIDE_CHARS = 64;
  /** Fewer can stand beside another quote by chance: "one" ends "gone". */
  const SIDE_MIN_CHARS = 16;
  /** A quote of about six words tells its place without the words around it. */
  const QUOTE_MIN_CHARS = 32;
  /** What is searched for of a passage, and in how many places it is compared,
   * so a page made for it can't make one search long. */
  const PROBE_CHARS = 128;
  const PROBES_MAX = 256;
  /** More of a quote are not counted, and it has no place then. */
  const COUNTED_MAX = 4096;

  interface Word {
    /** Its place in all letters. */
    readonly letter: number;
    readonly piece: Piece;
    readonly from: number;
    readonly to: number;
    /** What is between it and the word before. */
    readonly gap: number;
  }
  interface Letters {
    readonly letters: string;
    /** Before each letter and after the last: what is there, or what may be. */
    readonly gaps: Uint8Array;
  }

  const seen = (text: string): string =>
    text.replace(
      /[\p{Cc}\p{Default_Ignorable_Code_Point}\u2800\uFFF9-\uFFFB]/gu,
      "",
    );
  // U+FEFF is no white space to a browser.
  const spaced = (text: string): string =>
    seen(text.replace(/[^\S\uFEFF]+/g, " "));
  const lettersOf = (word: string): string =>
    /^[!-~]*$/.test(word)
      ? word.toLowerCase()
      : seen(word)
          // Upper case first: a style makes "SS" of "ß".
          .toUpperCase()
          .toLowerCase()
          // Lower case depends on what follows for this letter alone.
          .replace(/ς/g, "σ");
  const wordsOf = (text: string) => text.matchAll(/[\S\uFEFF]+/g);
  /** By characters as they are written, before their case is changed. */
  const sizeOf = (text: string): number =>
    Array.from(seen(text.replace(/\s/g, ""))).length;

  const readPage = ():
    | (Letters & { readonly words: readonly Word[] })
    | null => {
    const words: Word[] = [];
    const chunks: string[] = [];
    let letter = 0;
    let chars = 0;
    let gap = LINE_END;
    for (const piece of pieces) {
      chars += piece.text.length;
      if (chars > maxChars) return null;
      if (piece.onNewLine && gap === NOTHING) gap = LINE_END;
      let read = 0;
      for (const { 0: word, index } of wordsOf(piece.text)) {
        if (index > read) gap = SPACE;
        read = index + word.length;
        const letters = lettersOf(word);
        if (letters === "") continue;
        words.push({ letter, piece, from: index, to: read, gap });
        chunks.push(letters);
        letter += letters.length;
        gap = NOTHING;
      }
      if (read < piece.text.length) gap = SPACE;
    }
    const gaps = new Uint8Array(letter + 1).fill(NOTHING);
    for (const word of words) gaps[word.letter] = word.gap;
    gaps[0] = LINE_END;
    gaps[letter] = LINE_END;
    return { letters: chunks.join(""), gaps, words };
  };

  /**
   * What a text may be found as. Where its words are joined, `joined` may be
   * between them, and at its ends anything.
   */
  const soughtOf = (text: string, joined: number): Letters => {
    const words = Array.from(wordsOf(text), ({ 0: word }) => lettersOf(word));
    const letters = words.join("");
    const gaps = new Uint8Array(letters.length + 1).fill(joined);
    let letter = 0;
    for (const word of words) {
      gaps[letter] = SPACE | LINE_END;
      letter += word.length;
    }
    gaps[0] = gaps[letters.length] = ANYTHING;
    return { letters, gaps };
  };
  /** A quote with what is known to be between it and the words beside it. */
  const quoteOf = (
    { quote, before, after }: Passage,
    joined: number,
  ): Letters => {
    const { letters, gaps } = soughtOf(quote, NOTHING);
    gaps[0] = /\S$/.test(spaced(before)) ? joined : SPACE | LINE_END;
    gaps[letters.length] = /^\S/.test(spaced(after))
      ? joined
      : SPACE | LINE_END;
    return { letters, gaps };
  };
  const joinedUp = (parts: readonly Letters[]): Letters => {
    const letters = parts.map((part) => part.letters).join("");
    const gaps = new Uint8Array(letters.length + 1).fill(ANYTHING);
    let first = 0;
    for (const part of parts) {
      for (const [letter, gap] of part.gaps.entries())
        gaps[first + letter] &= gap;
      first += part.letters.length;
    }
    return { letters, gaps };
  };

  const page = readPage();
  if (page === null) return () => null;
  const { letters, gaps, words } = page;

  const standsAt = (sought: Letters, place: number): boolean =>
    place >= 0 &&
    letters.startsWith(sought.letters, place) &&
    sought.gaps.every((gap, index) => (gap & gaps[place + index]) !== 0);
  /** Where the first letters of it are, up to as many as are searched for. */
  function* placesToTry(sought: Letters): Generator<number> {
    const probe = sought.letters.slice(0, PROBE_CHARS);
    let place = letters.indexOf(probe);
    while (place !== -1) {
      yield place;
      place = letters.indexOf(probe, place + 1);
    }
  }
  /** Null for nowhere, for more than one place and for too many to tell. */
  const onlyPlaceOf = (sought: Letters): number | null => {
    let only: number | null = null;
    let probes = 0;
    for (const place of placesToTry(sought)) {
      probes += 1;
      if (probes > PROBES_MAX) return null;
      if (!standsAt(sought, place)) continue;
      if (only !== null) return null;
      only = place;
    }
    return only;
  };
  /** By its first letters, so a long quote is counted as fast as a short one. */
  const countOf = (quote: Letters): number | null => {
    const start: Letters = {
      letters: quote.letters.slice(0, PROBE_CHARS),
      gaps: quote.gaps.slice(0, PROBE_CHARS + 1),
    };
    let count = 0;
    let probes = 0;
    for (const place of placesToTry(start)) {
      probes += 1;
      if (probes > COUNTED_MAX) return null;
      if (standsAt(start, place)) count += 1;
    }
    return count;
  };

  const placeOf = (
    passage: Passage,
    quote: Letters,
    wordsAre: PassageWords,
    joined: number,
  ): number | null => {
    const before = soughtOf(passage.before, joined);
    const after = soughtOf(passage.after, joined);
    const whole = onlyPlaceOf(joinedUp([before, quote, after]));
    if (whole !== null) {
      const place = whole + before.letters.length;
      const end = place + quote.letters.length + after.letters.length;
      if (
        (before.letters !== "" || place === 0) &&
        (after.letters !== "" || end === letters.length)
      )
        return place;
    }
    if (wordsAre !== "edited") return null;
    // The words around it were edited, so the page's only such quote could be
    // another one, unless it is long or the words on one side still stand.
    const place = onlyPlaceOf(quote);
    return place !== null &&
      (sizeOf(passage.quote) >= QUOTE_MIN_CHARS ||
        (sizeOf(passage.before) >= SIDE_MIN_CHARS &&
          standsAt(before, place - before.letters.length)) ||
        (sizeOf(passage.after) >= SIDE_MIN_CHARS &&
          standsAt(after, place + quote.letters.length)))
      ? place
      : null;
  };

  /** Where the character with this letter is. */
  const characterAt = (letter: number) => {
    let index = 0;
    let last = words.length - 1;
    while (index < last) {
      const middle = Math.ceil((index + last) / 2);
      if (words[middle].letter <= letter) index = middle;
      else last = middle - 1;
    }
    const { piece, from, to, letter: first } = words[index];
    let start = from;
    let read = first;
    for (const character of piece.text.slice(from, to)) {
      read += lettersOf(character).length;
      if (read > letter)
        return { index, piece, start, end: start + character.length };
      start += character.length;
    }
    return { index, piece, start: to, end: to };
  };
  const textOf = ({ piece, from, to }: Word): string =>
    seen(piece.text.slice(from, to));
  /** The first of `characters`, up to as many letters as a side has. */
  const nearest = (characters: readonly string[]): readonly string[] => {
    let count = 0;
    const end = characters.findIndex((character) => {
      if (count === SIDE_CHARS) return true;
      if (character !== " ") count += 1;
      return false;
    });
    return end === -1 ? characters : characters.slice(0, end);
  };

  return (passage, wordsAre) => {
    const joined = wordsAre === "told" ? NOTHING | LINE_END : NOTHING;
    const quote = quoteOf(passage, joined);
    if (quote.letters === "") return null;
    const place = placeOf(passage, quote, wordsAre, joined);
    if (place === null) return null;
    const quoteCount = countOf(quote);
    if (quoteCount === null) return null;
    const start = characterAt(place);
    const end = characterAt(place + quote.letters.length - 1);
    let before = seen(
      start.piece.text.slice(words[start.index].from, start.start),
    );
    for (
      let index = start.index;
      index > 0 && sizeOf(before) < SIDE_CHARS;
      index--
    ) {
      if (words[index].gap !== NOTHING) before = ` ${before}`;
      before = textOf(words[index - 1]) + before;
    }
    let after = seen(end.piece.text.slice(end.end, words[end.index].to));
    for (
      let index = end.index + 1;
      index < words.length && sizeOf(after) < SIDE_CHARS;
      index++
    ) {
      if (words[index].gap !== NOTHING) after += " ";
      after += textOf(words[index]);
    }
    return {
      start: { piece: start.piece, at: start.start },
      end: { piece: end.piece, at: end.end },
      before: [...nearest(Array.from(before).reverse())].reverse().join(""),
      after: nearest(Array.from(after)).join(""),
      quoteCount,
    };
  };
}
