import {
  GET_ARTIFACT_TITLES_MAX,
  type ArtifactRef,
  type GetArtifactTitlesResponse,
} from "@traycer/protocol/host/epic/artifact-titles";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { appLogger } from "@/lib/logger";

/** How long a title may be shown, from the moment its read was sent. */
export const ARTIFACT_TITLE_SHOWN_MS = 60_000;
/**
 * How long after their last read the drawn titles are read again: early enough
 * that the answer is there before the shown ones have to go.
 */
export const ARTIFACT_TITLE_REREAD_MS = 50_000;
/** When the first failed read in a row is made once more. */
export const ARTIFACT_TITLE_RETRY_MS = 2_000;
// How long the first artifact waits for the others drawn with it.
const BATCH_WINDOW_MS = 25;

export type RequestArtifactTitles = (
  artifacts: readonly ArtifactRef[],
) => Promise<GetArtifactTitlesResponse>;

interface HeldTitle {
  readonly artifact: ArtifactRef;
  /** Told when what may be shown has changed. Empty while nothing draws it. */
  readonly drawnBy: Set<() => void>;
  /** The last answer, until its minute ends. */
  answer: { readonly title: string | null; readonly sentAt: number } | null;
  /** The read whose answer counts; the answer of any other is ignored. */
  read: object | null;
  /** 0 for a read that is due whatever the time. */
  readAgainAt: number;
  failed: boolean;
}

const keyOf = ({ epicId, artifactId }: ArtifactRef): string =>
  JSON.stringify([epicId, artifactId]);

// A clock set back makes an answer's age unknown, which is too old.
const isWithinItsMinute = (sentAt: number, now: number): boolean =>
  now >= sentAt && now - sentAt < ARTIFACT_TITLE_SHOWN_MS;

/**
 * The titles of artifacts drawn outside their task, in memory only.
 *
 * Who may open a task changes without the app hearing of it, so a title is
 * shown for {@link ARTIFACT_TITLE_SHOWN_MS} after its read was sent and no
 * longer. Drawn titles are read again before that, all in the same calls.
 * Nothing is read for a title that nothing draws.
 */
export class ArtifactTitles {
  private readonly held = new Map<string, HeldTitle>();
  private viewerUserId: string | null = null;
  private request: RequestArtifactTitles | null = null;
  private timer: { readonly id: number; readonly at: number } | null = null;

  /**
   * Who reads, and how: `viewerUserId` is null without a verified session, and
   * `request` while nobody can be asked. Another viewer, or none, ends every
   * title at once and every answer on its way.
   */
  connect(
    viewerUserId: string | null,
    request: RequestArtifactTitles | null,
  ): void {
    this.request = viewerUserId === null ? null : request;
    if (this.request !== null) {
      // Whoever can be asked now may not be who failed to answer.
      for (const title of this.held.values()) {
        if (title.failed) title.readAgainAt = 0;
      }
    }
    if (viewerUserId !== this.viewerUserId) {
      this.viewerUserId = viewerUserId;
      this.forget([...this.held.values()]);
    }
    this.schedule();
  }

  /** Keeps the title read while it is drawn, until the returned stop. */
  draw(artifact: ArtifactRef, onChange: () => void): () => void {
    const title = this.holdTitle(artifact);
    title.drawnBy.add(onChange);
    this.schedule();
    return () => {
      title.drawnBy.delete(onChange);
      this.schedule();
    };
  }

  /** What may be shown now, or null. */
  titleOf(artifact: ArtifactRef): string | null {
    const answer = this.held.get(keyOf(artifact))?.answer ?? null;
    return answer !== null && isWithinItsMinute(answer.sentAt, Date.now())
      ? answer.title
      : null;
  }

  /** The app has learned that the viewer may have lost the task. */
  taskMayBeLost(epicId: string): void {
    this.forget(
      [...this.held.values()].filter(
        ({ artifact }) => artifact.epicId === epicId,
      ),
    );
    this.schedule();
  }

  /** The app has learned that the artifact was renamed or deleted. */
  artifactChanged(artifact: ArtifactRef): void {
    const title = this.held.get(keyOf(artifact));
    if (title === undefined) return;
    title.read = null;
    title.readAgainAt = 0;
    this.schedule();
  }

