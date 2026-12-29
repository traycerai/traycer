import { Tokenizer, TokenizerMode, type Token } from "parse5";
import { PAGE_TEXT_RULES, type TextPiece } from "./passages";

export interface PageTextPiece extends TextPiece {
  /** Where it starts in the page's file. */
  readonly offset: number;
}

const LINES = new Set(PAGE_TEXT_RULES.lines);

/** What each of these holds is text up to its end tag, and never read here. */
const RAW_TEXT = new Map([
  ["title", TokenizerMode.RCDATA],
  ["textarea", TokenizerMode.RCDATA],
  ["style", TokenizerMode.RAWTEXT],
  ["xmp", TokenizerMode.RAWTEXT],
  ["iframe", TokenizerMode.RAWTEXT],
  ["noembed", TokenizerMode.RAWTEXT],
  ["noframes", TokenizerMode.RAWTEXT],
  ["noscript", TokenizerMode.RAWTEXT],
  ["script", TokenizerMode.SCRIPT_DATA],
  ["plaintext", TokenizerMode.PLAINTEXT],
]);

/** A browser moves text that follows one of these out of its table. */
const TABLE_PARTS = new Set(["tbody", "thead", "tfoot", "tr", "colgroup"]);
const TABLE_CELLS = new Set(["td", "th", "caption"]);

/** In a drawing or a list to choose from, an element of raw text is an ordinary
 * one, or none at all. */
const NOT_RAW_IN = new Set(["svg", "math", "select"]);

/** No page made to be read has more of them inside each other, and each end tag
 * is looked for in all that are open. */
const NOT_RAW_DEPTH_MAX = 32;

const STEP_CHARS = 8 * 1024;

class TextTokenizer extends Tokenizer {
  read(html: string, goesOn: () => boolean): void {
    for (let start = 0; start < html.length && goesOn(); start += STEP_CHARS) {
      const end = start + STEP_CHARS;
      this.write(html.slice(start, end), end >= html.length);
      // No attribute is needed, and it compares each with all it holds.
      const token = this.currentToken;
      if (token !== null && "attrs" in token) token.attrs.length = 0;
    }
  }
}

/**
 * The running text of a page's file, in the order it is written. Builds no tree,
 * so its cost follows the page's size alone. Null where a browser can have other
 * text, or have it in another place, than is read here.
 */
export function pageText(html: string): readonly PageTextPiece[] | null {
  const pieces: PageTextPiece[] = [];
  let chunks: string[] = [];
  let offset = 0;
  let onNewLine = true;
  let isRaw = false;
  let templates = 0;
  let isBetweenCells = false;
  /** Those of `NOT_RAW_IN` that are open. */
  const special: string[] = [];
  let isCertain = true;

  function endPiece(): void {
    if (chunks.length === 0) return;
    pieces.push({ text: chunks.join(""), onNewLine, offset });
    chunks = [];
    onNewLine = false;
  }
  function addText({ chars, location }: Token.CharacterToken): void {
    if (isRaw && special.length > 0 && chars.includes("<")) isCertain = false;
    if (isRaw || templates > 0) return;
    if (chunks.length === 0) offset = location?.startOffset ?? 0;
    chunks.push(chars);
  }
  function passTag(tagName: string): void {
    if (templates > 0) return;
    endPiece();
    if (LINES.has(tagName)) onNewLine = true;
  }

  const tokenizer = new TextTokenizer(
    { sourceCodeLocationInfo: true },
    {
      onStartTag({ tagName, selfClosing }) {
        passTag(tagName);
        const mode = RAW_TEXT.get(tagName);
        // A list to choose from can't close itself.
        if (NOT_RAW_IN.has(tagName) && (tagName === "select" || !selfClosing))
          special.push(tagName);
        if (special.length > NOT_RAW_DEPTH_MAX) isCertain = false;
        if (mode !== undefined) {
          if (special.length > 0 && (selfClosing || special.includes("select")))
            isCertain = false;
          tokenizer.state = mode;
          isRaw = true;
        } else if (tagName === "template") {
          if (special.length > 0) isCertain = false;
          templates += 1;
        } else if (tagName === "frameset") isCertain = false;
        else if (templates > 0) return;
        else if (tagName === "table" || TABLE_PARTS.has(tagName))
          isBetweenCells = true;
        else if (TABLE_CELLS.has(tagName)) isBetweenCells = false;
      },
      onEndTag({ tagName }) {
        const opened = special.lastIndexOf(tagName);
        if (opened !== -1) special.length = opened;
        if (isRaw) isRaw = false;
        else if (tagName === "template") templates = Math.max(0, templates - 1);
        else if (templates > 0) return;
        else if (tagName === "table") isBetweenCells = false;
        else if (TABLE_PARTS.has(tagName) || TABLE_CELLS.has(tagName))
          isBetweenCells = true;
        passTag(tagName);
      },
      onCharacter(token) {
        if (isBetweenCells && !isRaw && templates === 0) isCertain = false;
        addText(token);
      },
      onWhitespaceCharacter: addText,
      onComment({ data }) {
        // In a drawing this is text, and elsewhere a comment.
        if (data.startsWith("[CDATA[")) isCertain = false;
      },
      onNullCharacter() {},
      onDoctype() {},
      onEof() {
        if (isRaw && special.length > 0) isCertain = false;
        endPiece();
      },
    },
  );
  tokenizer.read(html, () => isCertain);
  return isCertain ? pieces : null;
}
