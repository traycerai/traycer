import {
  type FileAttachmentUploadState,
  settleFileNodeInContent,
  type FileNodeSettlement,
} from "@/lib/composer/file-attachments";
import { appendBelow } from "@/components/chat/quote/append-quote-to-draft";
import { hashOnlyImageHashes } from "@/lib/composer/image-atoms";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  type DraftDocument,
  type DraftReply,
  documentIsEmpty,
  documentIsSubmittable,
  editText,
  EMPTY_DOCUMENT,
  fromContent,
  insertToken,
  replaceRange,
  toContent,
} from "./document";
import { draftPort, type DraftPort } from "./draft-port";
import { sameTrigger, type Trigger, triggerAt } from "./trigger";

export interface Caret {
  readonly start: number;
  readonly end: number;
}

const SAVE_DELAY_MS = 300;
const open = new Map<string, Field>();
const NO_HASHES: ReadonlySet<string> = new Set();

function withoutAttachment(doc: DraftDocument, id: string): DraftDocument {
  const attachments = doc.attachments.filter((node) => node.attrs?.id !== id);
  return attachments.length === doc.attachments.length
    ? doc
    : { ...doc, attachments };
}

/**
 * One message field's draft while the field is on screen. Views read the part
 * they draw with `useSyncExternalStore`, so a keystroke redraws only the text.
 */
export class Field {
  private doc: DraftDocument;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private caret: Caret;
  /** The caret the next draw of the field must place, once. */
  private placed: Caret | null = null;
  private word: Trigger | null = null;
  /** Where the word whose menu the person closed starts. */
  private closedAt: number | null = null;
  /** It shows a message being edited. The draft stays stored meanwhile. */
  private borrowed = false;
  /** The message in the field was sent, so files can't join it. */
  private refusesFiles = false;
  /** Pictures the chat's computer has from the message being edited. */
  private kept: ReadonlySet<string> = NO_HASHES;

  constructor(
    readonly key: string,
    private readonly port: DraftPort,
  ) {
    this.doc = fromContent(this.port.read());
    this.caret = { start: this.doc.text.length, end: this.doc.text.length };
  }

  readonly read = (): DraftDocument => this.doc;

  /** The word that has a menu open, or null. The same object until it changes. */
  readonly trigger = (): Trigger | null =>
    this.word !== null && this.word.start === this.closedAt ? null : this.word;

  /** Closes the menu of the current word, until another word opens one. */
  closeMenu() {
    if (this.word === null || this.word.start === this.closedAt) return;
    this.closedAt = this.word.start;
    this.tell();
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }

