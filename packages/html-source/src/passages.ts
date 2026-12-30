// Nothing is imported here, so a page's own frame can take from this file
// without the parser.

/** A quote, and the words on each side of it. */
export interface Passage {
  /** Without white space at its ends: that is beside it. */
  readonly quote: string;
  /** "" where the quote starts the page. */
  readonly before: string;
  /** "" where the quote ends the page. */
  readonly after: string;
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
  /** Where those words start and end. */
  readonly from: PassageEnd<Piece>;
  readonly to: PassageEnd<Piece>;
}

/**
 * Where the words beside a quote are from. They are `told` by a browser, which
 * has no space where only a line ends. Or they were kept as they were found, and
 * the page may have been `edited` since. If the words beside the quote change,
 * the quote must be unique on both the original and the edited page.
 */
export type PassageWords = "told" | "edited";

/** Finds the one place where a quote stands with the words on both sides. */
export type FindPassage<Piece> = (
  passage: Passage,
  wordsAre: PassageWords,
) => FoundPassage<Piece> | null;

/** A longer page is not searched: neither its file nor its text. */
export const SEARCHED_PAGE_MAX_CHARS = 1024 * 1024;

/** U+FEFF is white space to JavaScript, and to no browser. */
const WHITE_SPACE = /[^\S\uFEFF]+/g;
const WORDS = /[\S\uFEFF]+/g;
/** What nobody sees and is no white space. */
const UNSEEN =
  /(?![^\S\uFEFF])[\p{Cc}\p{Default_Ignorable_Code_Point}\u2800\uFFF9-\uFFFB]/gu;
/** More of them in a row are not read, so a page can't make that long. */
const UNSEEN_IN_A_ROW_MAX = 1000;

function seen(text: string): string {
  return text.replace(UNSEEN, "");
}

/**
 * Where the first character that is seen, or white space, ends on one side of
 * `place` in a page's joined text. A word at `place` goes on through what nobody
 * sees, so only that character tells whether it ends there. Null for too many
 * unseen ones to tell.
 */
export function pastUnseen(
  text: string,
  place: number,
  side: "before" | "after",
): number | null {
  let at = place;
  for (let read = 0; read <= UNSEEN_IN_A_ROW_MAX; read += 1) {
    const isAfter = side === "after";
    const isPair = (text.codePointAt(isAfter ? at : at - 2) ?? 0) > 0xffff;
    const next = at + (isPair ? 2 : 1) * (isAfter ? 1 : -1);
    const character = isAfter ? text.slice(at, next) : text.slice(next, at);
    at = next;
    if (seen(character) !== "") return at;
  }
  return null;
}

/** A text as a reader sees it: a space for each gap, and nothing unseen. */
export function shownText(text: string): string {
  return seen(text.replace(WHITE_SPACE, " ")).replace(/ +/g, " ");
}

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

/**
 * The running text under a node, by its text nodes. A page's own frame gets this
 * function as text, so it keeps all it needs inside.
 */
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

/** Text pieces as one string, and where in it the text of each is. */
export interface JoinedText<Piece> {
  readonly text: string;
  readonly starts: ReadonlyMap<Piece, number>;
}

/**
 * A line that ends between two pieces is a line feed here, and so are the
 * page's two ends: one that a text has instead separates words all the same. So
 * equal strings are read alike, words and lines too. More than `maxChars` are
 * not read to the end, and have no line feed there: the last word can go on. A
 * page's own frame gets this function as text.
 */
export function joinText<Piece extends TextPiece>(
  pieces: Iterable<Piece>,
  maxChars: number,
): JoinedText<Piece> {
  const chunks: string[] = [];
  const starts = new Map<Piece, number>();
  let length = 0;
  let onNewLine = false;
  for (const piece of pieces) {
    if (length > maxChars) return { text: chunks.join(""), starts };
    // An empty text shows nothing, but a line can have ended before it.
    onNewLine ||= piece.onNewLine;
    if (piece.text === "") continue;
    if (onNewLine) {
      chunks.push("\n");
      length += 1;
    }
    onNewLine = false;
    chunks.push(piece.text);
    starts.set(piece, length);
    length += piece.text.length;
  }
  chunks.push("\n");
  return { text: chunks.join(""), starts };
}

/**
 * Tells one text from another without sending it: 53 bits, so two texts of a
 * page don't share one by chance. A page's own frame gets this function as text.
 */
