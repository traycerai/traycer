// Traycer cloud as a comment on a page meets it: it writes an element's id into
// the page it holds and records the threads made, behind a real `HostClient`.
import type { EpicEditArtboardRequest } from "@traycer/protocol/host/epic/artboard-edit";
import type { CreateCommentThreadRequest } from "@traycer/protocol/host/epic/unary-schemas";
import {
  createKeyedLostAnswerHost,
  type KeyedLostAnswerHost,
} from "@/lib/host/test-support/keyed-lost-answer-host";

/** The page as Traycer cloud stores it. */
export interface CloudPage {
  sha256: string;
  readonly ids: Set<string>;
  writes: number;
}

export function newCloudPage(): CloudPage {
  return { sha256: "0".repeat(64), ids: new Set(), writes: 0 };
}

export interface PageCloud {
  readonly host: KeyedLostAnswerHost;
  /** The element each thread was made on. */
  readonly saved: readonly (string | null)[];
}

/**
 * The cloud holding `page`. `written` runs as the page takes a new id, before
 * the request is answered, which is where the app can be shown that page.
 */
export function createPageCloud(
  page: CloudPage,
  written: () => void,
): PageCloud {
  const saved: (string | null)[] = [];
  const host = createKeyedLostAnswerHost("pool", (keyed) => ({
    "epic.listCollaborators": () => ({
      collaborators: [],
      collaboratorsAvailable: true,
    }),
    "epic.editArtboard": keyed(
      "epic.editArtboard",
      ({ locator, servedSha256 }: EpicEditArtboardRequest) => {
        const answer = (tid: string) => ({
          ok: true as const,
          tid,
          sha256After: page.sha256,
          splices: [],
        });
        const refusal = (reason: string) => ({
          ok: false as const,
          reason,
          detail: "The artboard changed. Select the element again and retry.",
        });
        if (locator.kind === "tid")
          return page.ids.has(locator.tid)
            ? answer(locator.tid)
            : refusal("not-found");
        if (servedSha256 !== page.sha256) return refusal("stale");
        page.writes += 1;
        const tid = `written-${String(page.writes)}`;
        page.ids.add(tid);
        page.sha256 = String(page.writes).repeat(64);
        written();
        return answer(tid);
      },
    ),
    "epic.createCommentThread": keyed(
      "epic.createCommentThread",
      ({ anchor }: CreateCommentThreadRequest) => {
        saved.push(anchor?.kind === "element" ? anchor.elementId : null);
        return {
          threadId: `thread-${String(saved.length)}`,
          commentId: "comment-1",
        };
      },
    ),
  }));
  return { host, saved };
}