  private findTrigger(): boolean {
    const next =
      this.caret.start === this.caret.end
        ? triggerAt(this.doc, this.caret.start)
        : null;
    if (sameTrigger(this.word, next)) return false;
    if (next === null || next.start !== this.closedAt) this.closedAt = null;
    this.word = next;
    return true;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Follows the stored draft until the returned function runs. */
  mount(): () => void {
    open.set(this.key, this);
    const stop = this.port.onReplaced(() => {
      if (this.borrowed) return;
      this.cancelSave();
      const doc = fromContent(this.port.read());
      this.place(doc.text.length);
      this.show(doc);
    });
    return () => {
      stop();
      this.flush();
      if (open.get(this.key) === this) open.delete(this.key);
    };
  }

  private show(doc: DraftDocument) {
    if (doc === this.doc) return;
    this.doc = doc;
    this.findTrigger();
    this.tell();
  }

  private change(doc: DraftDocument) {
    if (doc === this.doc) return;
    this.show(doc);
    if (this.borrowed) return;
    this.cancelSave();
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  private cancelSave() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Saves what is waiting to be saved. */
  flush() {
    if (this.timer === null) return;
    this.cancelSave();
    this.port.write(toContent(this.doc));
  }

  type(text: string) {
    // The field reports the new caret after the text, so it is worked out here.
    const kept = this.doc.text.length - this.caret.end;
    const doc = editText(this.doc, text, this.caret.end);
    const at = Math.max(0, Math.min(doc.text.length, doc.text.length - kept));
    // Deleting into a mention takes more than the field reported.
    if (doc.text !== text) this.place(at);
    this.caret = { start: at, end: at };
    this.change(doc);
  }

  select(caret: Caret) {
    this.caret = caret;
    if (this.findTrigger()) this.tell();
  }

  get selection(): Caret {
    return this.caret;
  }

  /** The caret to place after text the person did not type. */
  takePlaced(): Caret | null {
    const caret = this.placed;
    this.placed = null;
    return caret;
  }

  private place(at: number) {
    this.caret = { start: at, end: at };
    this.placed = this.caret;
  }

  /** Puts words at the caret. */
  insertText(text: string) {
    const { start, end } = this.caret;
    this.place(start + text.length);
    this.change(replaceRange(this.doc, start, end, text, null));
  }

  replaceText(text: string) {
    this.place(text.length);
    this.change({ ...this.doc, text, tokens: [] });
  }

  /** Puts a mention or a command in place of the range that named it. */
  insertToken(range: Caret, node: JsonContent) {
    const next = insertToken(this.doc, range.start, range.end, node);
    this.place(next.caret);
    this.change(next.doc);
  }

  /** Adds a mention after the last word. */
  append(node: JsonContent) {
    const { text } = this.doc;
    const at = text.length;
    const doc =
      text === "" || /\s$/.test(text)
        ? this.doc
        : replaceRange(this.doc, at, at, " ", null);
    const next = insertToken(doc, doc.text.length, doc.text.length, node);
    this.place(next.caret);
    this.change(next.doc);
    this.flush();
  }

  /** Empties the word the menu is searching for, and keeps its character. */
  clearQuery() {
    const word = this.trigger();
    if (word === null || word.query === "") return;
    this.place(word.start + 1);
    this.change(replaceRange(this.doc, word.start + 1, word.end, "", null));
  }

  reply(reply: DraftReply | null) {
    this.change({ ...this.doc, reply });
  }

  attach(node: JsonContent) {
    this.change({ ...this.doc, attachments: [...this.doc.attachments, node] });
    this.flush();
  }

  detach(id: string) {
    this.change(withoutAttachment(this.doc, id));
    this.flush();
  }

  get submittable(): boolean {
    return documentIsSubmittable(this.doc);
  }

  /** The document to send or to keep. */
  content(): JsonContent {
    return toContent(this.doc);
  }

  /** What a message that names a picture only by its hash may count on. */
  get keptImages(): ReadonlySet<string> {
    return this.kept;
  }

  get imagesOnly(): boolean {
    return this.refusesFiles;
  }

  /** Opens a message for editing. The draft waits where it is stored. */
  borrow(content: JsonContent, original: JsonContent, imagesOnly: boolean) {
    this.flush();
    this.borrowed = true;
    this.refusesFiles = imagesOnly;
    this.kept = new Set(hashOnlyImageHashes(original));
    const doc = fromContent(content);
    this.place(doc.text.length);
    this.show(doc);
  }

  /** Shows the stored draft again, in place of the message being edited. */
  giveBack() {
    if (!this.borrowed) return;
    this.borrowed = false;
    this.refusesFiles = false;
    this.kept = NO_HASHES;
    const doc = fromContent(this.port.read());
    this.place(doc.text.length);
    this.show(doc);
  }

  /** Makes the edited message the draft, with what the draft held below it. */
  keepBorrowed() {
    if (!this.borrowed) return;
    this.borrowed = false;
    this.refusesFiles = false;
    const draft = this.port.read();
    this.restore(
      documentIsEmpty(fromContent(draft))
        ? this.content()
        : appendBelow(this.content(), draft.content ?? []),
    );
  }

  holds(id: string): boolean {
    return this.doc.attachments.some((node) => node.attrs?.id === id);
  }

  /** Empties the field after a send, and the draft it sent. */
  clear() {
    if (this.borrowed) return this.giveBack();
    this.kept = NO_HASHES;
    this.cancelSave();
    this.place(0);
    this.show(EMPTY_DOCUMENT);
    this.port.clear();
  }

  /** Puts a message back that could not be sent. */
  restore(content: JsonContent) {
    const doc = fromContent(content);
    this.place(doc.text.length);
    this.change(doc);
    this.flush();
  }

  settle(id: string, settlement: FileNodeSettlement) {
    if (settlement.kind === "remove") this.detach(id);
    else this.mark(id, null);
  }

  /** Holds a file as not uploaded yet. */
  unsettle(id: string) {
    this.mark(id, "pending");
  }

  private mark(id: string, uploadState: FileAttachmentUploadState | null) {
    this.change({
      ...this.doc,
      attachments: this.doc.attachments.map((node) =>
        node.attrs?.id === id
          ? { ...node, attrs: { ...node.attrs, uploadState } }
          : node,
      ),
    });
    this.flush();
  }
}

/**
 * Settles an upload in the draft it belongs to, whether or not that draft's
 * field is on screen.
 */
export function settleAttachment(
  key: string,
  id: string,
  settlement: FileNodeSettlement,
) {
  const field = open.get(key);
  if (field?.holds(id)) {
    field.settle(id, settlement);
    return;
  }
  const port = draftPort(key);
  const next = settleFileNodeInContent(port.read(), id, settlement);
  if (next !== null) port.write(next);
}
