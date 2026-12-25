import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicArtifactRecord,
  EpicCommentThreadRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import * as Y from "yjs";
import {
  refuse,
  type SampleAnswers,
} from "../../../../live/sample/host/answers";
import type { SampleArea } from "../../../../live/sample/host/areas";
import type { SampleStreams } from "../../../../live/sample/host/streams";
import type { Params } from "../../../../live/directory/rpc";
import { BLANK, saveDraft } from "../document/edit";
import { createObjects } from "./objects";
import { changeBody, createShelf, type Shelf } from "./shelf";
import { FAILS, fullStock, NEVER_LOADS, NOTHING } from "./stock";

/** The sample task that has artifacts to begin with. */
const STOCKED = "check";

const newId = (): string => crypto.randomUUID();
const page = <T>(rows: readonly T[]) => ({
  versions: [...rows],
  nextCursor: null,
  currentVersionNumber: rows.length === 0 ? null : rows.length,
});

function changedThread(
  shelf: Shelf,
  { artifactId, threadId }: { artifactId: string; threadId: string },
  change: (thread: EpicCommentThreadRecord) => Partial<CommentThreadWire>,
): void {
  const thread = shelf.thread(artifactId, threadId);
  if (thread === null)
    return refuse("E_COMMENT_THREAD_NOT_FOUND", "The thread is gone.");
  shelf.commit({
    commentThreadUpserts: [
      { ...thread, ...change(thread), revision: shelf.next() },
    ],
  });
}

function anchorOf(
  anchor: Params<"epic.createCommentThread">["anchor"],
): Partial<EpicCommentThreadRecord["data"]> {
  if (anchor === undefined || anchor.kind === "artifact")
    return { anchorKind: "artifact" };
  const { kind, ...place } = anchor;
  if (!("insert" in place)) return { anchorKind: kind, ...place };
  const { insert: _, ...stored } = place;
  return { anchorKind: kind, ...stored };
}