  private holdTitle(artifact: ArtifactRef): HeldTitle {
    const key = keyOf(artifact);
    const existing = this.held.get(key);
    if (existing !== undefined) return existing;
    const title: HeldTitle = {
      // The ids alone: a caller's object can hold a person's name as well.
      artifact: { epicId: artifact.epicId, artifactId: artifact.artifactId },
      drawnBy: new Set(),
      answer: null,
      read: null,
      readAgainAt: 0,
      failed: false,
    };
    this.held.set(key, title);
    return title;
  }

  private forget(titles: readonly HeldTitle[]): void {
    for (const title of titles) {
      title.answer = null;
      title.read = null;
      title.readAgainAt = 0;
      title.failed = false;
      notify(title);
    }
  }

  /** Wakes at the next read or the next title's end, whichever is first. */
  private schedule(): void {
    let next = Infinity;
    for (const [key, title] of this.held) {
      const { drawnBy, answer, read } = title;
      if (drawnBy.size === 0 && answer === null && read === null) {
        this.held.delete(key);
        continue;
      }
      if (answer !== null) {
        next = Math.min(next, answer.sentAt + ARTIFACT_TITLE_SHOWN_MS);
      }
      if (drawnBy.size > 0 && this.request !== null) {
        next = Math.min(next, title.readAgainAt);
      }
    }
    const now = Date.now();
    const at = Math.max(next, now + BATCH_WINDOW_MS);
    if (this.timer !== null && this.timer.at <= at) return;
    if (this.timer !== null) window.clearTimeout(this.timer.id);
    this.timer =
      next === Infinity
        ? null
        : { id: window.setTimeout(() => this.wake(), at - now), at };
  }

  private wake(): void {
    this.timer = null;
    const now = Date.now();
    const drawn = [...this.held.values()].filter(
      ({ drawnBy }) => drawnBy.size > 0,
    );
    for (const title of this.held.values()) {
      if (
        title.answer !== null &&
        !isWithinItsMinute(title.answer.sentAt, now)
      ) {
        title.answer = null;
        notify(title);
      }
    }
    const due = drawn.filter(({ readAgainAt }) => readAgainAt <= now);
    // A repeated read takes the others along, so that titles first drawn at
    // different times share a call from then on.
    const titles = due.some(({ readAgainAt }) => readAgainAt > 0) ? drawn : due;
    if (this.request !== null) {
      for (
        let start = 0;
        start < titles.length;
        start += GET_ARTIFACT_TITLES_MAX
      ) {
        void this.readTitles(
          titles.slice(start, start + GET_ARTIFACT_TITLES_MAX),
          this.request,
        );
      }
    }
    this.schedule();
  }

  private async readTitles(
    titles: readonly HeldTitle[],
    request: RequestArtifactTitles,
  ): Promise<void> {
    const read = {};
    const sentAt = Date.now();
    for (const title of titles) {
      title.read = read;
      title.readAgainAt = sentAt + ARTIFACT_TITLE_REREAD_MS;
    }
    const { answers, mayRetry } = await answersOf(titles, request);
    for (const title of titles) {
      if (title.read !== read) continue;
      title.read = null;
      const answered = answers.get(keyOf(title.artifact));
      if (answered === undefined) {
        if (!title.failed && mayRetry) {
          title.readAgainAt = Date.now() + ARTIFACT_TITLE_RETRY_MS;
        }
        title.failed = true;
        continue;
      }
      title.answer = { title: answered, sentAt };
      title.failed = false;
      notify(title);
    }
    this.schedule();
  }
}

function notify(title: HeldTitle): void {
  for (const onChange of [...title.drawnBy]) onChange();
}

async function answersOf(
  titles: readonly HeldTitle[],
  request: RequestArtifactTitles,
): Promise<{
  readonly answers: ReadonlyMap<string, string | null>;
  readonly mayRetry: boolean;
}> {
  try {
    const answered = await request(titles.map(({ artifact }) => artifact));
    return {
      answers: new Map(
        answered.titles.map((answer) => [keyOf(answer), answer.title]),
      ),
      mayRetry: true,
    };
  } catch (error) {
    if (titles.some(({ failed }) => !failed)) {
      appLogger.warn("[notifications] artifact titles were not read", {
        code: error instanceof HostRpcError ? error.code : null,
      });
    }
    return { answers: new Map(), mayRetry: lastingHostRefusal(error) === null };
  }
}

/** This window's titles: the notification list and the toasts share them. */
export const artifactTitles = new ArtifactTitles();
