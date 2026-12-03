import { readArtifactElement } from "@/editor-core/read-artifact-document";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import {
  BodyChangeLog,
  blockOf,
  blocksOf,
  readMarkdownBody,
  type BodyChanges,
} from "./body-change-in-copy";
import { artifactProofSchema } from "./worker/artifact-replay-schema";
import { hasCompleteHistory } from "./worker/stage-artifact-body-replay";

/** An update of a confirmed body, and whether this window wrote it. */
export interface ConfirmedBodyUpdate {
  readonly update: Uint8Array;
  readonly own: boolean;
}

export interface ConfirmedBody {
  /**
   * Every edit that this window had confirmed, in order, and before it what it
   * was made on. Later ones are added at the end.
   */
  readonly updates: readonly ConfirmedBodyUpdate[];
  /** The whole history the server confirmed, other people's edits included. */
  readonly whole: Uint8Array;
}

/**
 * What this window changed in the confirmed body. Null when an update or the
 * body cannot be read, or the reading is no longer wanted.
 */
export type ConfirmedBodyReader = (
  body: ConfirmedBody,
  isWanted: () => boolean,
) => Promise<BodyChanges | null>;

/** How long edits are read in one go before the app can draw and take a key. */
const READ_SLICE_MS = 8;

/** A document that takes in edits and decodes only the blocks they touched. */
class BodyReplay {
  private readonly doc = new Y.Doc();
  private readonly fragment: Y.XmlFragment;
  private readonly blocks = new WeakMap<object, string>();

  constructor(artifactId: string) {
    this.fragment = this.doc.getXmlFragment(
      artifactBodyFragmentName(artifactId),
    );
    this.fragment.observeDeep((events) => {
      for (const event of events) {
        let touched: unknown = event.target;
        while (touched instanceof Y.AbstractType) {
          this.blocks.delete(touched);
          touched = touched.parent;
        }
      }
    });
  }

  /** The blocks after `update`. Throws where they cannot be read whole. */
  apply(update: Uint8Array): readonly string[] {
    Y.applyUpdate(this.doc, update);
    if (!hasCompleteHistory(this.doc))
      throw new Error("An edit is missing from the body history");
    return this.fragment.toArray().map((element) => {
      const known = this.blocks.get(element);
      if (known !== undefined) return known;
      const block = blockOf(readArtifactElement(element, artifactProofSchema));
      this.blocks.set(element, block);
      return block;
    });
  }
}

/**
 * Reads what this window changed in one document, one confirmed edit after
 * another: only that shows a word that was typed and deleted again. Each update
 * is read once, and a later call reads those that came since. They are read in
 * slices, so a long session does not hold up the app.
 */
export function createConfirmedBodyReader(
  artifactId: string,
): ConfirmedBodyReader {
  const replay = new BodyReplay(artifactId);
  const log = new BodyChangeLog();
  let read = 0;
  let isReadable = true;

  function readNext({ update, own }: ConfirmedBodyUpdate): void {
    try {
      log.read(replay.apply(update), own);
      read += 1;
    } catch {
      isReadable = false;
    }
  }

  return async ({ updates, whole }, isWanted) => {
    let started = performance.now();
    while (isReadable && read < updates.length) {
      readNext(updates[read]);
      if (performance.now() - started < READ_SLICE_MS) continue;
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      if (!isWanted()) return null;
      started = performance.now();
    }
    // Another call can have read edits that were confirmed after this one began.
    if (!isReadable || read !== updates.length) return null;
    const body = readMarkdownBody(artifactId, whole);
    return body === null ? null : log.changesIn(blocksOf(body));
  };
}
