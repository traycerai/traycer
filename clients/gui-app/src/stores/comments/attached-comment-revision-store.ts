import { z } from "zod";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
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
  }[];
}

const persistedSchema = lazySchema(() =>
  z.object({
    revisions: z.array(
      z.object({ annotationId: z.string(), sha256: z.string() }),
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

export function rememberAttachedCommentRevision(
  annotationId: string,
  sha256: string,
): void {
  try {
    useAttachedCommentRevisionStore.setState(({ revisions }) => ({
      revisions: [...revisions, { annotationId, sha256 }].slice(-MAX_REVISIONS),
    }));
  } catch {
    // The device has no room to save it. The comment is attached all the same,
    // and this is known until the app closes.
  }
}

export function attachedCommentRevision(annotationId: string): string | null {
  return (
    useAttachedCommentRevisionStore
      .getState()
      .revisions.find((made) => made.annotationId === annotationId)?.sha256 ??
    null
  );
}
