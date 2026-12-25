import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  EpicArtifactRecord,
  EpicCommentThreadRecord,
  EpicDeletedArtifactRecord,
  EpicStateSubscribeServerFrameV18,
} from "@traycer/protocol/host/epic/state-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import * as Y from "yjs";
import type { Records } from "../../records";
import { anchorName, paintAnchor } from "../document/anchor";
import { BLANK, insertPicture, saveDraft } from "../document/edit";
import { documentMarkdown } from "../document/markdown";
import { elementNode, nodeText } from "../document/node";
import type { MarkdownVersion, Removed, Stock } from "./stock";
import { ABOVE_PICTURE } from "./words";

type Frame = EpicStateSubscribeServerFrameV18;
type Delta = Extract<Frame, { readonly kind: "delta" }>;
type Change = Partial<
  Pick<
    Delta,
    | "artifactUpserts"
    | "artifactTombstones"
    | "commentThreadUpserts"
    | "commentThreadRemovals"
  >
>;

/** One sample task's artifacts and comments, and what was done to them. */
export interface Shelf {
  readonly epoch: string;
  readonly stock: Stock;
  /** The number of a change made now. */
  next(): number;
  records(): Records;
  artifact(id: string): EpicArtifactRecord | null;
  thread(artifactId: string, threadId: string): EpicCommentThreadRecord | null;
  commit(change: Change): void;
  /** Everything as it is now, then each change. */
  watch(listener: (frame: Frame) => void): () => void;
  /** An artifact's document, made when it is first read. */
  body(id: string): Promise<Y.Doc>;
  words(id: string): Promise<string>;
  layout(id: string): CanvasLayoutSnapshot;
  versions(id: string): MarkdownVersion[];
  readonly removed: Removed[];
  readonly remove: (id: string) => void;
  readonly bringBack: (removed: Removed) => void;
  atPath(folders: readonly string[]): EpicArtifactRecord | null;
}

export function changeBody(
  doc: Y.Doc,
  id: string,
  change: (fragment: Y.XmlFragment) => void,
): void {
  const fragment = doc.getXmlFragment(artifactBodyFragmentName(id));
  doc.transact(() => change(fragment));
}

export function wordsOf(doc: Y.Doc, id: string): string {
  return documentMarkdown(
    doc
      .getXmlFragment(artifactBodyFragmentName(id))
      .toArray()
      .flatMap((part) =>
        part instanceof Y.XmlElement ? [elementNode(part)] : [],
      ),
  );
}

