import type {
  ArtifactManifestEntry,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import type { CanvasImageState } from "@/lib/sandbox/canvas-bridge";
import { ARTIFACT_OBJECT_SPAN_BYTES } from "@traycer-clients/shared/platform/sandbox-artifacts";
import {
  IMAGE_LOADING,
  IMAGE_UNAVAILABLE,
  REFUSALS_AFTER_A_BREAK,
  REFUSALS_BEFORE_UNAVAILABLE,
  readImageSpan,
  readImageUntilThere,
  UNAVAILABLE_RETRY_MS,
  waitForImageRetry,
} from "./canvas-image-reads";

/** A board's page can ask for any number of files. */
const MAX_IMAGES = 64;
/** A file that is there and still fails is not loaded over and over. */
const LOADS_BEFORE_UNAVAILABLE = 2;

interface FailedImage {
  /** Null when the saved canvas has no such file. */
  readonly entry: ArtifactManifestEntry | null;
  words: string;
  loads: number;
  /** How many refusals in a row make the picture unavailable. */
  refusals: number;
  /** Null once the page was told to load the picture again. */
  asking: AbortController | null;
}

/**
 * The pictures one board could not get. Each file is asked for by the rule of
 * an image note. The page shows the words meanwhile, and loads the picture
 * again once it is there.
 */
export class BoardImages {
  private readonly images = new Map<string, FailedImage>();
  private waitingText = IMAGE_LOADING;

  constructor(
    private readonly readSpan: ArtifactReadSpan,
    private readonly show: (images: readonly CanvasImageState[]) => void,
  ) {}

  /** The board's own file server could not deliver this file. */
  failed(src: string, entry: ArtifactManifestEntry | null): void {
    if (entry !== null && !entry.mediaType.startsWith("image/")) return;
    const known = this.images.get(src);
    if (known !== undefined && known.asking !== null) return;
    if (known === undefined && !this.makeRoomFor(entry)) return;
    const loads = known?.loads ?? 0;
    const words =
      loads < LOADS_BEFORE_UNAVAILABLE ? this.waitingText : IMAGE_UNAVAILABLE;
    const refusals = known?.refusals ?? REFUSALS_BEFORE_UNAVAILABLE;
    const image: FailedImage = {
      entry,
      words,
      loads,
      refusals,
      asking: null,
    };
    this.images.set(src, image);
    this.show([{ src, words, isThere: false }]);
    this.ask(src, image);
  }

  /**
   * A page hears nothing until it has loaded. It is told everything then, also
   * to load again what has arrived meanwhile.
   */
  showAll(): void {
    if (this.images.size === 0) return;
    this.show(
      Array.from(this.images, ([src, { asking, words }]) => ({
        src,
        words: asking === null ? IMAGE_UNAVAILABLE : words,
        isThere: asking === null,
      })),
    );
  }

  setWaitingText(text: string): void {
    if (text === this.waitingText) return;
    this.waitingText = text;
    for (const [src, image] of this.images) {
      const isAnswered = image.words === IMAGE_UNAVAILABLE;
      if (image.asking === null || (isAnswered && image.entry === null))
        continue;
      if (!isAnswered) image.words = text;
      image.asking.abort();
      this.ask(src, image);
      this.show([{ src, words: image.words, isThere: false }]);
    }
  }

  /**
   * Asks again for each picture, also for one the page was told to load: its
   * load may have failed with the connection, without the board hearing of it.
   */
  connectionReturned(): void {
    for (const [src, image] of this.images) {
      // The saved canvas has no such file, so no computer is asked.
      if (image.entry === null) continue;
      const isAsking = image.asking !== null;
      image.asking?.abort();
      image.loads = 0;
      image.refusals = REFUSALS_AFTER_A_BREAK;
      image.words = this.waitingText;
      this.ask(src, image);
      if (isAsking) this.show([{ src, words: image.words, isThere: false }]);
    }
  }

  dispose(): void {
    for (const { asking } of this.images.values()) asking?.abort();
    this.images.clear();
  }

  /**
   * A missing script or font has no entry either, so nothing says that it is no
   * picture. Its place goes to a file that the canvas does have.
   */
  private makeRoomFor(entry: ArtifactManifestEntry | null): boolean {
    if (this.images.size < MAX_IMAGES) return true;
    if (entry === null) return false;
    for (const [src, image] of this.images) {
      if (image.entry !== null) continue;
      image.asking?.abort();
      this.images.delete(src);
      this.show([{ src, words: IMAGE_UNAVAILABLE, isThere: false }]);
      return true;
    }
    return false;
  }

  private ask(src: string, image: FailedImage): void {
    const asking = new AbortController();
    image.asking = asking;
    void this.untilThere(src, image, asking.signal).then(
      (isThere) => {
        if (!isThere || asking.signal.aborted) return;
        image.asking = null;
        image.loads += 1;
        this.show([{ src, words: IMAGE_UNAVAILABLE, isThere: true }]);
      },
      // Only an abort ends the reads without a word.
      () => undefined,
    );
  }

  private async untilThere(
    src: string,
    image: FailedImage,
    signal: AbortSignal,
  ): Promise<boolean> {
    const { entry } = image;
    if (image.loads >= LOADS_BEFORE_UNAVAILABLE)
      await waitForImageRetry(UNAVAILABLE_RETRY_MS, signal);
    // The computer hands out a file only whole, so its first bytes will do.
    const first = await readImageUntilThere(
      async () =>
        entry === null || entry.byteLength === 0
          ? "refused"
          : readImageSpan(
              () =>
                this.readSpan(
                  entry.sha256,
                  0,
                  Math.min(ARTIFACT_OBJECT_SPAN_BYTES, entry.byteLength),
                  signal,
                ),
              signal,
            ),
      entry !== null,
      signal,
      {
        after: image.refusals,
        say: () => {
          if (image.words === IMAGE_UNAVAILABLE) return;
          image.words = IMAGE_UNAVAILABLE;
          this.show([{ src, words: IMAGE_UNAVAILABLE, isThere: false }]);
        },
      },
    );
    return first !== null;
  }
}
