import type { Links } from "marked";
import { lexMarkdownBlocks, type LexCache } from "@tailmark/core";
import { parseBlock } from "./flow";
import { TextCache } from "./cache";
import { linkDefinitions } from "./tree";
import { closeUnfinished } from "./unfinished";
import type { Block, Source } from "./types";

export interface DocumentBlock extends Source {
  /** The last block of a reply that is still arriving. */
  readonly growing: boolean;
  /** It is a code block whose closing fence has not arrived. */
  readonly open: boolean;
  readonly links: Links;
}

interface Session {
  text: string;
  streaming: boolean;
  lexed: LexCache | null;
  blocks: readonly DocumentBlock[];
}

const NO_LINKS: Links = {};
const NOTE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*/;
const NOTES = /^(?= {0,3}\[\^[^\]\s]+\]:)/m;

// A reply is read by the list and by its rows, so a few recent texts are kept.
// The longest one that starts the new text lets only the tail be read again.
const recent: Session[] = [];
const SESSIONS = 12;

interface Settled {
  readonly text: string;
  readonly blocks: readonly DocumentBlock[];
}

// A turn can hold far more finished texts than that, and all of them are read
// again when any part of the turn changes.
let settled = new WeakMap<object, Settled>();

function sessionFor(text: string): Session | null {
  let best: Session | null = null;
  for (const session of recent)
    if (
      session.text.length > (best?.text.length ?? 0) &&
      session.text.length <= text.length &&
      text.startsWith(session.text)
    )
      best = session;
  return best;
}

/** The last line is only a marker so far: what it starts has no words. */
const BARE_MARKER =
  /(?:^|\n)[ \t]*(?:-{1,2}|[+*>]|#{1,6}|\d{1,9}[.)]?|\[[^\]\n]+\]:)[ \t]*$/;

/** Long enough for the address the splitter gives an unfinished link. */
const LONGEST_REPAIR = 48;

/**
 * The last block as it was written. The splitter closes what it takes for
 * unfinished there, in finished text too, and counts marks inside code.
 */
function written(source: string, raw: string): string {
  const trimmed = source.trimEnd();
  const least = Math.max(1, raw.length - LONGEST_REPAIR);
  for (let length = raw.length; length >= least; length--) {
    const text = raw.slice(0, length);
    if (source.endsWith(text) || trimmed.endsWith(text)) return text;
  }
  return raw;
}

/**
 * A table arrives one character at a time and is a table only once its second
 * line is complete. Until then its header would show as a line of pipes.
 */
function openTable(raw: string): string | null {
  const lines = raw.split("\n");
  const last = lines.length - 1;
  const at =
    /^[ \t]*(?:\|[\s|:-]*)?$/.test(lines[last]) && last > 0 ? last - 1 : last;
  const header = lines[at].trim();
  if (!header.startsWith("|") || (at > 0 && lines[at - 1].includes("|")))
    return null;
  const cells = header
    .replace(/\\\|/g, "")
    .replace(/^\||\|$/g, "")
    .split("|");
  return [
    ...lines.slice(0, at),
    header.length > 1 && header.endsWith("|") ? header : header + " |",
    "|" + " --- |".repeat(cells.length),
  ].join("\n");
}

function split(
  source: string,
  raws: readonly string[],
  streaming: boolean,
  openFence: string | null,
): readonly DocumentBlock[] {
  let links = NO_LINKS;
  for (const raw of raws) {
    const found = linkDefinitions(raw);
    if (found) links = { ...links, ...found };
  }
  const result: DocumentBlock[] = [];
  raws.forEach((raw, index) => {
    const growing = streaming && index === raws.length - 1;
    const open = growing && openFence !== null;
    let text = index === raws.length - 1 ? written(source, raw) : raw;
    if (open) {
      // The closing fence, or the part of it that has arrived.
      const end = text.lastIndexOf("\n");
      const last = text.slice(end + 1).trim();
      if (end >= 0 && last && openFence.startsWith(last))
        text = text.slice(0, end);
    } else if (growing) {
      text = closeUnfinished(text);
      text = openTable(text) ?? text.replace(BARE_MARKER, "");
    }
    // A definition of a link shows nothing where it stands.
    if (linkDefinitions(text)) return;
    result.push({
      key: String(index),
      text,
      growing,
      open,
      links: text.includes("[") ? links : NO_LINKS,
    });
  });
  return result;
}

/**
 * The top-level blocks of a text. Text that is only appended keeps the blocks
 * before the last one, and reads just the tail again.
 */
export function markdownDocument(
  text: string,
  streaming: boolean,
): readonly DocumentBlock[] {
  const source = /[\r\ufeff]/.test(text)
    ? text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n")
    : text;
  const known = sessionFor(source);
  if (known?.text === source && known.streaming === streaming) {
    recent.splice(recent.indexOf(known), 1);
    recent.unshift(known);
    return known.blocks;
  }
  const lexed = lexMarkdownBlocks(known?.lexed ?? null, source);
  const next = split(
    source,
    lexed.blocks.map((block) => block.raw),
    streaming,
    lexed.openFence,
  );
  const before = known?.blocks ?? [];
  const blocks = next.map((block, index) => {
    const old = before[index];
    return old?.key === block.key &&
      old.text === block.text &&
      old.open === block.open &&
      old.growing === block.growing &&
      (old.links === block.links ||
        JSON.stringify(old.links) === JSON.stringify(block.links))
      ? old
      : block;
  });
  if (known) recent.splice(recent.indexOf(known), 1);
  recent.unshift({ text: source, streaming, lexed: lexed.cache, blocks });
  recent.length = Math.min(recent.length, SESSIONS);
  return blocks;
}

/**
 * The blocks of a text that no longer grows, kept as long as its owner. The
 * owner can show another text later, so the text is compared too.
 */
export function settledDocument(
  owner: object,
  text: string,
): readonly DocumentBlock[] {
  const known = settled.get(owner);
  if (known?.text === text) return known.blocks;
  const blocks = markdownDocument(text, false);
  settled.set(owner, { text, blocks });
  return blocks;
}

const parsed = new TextCache<readonly Block[]>(600_000);

function read(source: string, links: Links, open: boolean): readonly Block[] {
  if (!NOTE.test(source)) return parseBlock(source, links, open);
  return source.split(NOTES).flatMap((note): Block[] => {
    const label = NOTE.exec(note);
    const blocks = parseBlock(
      label ? note.slice(label[0].length) : note,
      links,
      open,
    );
    return label ? [{ kind: "note", label: label[1], blocks }] : [...blocks];
  });
}

/** What one top-level block draws. The same text gives the same object. */
export function documentBlocks(block: DocumentBlock): readonly Block[] {
  // Each version of the tail is drawn once, so none is worth keeping.
  if (block.growing) return read(block.text, block.links, block.open);
  const key =
    block.links === NO_LINKS
      ? block.text
      : JSON.stringify(block.links) + block.text;
  const known = parsed.get(key);
  if (known) return known;
  const value = read(block.text, block.links, false);
  parsed.set(key, value);
  return value;
}

export function forgetDocuments() {
  recent.length = 0;
  settled = new WeakMap();
  parsed.clear();
}