export function createShelf(stock: Stock): Shelf {
  const epoch = "sample";
  const artifacts = new Map(stock.artifacts.map((item) => [item.id, item]));
  const threads = new Map(
    stock.threads.map((item) => [`${item.artifactId} ${item.threadId}`, item]),
  );
  const versions = new Map<string, MarkdownVersion[]>(
    Object.entries(stock.versions).map(([id, list]) => [id, [...list]]),
  );
  const removed = [...stock.removed];
  const bodies = new Map<string, Promise<Y.Doc>>();
  const watchers = new Set<(frame: Frame) => void>();
  let position = 1;

  function records(): Records {
    return {
      epoch,
      synced: true,
      artifacts: [...artifacts.values()],
      threads: [...threads.values()],
    };
  }
  function commit(change: Change): void {
    position += 1;
    for (const item of change.artifactUpserts ?? [])
      artifacts.set(item.id, item);
    for (const { id } of change.artifactTombstones ?? []) artifacts.delete(id);
    for (const item of change.commentThreadUpserts ?? [])
      threads.set(`${item.artifactId} ${item.threadId}`, item);
    for (const item of change.commentThreadRemovals ?? [])
      threads.delete(`${item.artifactId} ${item.threadId}`);
    const delta: Delta = {
      kind: "delta",
      authorityEpoch: epoch,
      seq: position,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
      hasBinaryPayload: false,
      ...change,
    };
    for (const listener of watchers) listener(delta);
  }
  function whole(): Frame {
    return {
      kind: "snapshot",
      authorityEpoch: epoch,
      position,
      basis: "cold",
      reconciledWithCloud: true,
      epicMeta: { revision: 1, meta: { title: "", updatedAt: 0 } },
      artifactRecords: [...artifacts.values()],
      deletedArtifacts: [],
      commentThreads: [...threads.values()],
      hasBinaryPayload: false,
    };
  }

  async function write(id: string): Promise<Y.Doc> {
    const doc = new Y.Doc({ guid: `sample-${id}` });
    changeBody(doc, id, (fragment) => {
      const words = stock.words[id] ?? "";
      saveDraft(fragment, { node: null, below: true }, BLANK, words);
      const parts = fragment.toArray();
      const above = parts.find(
        (part): part is Y.XmlElement =>
          part instanceof Y.XmlElement &&
          nodeText(elementNode(part)).startsWith(ABOVE_PICTURE),
      );
      if (above !== undefined && stock.picture !== null)
        insertPicture(fragment, elementNode(above), {
          src: "",
          alt: "The page on a small phone",
          attachmentHash: stock.picture.sha256,
          mediaType: stock.picture.mediaType,
        });
    });
    for (const { artifactId, threadId, data } of threads.values()) {
      const { quotedText = "" } = data;
      if (artifactId !== id || quotedText === "") continue;
      const name = await anchorName(threadId);
      changeBody(doc, id, (fragment) => {
        for (const part of fragment.toArray()) {
          if (!(part instanceof Y.XmlElement)) continue;
          const at = nodeText(elementNode(part)).indexOf(quotedText);
          if (at < 0) continue;
          paintAnchor(part, at, at + quotedText.length, name, threadId);
          return;
        }
      });
    }
    return doc;
  }
  function body(id: string): Promise<Y.Doc> {
    const held = bodies.get(id);
    if (held !== undefined) return held;
    const made = write(id);
    bodies.set(id, made);
    return made;
  }
  const words = async (id: string): Promise<string> =>
    wordsOf(await body(id), id);

  function pathOf({ folderName, parentId }: EpicArtifactRecord): string {
    const parent = parentId === null ? undefined : artifacts.get(parentId);
    return parent === undefined
      ? folderName
      : `${pathOf(parent)}/${folderName}`;
  }
  const atPath = (folders: readonly string[]): EpicArtifactRecord | null =>
    [...artifacts.values()].find(
      (item) => pathOf(item) === folders.join("/"),
    ) ?? null;

  return {
    epoch,
    stock,
    next: () => position + 1,
    records,
    artifact: (id) => artifacts.get(id) ?? null,
    thread: (artifactId, threadId) =>
      threads.get(`${artifactId} ${threadId}`) ?? null,
    commit,
    watch(listener) {
      watchers.add(listener);
      listener(whole());
      return () => watchers.delete(listener);
    },
    body,
    words,
    layout: (id) =>
      stock.layouts[id] ?? {
        v: 1,
        title: artifacts.get(id)?.title ?? "",
        pages: [{ id: "page", name: "Page 1", pos: "a0" }],
        boards: {},
        notes: {},
        order: [],
        extra: {},
      },
    versions(id) {
      const held = versions.get(id) ?? [];
      versions.set(id, held);
      return held;
    },
    removed,
    remove(id) {
      const gone = [id];
      for (const parent of gone)
        for (const item of artifacts.values())
          if (item.parentId === parent) gone.push(item.id);
      const at = Date.now();
      const items = gone.flatMap((item) => artifacts.get(item) ?? []);
      for (const artifact of items)
        removed.unshift({
          artifact,
          deleteId: `${artifact.id}-${position}`,
          deletedAt: at,
          words: null,
        });
      commit({
        artifactTombstones: items.map((item): EpicDeletedArtifactRecord => ({
          ...item,
          deletedAt: new Date(at).toISOString(),
          revision: position + 1,
        })),
      });
    },
    bringBack(entry) {
      removed.splice(removed.indexOf(entry), 1);
      const { artifact } = entry;
      const { parentId } = artifact;
      position += 1;
      artifacts.set(artifact.id, {
        ...artifact,
        parentId:
          parentId !== null && artifacts.has(parentId) ? parentId : null,
        updatedAt: Date.now(),
        revision: position,
      });
      // A deletion outlasts any later change to the same artifact, so what
      // comes back arrives with everything else.
      for (const listener of watchers) listener(whole());
    },
    atPath,
  };
}