export function textDigest(text: string): number {
  let low = 0xdeadbeef;
  let high = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    low = Math.imul(low ^ code, 2654435761);
    high = Math.imul(high ^ code, 1597334677);
  }
  low = Math.imul(low ^ (low >>> 16), 2246822507);
  low ^= Math.imul(high ^ (high >>> 13), 3266489909);
  high = Math.imul(high ^ (high >>> 16), 2246822507);
  high ^= Math.imul(low ^ (low >>> 13), 3266489909);
  return 4294967296 * (2097151 & high) + (low >>> 0);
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
  /** A unique quote this long can survive edits on both sides. */
  const QUOTE_MIN_CHARS = 32;
  /** What is searched for of a passage, and in how many places it is compared,
   * so a page made for it can't make one search long. */
  const PROBE_CHARS = 128;
  const PROBES_MAX = 256;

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

  const lettersOf = (word: string): string =>
    /^[!-~]*$/.test(word)
      ? word.toLowerCase()
      : seen(word)
          // Upper case first: a style makes "SS" of "ß".
          .toUpperCase()
          .toLowerCase()
          // Lower case depends on what follows for this letter alone.
          .replace(/ς/g, "σ");
  const wordsOf = (text: string) => text.matchAll(WORDS);
  /** By characters as they are written, before their case is changed. */
  const sizeOf = (text: string): number =>
    Array.from(seen(text.replace(WHITE_SPACE, ""))).length;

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
    gaps[0] = /\S$/.test(shownText(before)) ? joined : SPACE | LINE_END;
    gaps[letters.length] = /^\S/.test(shownText(after))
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
  const { words } = page;

  const standsAt = (
    { letters, gaps }: Letters,
    sought: Letters,
    place: number,
  ): boolean =>
    place >= 0 &&
    letters.startsWith(sought.letters, place) &&
    sought.gaps.every((gap, index) => (gap & gaps[place + index]) !== 0);
  /** Null for nowhere, for more than one place and for too many to tell. */
  const onlyPlaceOf = (text: Letters, sought: Letters): number | null => {
    const { letters } = text;
    const probe = sought.letters.slice(0, PROBE_CHARS);
    let only: number | null = null;
    let probes = 0;
    for (
      let place = letters.indexOf(probe);
      place !== -1;
      place = letters.indexOf(probe, place + 1)
    ) {
      probes += 1;
      if (probes > PROBES_MAX) return null;
      if (!standsAt(text, sought, place)) continue;
      if (only !== null) return null;
      only = place;
    }
    return only;
  };

  const placeOf = (
    passage: Passage,
    quote: Letters,
    wordsAre: PassageWords,
    joined: number,
  ): number | null => {
    const before = soughtOf(passage.before, joined);
    const after = soughtOf(passage.after, joined);
    const saved = joinedUp([before, quote, after]);
    const whole = onlyPlaceOf(page, saved);
    if (whole !== null) {
      const place = whole + before.letters.length;
      const end = place + quote.letters.length + after.letters.length;
      if (
        (before.letters !== "" || place === 0) &&
        (after.letters !== "" || end === page.letters.length)
      )
        return place;
    }
    if (wordsAre !== "edited") return null;
    // Deleting one copy can leave another unique, even with a matching side.
    // A side at the limit may have cut off another copy on the original page.
    const beforeSize = sizeOf(passage.before);
    const afterSize = sizeOf(passage.after);
    if (
      beforeSize >= SIDE_CHARS ||
      afterSize >= SIDE_CHARS ||
      onlyPlaceOf(saved, quote) === null
    )
      return null;
    const place = onlyPlaceOf(page, quote);
    return place !== null &&
      (sizeOf(passage.quote) >= QUOTE_MIN_CHARS ||
        (beforeSize >= SIDE_MIN_CHARS &&
          standsAt(page, before, place - before.letters.length)) ||
        (afterSize >= SIDE_MIN_CHARS &&
          standsAt(page, after, place + quote.letters.length)))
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
    const start = characterAt(place);
    const end = characterAt(place + quote.letters.length - 1);
    let before = seen(
      start.piece.text.slice(words[start.index].from, start.start),
    );
    let first = start.index;
    while (first > 0 && sizeOf(before) < SIDE_CHARS) {
      if (words[first].gap !== NOTHING) before = ` ${before}`;
      first -= 1;
      before = textOf(words[first]) + before;
    }
    let after = seen(end.piece.text.slice(end.end, words[end.index].to));
    let last = end.index;
    while (last < words.length - 1 && sizeOf(after) < SIDE_CHARS) {
      last += 1;
      if (words[last].gap !== NOTHING) after += " ";
      after += textOf(words[last]);
    }
    return {
      start: { piece: start.piece, at: start.start },
      end: { piece: end.piece, at: end.end },
      before: [...nearest(Array.from(before).reverse())].reverse().join(""),
      after: nearest(Array.from(after)).join(""),
      from: { piece: words[first].piece, at: words[first].from },
      to: { piece: words[last].piece, at: words[last].to },
    };
  };
}
