import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { settingStorage } from "@/lib/persist/setting-storage";

const PERSIST_KEY = persistKey(STORE_KEYS.attachedCommentRevisions);

/** The newest comments kept: far more than wait in chat inputs at a time. */
const MAX_REVISIONS = 300;

/**
 * The revision of its file each comment attached on this device was made on.
 * The comment itself does not say, and its element's offset and selector are
 * certain to mean that element only there.
 */
interface AttachedCommentRevisionState {
  /** Newest last. */
  readonly revisions: readonly {
    readonly annotationId: string;
    readonly sha256: string;
    /** The id its element got in the file once the comment was attached. */
    readonly tid: string | null;
  }[];
}

const persistedSchema = lazySchema(() =>
  z.object({
    revisions: z.array(
      z.object({
        annotationId: z.string(),
        sha256: z.string(),
        tid: z.string().nullable().default(null),
      }),
    ),
  }),
);

const useAttachedCommentRevisionStore = create<AttachedCommentRevisionState>()(
  persist((): AttachedCommentRevisionState => ({ revisions: [] }), {
    ...basePersistOptions(PERSIST_KEY),
    storage: createJSONStorage(() => settingStorage),
    merge: (persisted, current) => {
      const kept = persistedSchema.safeParse(persisted);
      return kept.success ? { ...current, ...kept.data } : current;
    },
  }),
);

/** A comment can be attached in one window to a chat that another one shows. */
installCrossWindowRehydrate(useAttachedCommentRevisionStore, PERSIST_KEY);

function remember(
  change: (
    revisions: AttachedCommentRevisionState["revisions"],
  ) => AttachedCommentRevisionState["revisions"],
): void {
  try {
    useAttachedCommentRevisionStore.setState(({ revisions }) => ({
      revisions: change(revisions),
    }));
  } catch {
    // The device has no room to save it. The comment is attached all the same,
    // and this is known until the app closes.
  }
}

export function rememberAttachedCommentRevision(
  annotationId: string,
  sha256: string,
): void {
  remember((revisions) =>
    [...revisions, { annotationId, sha256, tid: null }].slice(-MAX_REVISIONS),
  );
}

export function rememberAttachedCommentTid(
  annotationId: string,
  tid: string,
): void {
  remember((revisions) =>
    revisions.map((made) =>
      made.annotationId === annotationId ? { ...made, tid } : made,
    ),
  );
}

export function attachedCommentRevision(annotationId: string): string | null {
  return (
    useAttachedCommentRevisionStore
      .getState()
      .revisions.find((made) => made.annotationId === annotationId)?.sha256 ??
    null
  );
}

/**
 * The comment with the id its element got after it was attached, which finds
 * the element on any later version of its file.
 */
export function withElementTid(
  comment: CanvasAnnotationRecord,
): CanvasAnnotationRecord {
  const element = comment.elements.at(0);
  if (element === undefined || element.tid !== null) return comment;
  const made = useAttachedCommentRevisionStore
    .getState()
    .revisions.find(
      ({ annotationId }) => annotationId === comment.annotationId,
    );
  return made === undefined || made.tid === null
    ? comment
    : {
        ...comment,
        elements: comment.elements.with(0, { ...element, tid: made.tid }),
      };
}

/** A message's comments as they are when it is sent. */
export function withElementTids(
  comments: readonly BrowserAnnotationRecord[],
): readonly BrowserAnnotationRecord[] {
  return comments.map((comment) =>
    "tabId" in comment ? comment : withElementTid(comment),
  );
}
