/**
 * A window that still owes work when the task returns from the pool to the
 * person's computer takes its copy once the confirmed boundary is covered. The
 * carry uses a proved counterpart or preserves the authority paragraph beside
 * the authored paragraph. What the
 * `epic-session-held-body-release-seed-placement` and
 * `epic-session-held-body-release-peers-and-delivery` suites share.
 *
 * Servers' frames are scripted (see `epic-session-held-body-release-rig.ts`); the registry,
 * controller, stores and workers are real. Every test checks three things: what
 * the window shows, what each server was sent, and what the document is in the
 * end.
 */
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { expect } from "vitest";
import * as Y from "yjs";
import {
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";

/** Every server agrees on the current minor of `artifact.subscribe`. */
export const CURRENT_MINORS = { pool: 5, computer: 5 };

export const A = "vn2a";
export const B = "vn2b";
export const BASE = "published words";
const POOL_EDITOR_ACTOR = 4_001;

let restoreWorld: (() => void) | null = null;
let serial = 0;

/** Before each case: the registry, workers and stores the rig drives, fresh. */
export function openReleaseWorld(): void {
  restoreWorld = prepareHeldBodyReleaseWorld();
}

/** After each case: what the world replaced, put back. */
export function closeReleaseWorld(): void {
  restoreWorld?.();
  restoreWorld = null;
}

/** The text of the one paragraph, from the words after "published words". */
export const line = (...words: readonly string[]): readonly string[] => [
  [BASE, ...words].join(" "),
];

export function nextName(): string {
  serial += 1;
  return `release-${String(serial)}`;
}

export type SeedLineage = "copied history" | "independent history";

export function typeOnPool(rig: ReleaseRig, edit: BodyEdit): Promise<void> {
  return rig.type((fragment) => {
    assertTestFixture(fragment.doc, "expected the pool renderer replica");
    // The source editor sorts after the peer for concurrent appends at one anchor.
    fragment.doc.clientID = POOL_EDITOR_ACTOR;
    edit(fragment);
  });
}

function deleteRanges(update: Uint8Array) {
  return Array.from(Y.decodeUpdate(update).ds.clients.entries()).flatMap(
    ([client, ranges]) =>
      ranges.map(({ clock, len }) => ({ client, clock, len })),
  );
}

function subtractDeleteRange(
  start: number,
  end: number,
  existing: readonly { clock: number; len: number }[],
): [number, number][] {
  let parts: [number, number][] = [[start, end]];
  for (const range of existing) {
    const existingEnd = range.clock + range.len;
    parts = parts.flatMap(([partStart, partEnd]) => {
      if (existingEnd <= partStart || range.clock >= partEnd)
        return [[partStart, partEnd]];
      const remainder: [number, number][] = [];
      if (partStart < range.clock) remainder.push([partStart, range.clock]);
      if (existingEnd < partEnd) remainder.push([existingEnd, partEnd]);
      return remainder;
    });
  }
  return parts;
}

export function newlyDeletedSeedItems(seed: Uint8Array, update: Uint8Array) {
  const seedVector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(seed));
  const existingDeletes = deleteRanges(seed);
  return deleteRanges(update).flatMap(({ client, clock, len }) => {
    const boundary = seedVector.get(client) ?? 0;
    return subtractDeleteRange(
      clock,
      clock + len,
      existingDeletes.filter((range) => range.client === client),
    ).flatMap(([start, end]) => {
      const seedEnd = Math.min(end, boundary);
      return start < seedEnd
        ? [{ client, clock: start, len: seedEnd - start }]
        : [];
    });
  });
}

export function protectSeedParagraph(index: number) {
  let before: Uint8Array | undefined;
  return {
    capture: (doc: Y.Doc) => {
      before = Y.encodeStateAsUpdate(doc);
    },
    expectIntact: (rig: ReleaseRig) => {
      assertTestFixture(before, "expected the authority seed before carry");
      const saved = rig.computerSavedUpdate();
      const signature = (bytes: Uint8Array) => {
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, bytes);
          const body = doc.getXmlFragment(
            artifactBodyFragmentName(rig.artifactId),
          );
          const paragraph = body.get(index);
          expect(paragraph).toBeInstanceOf(Y.XmlElement);
          if (!(paragraph instanceof Y.XmlElement))
            throw new Error("expected a paragraph");
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText))
            throw new Error("expected a text leaf");
          const spans = Array.from(doc.store.clients.values()).flatMap(
            (items) =>
              items.flatMap((item) =>
                item instanceof Y.Item &&
                (item.parent === paragraph || item.parent === leaf)
                  ? [
                      {
                        id: item.id,
                        origin: item.origin,
                        rightOrigin: item.rightOrigin,
                        length: item.length,
                        deleted: item.deleted,
                        attribute: item.parentSub,
                      },
                    ]
                  : [],
              ),
          );
          const text: unknown = leaf.toDelta();
          return {
            paragraph: Y.createRelativePositionFromTypeIndex(paragraph, 0, -1)
              .type,
            leaf: Y.createRelativePositionFromTypeIndex(leaf, 0, -1).type,
            attributes: paragraph.getAttributes(),
            text,
            spans,
          };
        } finally {
          doc.destroy();
        }
      };
      expect(signature(saved)).toEqual(signature(before));
      const afterSeed = Y.diffUpdate(
        saved,
        Y.encodeStateVectorFromUpdate(before),
      );
      expect(newlyDeletedSeedItems(before, afterSeed)).toEqual([]);
    },
  };
}