/** The artifacts and comments of the sample's tasks, kept in memory. */
export const sampleArtifacts: SampleArea = ({ userId, full }) => {
  const objects = createObjects();
  const shelves = new Map<string, Promise<Shelf>>();
  function open(epicId: string): Promise<Shelf> {
    const held = shelves.get(epicId);
    if (held !== undefined) return held;
    const made = (
      epicId === STOCKED
        ? fullStock(objects, userId, full)
        : Promise.resolve(NOTHING)
    ).then((stock) => createShelf(stock));
    shelves.set(epicId, made);
    return made;
  }
  async function change(
    { epicId, artifactId }: { epicId: string; artifactId: string },
    edit: (artifact: EpicArtifactRecord) => EpicArtifactRecord,
  ): Promise<{ updated: boolean }> {
    const shelf = await open(epicId);
    const artifact = shelf.artifact(artifactId);
    if (artifact === null) return { updated: false };
    shelf.commit({
      artifactUpserts: [
        {
          ...edit(artifact),
          updatedAt: Date.now(),
          revision: shelf.next(),
        },
      ],
    });
    return { updated: true };
  }

  const answers: SampleAnswers = {
    "epic.readArtifactObject": async (params) => {
      await open(params.epicId);
      return objects.answer(params);
    },
    "epic.fetchArtifactAttachment": async ({ epicId, hash }) => {
      const { picture } = (await open(epicId)).stock;
      const bytes = objects.read(hash);
      return picture?.sha256 === hash && bytes !== null
        ? {
            ok: true,
            bytesBase64: bytesToBase64(bytes),
            mediaType: "image/png",
          }
        : { ok: false, reason: "missing" };
    },
    "epic.createArtifact": async ({
      epicId,
      parentId,
      artifactType,
      title,
    }) => {
      const shelf = await open(epicId);
      const id = newId();
      const now = Date.now();
      const base = {
        id,
        title,
        parentId,
        folderName: id,
        createdAt: now,
        updatedAt: now,
        revision: shelf.next(),
        createdManually: true,
        layout: "folder",
      } as const;
      const artifact = ((): EpicArtifactRecord => {
        switch (artifactType) {
          case "spec":
          case "review":
            return { ...base, kind: artifactType };
          case "ticket":
          case "story":
            return { ...base, kind: artifactType, status: 0, assignee: "" };
          case "html":
          case "canvas":
            return {
              ...base,
              kind: artifactType,
              head: { files: {}, capturedAt: now },
            };
          case "file":
            return refuse("RPC_ERROR", "The sample can’t make a file.");
        }
      })();
      shelf.commit({ artifactUpserts: [artifact] });
      return { artifactId: id };
    },
    "epic.renameArtifact": (params) =>
      change(params, (artifact) => ({ ...artifact, title: params.title })),
    "epic.updateArtifactStatus": (params) =>
      change(params, (artifact) =>
        "status" in artifact
          ? { ...artifact, status: params.status }
          : artifact,
      ),
    "epic.deleteArtifact": async ({ epicId, artifactId }) => {
      const shelf = await open(epicId);
      if (shelf.artifact(artifactId) === null) return { deleted: false };
      shelf.remove(artifactId);
      return { deleted: true };
    },
    "epic.resolveArtifactByPath": async ({ epicId, filePath }) => {
      const [, inside = ""] = filePath.split("/artifacts/");
      const found = (await open(epicId)).atPath(
        inside.split("/").filter((part) => part !== "" && part !== "index.md"),
      );
      return {
        artifact: found && { artifactId: found.id, kind: found.kind },
      };
    },
    "epic.searchArtifacts": async ({ epicId, query, filters }) => {
      const shelf = await open(epicId);
      const sought = query.toLowerCase();
      const results = [];
      for (const artifact of shelf.records().artifacts) {
        const { id, kind, title, folderName } = artifact;
        if (filters.kinds !== null && !filters.kinds.includes(kind)) continue;
        const inTitle = title.toLowerCase().includes(sought);
        const words = id in shelf.stock.words ? await shelf.words(id) : "";
        const inBody = words.toLowerCase().includes(sought);
        if (inTitle || inBody)
          results.push({
            artifactId: id,
            kind,
            title,
            status: "status" in artifact ? artifact.status : null,
            relativePath: folderName,
            breadcrumb: [],
            sources: inTitle ? ["title" as const] : ["body" as const],
            score: inTitle ? 2 : 1,
            snippets: [],
          });
      }
      return {
        outcome: "ready",
        results: results.sort((a, b) => b.score - a.score),
        truncated: false,
      };
    },

    "epic.artifactVersions.list": async ({ epicId, artifactId }) => ({
      entries: (await open(epicId))
        .versions(artifactId)
        .map(({ entry }) => entry),
      nextCursor: null,
    }),
    "epic.artifactVersions.getBlob": async (params) => {
      const found = (await open(params.epicId))
        .versions(params.artifactId)
        .find(({ entry }) => entry.observationId === params.observationId);
      if (found === undefined)
        return refuse("RPC_ERROR", "This version is gone.");
      return { contentHash: found.entry.contentHash, markdown: found.words };
    },
    "epic.artifactVersions.restore": async (params) => {
      const shelf = await open(params.epicId);
      const { artifactId, mode, targetObservationId } = params;
      const versions = shelf.versions(artifactId);
      const target = versions.find(
        ({ entry }) => entry.observationId === targetObservationId,
      );
      if (target === undefined)
        return { kind: "unavailable", reason: "target_not_found" };
      const [newest] = versions;
      if (mode === "preflight")
        return {
          kind: "preflight",
          imagesMissing: [],
          threadCount: shelf
            .records()
            .threads.filter((thread) => thread.artifactId === artifactId)
            .length,
          currentHash: newest.entry.contentHash,
        };
      changeBody(await shelf.body(artifactId), artifactId, (fragment) => {
        fragment.delete(0, fragment.length);
        saveDraft(fragment, { node: null, below: true }, BLANK, target.words);
      });
      const observationId = newId();
      versions.unshift({
        words: target.words,
        entry: {
          ...target.entry,
          observationId,
          parentContentHash: newest.entry.contentHash,
          provenance: {
            kind: "restore",
            restoredFromObservationId: targetObservationId,
            targetHash: target.entry.contentHash,
          },
          localSeq: newest.entry.localSeq + 1,
          capturedAt: Date.now(),
        },
      });
      return {
        kind: "outcome",
        status: "clean",
        newObservationId: observationId,
      };
    },
    "epic.listHtmlArtifactVersions": async ({ epicId, artifactId }) =>
      page((await open(epicId)).stock.pages[artifactId] ?? []),
    "epic.listFileArtifactVersions": async ({ epicId, artifactId }) =>
      page((await open(epicId)).stock.files[artifactId] ?? []),

    "epic.deletedArtifacts.list": async ({ epicId }) => ({
      source: "records",
      entries: (await open(epicId)).removed.map(
        ({ artifact, deleteId, deletedAt }) => ({
          artifactId: artifact.id,
          deleteId,
          deletedAt,
          title: artifact.title,
          kind: artifact.kind,
        }),
      ),
      nextCursor: null,
    }),
    "epic.deletedArtifacts.read": async ({ epicId, artifactId }) => {
      const shelf = await open(epicId);
      const entry = shelf.removed.find(
        ({ artifact }) => artifact.id === artifactId,
      );
      if (entry === undefined)
        return {
          source: "records",
          kind: "unavailable",
          reason: "not-deleted",
        };
      const { artifact, words } = entry;
      if (artifact.kind === "html")
        return {
          source: "legacy",
          kind: "html",
          version: { manifest: artifact.head, entryPath: "index.html" },
        };
      if (artifact.kind === "file")
        return {
          source: "legacy",
          kind: "file",
          name: artifact.title,
          object: artifact.object,
        };
      return artifact.kind === "canvas"
        ? { source: "records", kind: "unavailable", reason: "notStored" }
        : {
            source: "records",
            kind: "markdown",
            markdown: words ?? (await shelf.words(artifactId)),
          };
    },
    "epic.deletedArtifacts.revive": async ({
      epicId,
      artifactId,
      deleteId,
    }) => {
      const shelf = await open(epicId);
      const entry = shelf.removed.find(
        ({ artifact }) => artifact.id === artifactId,
      );
      if (entry !== undefined) shelf.bringBack(entry);
      return {
        source: "records",
        status: entry === undefined ? "stale" : "queued",
        artifactId,
        deleteId: deleteId ?? entry?.deleteId ?? "none",
      };
    },

    "epic.listCommentThreads": async ({ epicId, artifactId }) => ({
      threads: (await open(epicId))
        .records()
        .threads.filter((thread) => thread.artifactId === artifactId),
    }),
    "epic.createCommentThread": async (params) => {
      const shelf = await open(params.epicId);
      const { artifactId, anchor, content, ids, quotedText } = params;
      const { threadId, commentId } = ids ?? {
        threadId: newId(),
        commentId: newId(),
      };
      const now = Date.now();
      shelf.commit({
        commentThreadUpserts: [
          {
            artifactId,
            threadId,
            resolved: false,
            createdAt: now,
            revision: shelf.next(),
            data: { createdByUserId: userId, quotedText, ...anchorOf(anchor) },
            comments: [
              {
                commentId,
                content,
                createdAt: now,
                updatedAt: null,
                author: { userId, fallbackHandle: "You" },
              },
            ],
          },
        ],
      });
      return { threadId, commentId };
    },
    "epic.replyToCommentThread": async ({ epicId, content, ...place }) => {
      changedThread(await open(epicId), place, ({ comments }) => ({
        comments: [
          ...comments,
          {
            commentId: newId(),
            content,
            createdAt: Date.now(),
            updatedAt: null,
            author: { userId, fallbackHandle: "You" },
          },
        ],
      }));
      return { ok: true };
    },
    "epic.editComment": async ({ epicId, commentId, content, ...place }) => {
      changedThread(await open(epicId), place, ({ comments }) => ({
        comments: comments.map((comment) =>
          comment.commentId === commentId
            ? { ...comment, content, updatedAt: Date.now() }
            : comment,
        ),
      }));
      return { ok: true };
    },
    "epic.deleteComment": async ({ epicId, commentId, ...place }) => {
      changedThread(await open(epicId), place, ({ comments }) => ({
        comments: comments.filter((comment) => comment.commentId !== commentId),
      }));
      return { ok: true };
    },
    "epic.setCommentThreadResolved": async ({ epicId, resolved, ...place }) => {
      changedThread(await open(epicId), place, () => ({ resolved }));
      return { ok: true };
    },
    "epic.deleteCommentThread": async ({ epicId, artifactId, threadId }) => {
      const shelf = await open(epicId);
      shelf.commit({
        commentThreadRemovals: [
          { artifactId, threadId, revision: shelf.next() },
        ],
      });
      return { ok: true };
    },
  };

  const streams: SampleStreams = {
    "epic.state.subscribe": ({ epicId }, push) => {
      const feed = feeding(open(epicId), (shelf) =>
        shelf.watch((frame) => push(frame, null)),
      );
      return { receive: () => undefined, close: feed.close };
    },
    "artifact.subscribe": ({ epicId, artifactId }, push) => {
      const address = { authorityEpoch: "sample", artifactId };
      if (artifactId === NEVER_LOADS)
        return { receive: () => undefined, close: () => undefined };
      if (artifactId === FAILS) {
        push(
          {
            kind: "unavailable",
            ...address,
            code: "bodyUnavailable",
            reason: "sample",
            terminal: true,
            hasBinaryPayload: false,
          },
          null,
        );
        return { receive: () => undefined, close: () => undefined };
      }
      let doc: Y.Doc | null = null;
      const mine = {};
      const feed = feeding(
        open(epicId).then((shelf) => shelf.body(artifactId)),
        (body) => {
          doc = body;
          const { guid: docGuid } = body;
          push(
            {
              kind: "doc",
              ...address,
              docGuid,
              stateVectorBase64: bytesToBase64(Y.encodeStateVector(body)),
              hasBinaryPayload: true,
            },
            Y.encodeStateAsUpdate(body),
          );
          const send = (update: Uint8Array, origin: unknown): void => {
            if (origin !== mine)
              push(
                {
                  kind: "docUpdate",
                  ...address,
                  docGuid,
                  hasBinaryPayload: true,
                },
                update,
              );
          };
          body.on("update", send);
          return () => body.off("update", send);
        },
      );
      return {
        receive({ kind }, bytes) {
          if (kind !== "applyUpdate" || doc === null || bytes === null) return;
          Y.applyUpdate(doc, bytes, mine);
          push(
            {
              kind: "docAck",
              ...address,
              docGuid: doc.guid,
              coverageStateVectorBase64: bytesToBase64(
                Y.encodeStateVector(doc),
              ),
              hasBinaryPayload: false,
            },
            null,
          );
        },
        close: feed.close,
      };
    },
    "canvas.subscribe": ({ epicId, artifactId }, push) => {
      const feed = feeding(open(epicId), (shelf) => {
        const snapshot = shelf.layout(artifactId);
        push(
          {
            kind: "snapshot",
            artifactId,
            snapshot,
            canUndo: false,
            canRedo: false,
            revision: 1,
            byteLength: JSON.stringify(snapshot).length,
            tooLarge: false,
            readOnly: true,
            hasBinaryPayload: false,
          },
          null,
        );
        return () => undefined;
      });
      return { receive: () => undefined, close: feed.close };
    },
  };
  return { answers, streams };
};

/** Starts once `source` is there, unless the stream was closed first. */
function feeding<T>(
  source: Promise<T>,
  start: (value: T) => () => void,
): { close(): void } {
  let stop: (() => void) | null = null;
  let closed = false;
  void source.then((value) => {
    if (!closed) stop = start(value);
  });
  return {
    close() {
      closed = true;
      stop?.();
    },
  };
}
