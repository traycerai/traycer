import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";

type VideoMarkFrame = Extract<
  BrowserScreencastServerFrame,
  { kind: "videoMark" }
>;

/**
 * How a viewer tells the first picture of the current page:
 * - `counted`: by its own counters. The host names no picture, or cannot name
 *   this one, or its mark did not help in time.
 * - `owed`: the host should name it. No picture counts until then.
 * - `named`: this picture, or a later one.
 */
export type PagePicture =
  | { readonly by: "counted" }
  | { readonly by: "owed" }
  | { readonly by: "named"; readonly rtpTimestamp: number };

/** No host names pictures here: the viewer counts. */
export const COUNTED_PAGE_PICTURE: PagePicture = { by: "counted" };
const OWED: PagePicture = { by: "owed" };

/** How long a covered page waits for a host that sends no mark. */
export const MARK_SILENCE_MS = 2_000;
/**
 * How long a page stays covered for marks at all. A named picture can still be
 * on its way to a slow phone, so this is longer than the wait for the mark.
 */
export const MARK_COVER_MS = 5_000;

/** Whether `rtpTimestamp` is `from` or later. The 32-bit counter wraps. */
export function isPictureFrom(rtpTimestamp: number, from: number): boolean {
  return (rtpTimestamp - from) >>> 0 < 2 ** 31;
}

export interface VideoPageMarks {
  readonly note: (mark: VideoMarkFrame) => void;
  /** Marks of epochs before this one can no longer be asked for. */
  readonly enterEpoch: (epoch: number) => void;
  readonly pagePicture: () => PagePicture;
  /**
   * Whether a visible picture is covered only because of the marks. The waits
   * run from the first `true` to the next `false`: a new epoch in between does
   * not start them again, or a page with many epochs would never get out.
   */
  readonly noteHeld: (held: boolean) => void;
  /** The transport that numbered the epochs and rounds is gone. */
  readonly reset: () => void;
}

/** The host's `videoMark` frames of one subscription. */
export function createVideoPageMarks(options: {
  readonly hostNamesPictures: () => boolean;
  readonly current: () => {
    readonly epoch: number | null;
    readonly negotiationId: number | null;
  };
  /** The marks did not help in time: the current page is counted now. */
  readonly onGivenUp: () => void;
}): VideoPageMarks {
  // A mark can arrive before its epoch does, so it is kept by epoch.
  const marks = new Map<number, VideoMarkFrame>();
  // The round and epoch counted without a mark. Its later epochs are counted
  // too if the host has sent no mark at all in this round. One that has may
  // only be late, as with a page that paints seconds after its commit.
  let givenUp: {
    readonly epoch: number;
    readonly negotiationId: number;
  } | null = null;
  let spokenRound: number | null = null;
  let silence: number | null = null;
  let cover: number | null = null;

  const endSilence = (): void => {
    if (silence !== null) window.clearTimeout(silence);
    silence = null;
  };
  const endWaits = (): void => {
    endSilence();
    if (cover !== null) window.clearTimeout(cover);
    cover = null;
  };

  const giveUp = (): void => {
    endWaits();
    const { epoch, negotiationId } = options.current();
    if (epoch === null || negotiationId === null) return;
    givenUp = { epoch, negotiationId };
    options.onGivenUp();
  };

  const pagePicture = (): PagePicture => {
    const { epoch, negotiationId } = options.current();
    if (
      !options.hostNamesPictures() ||
      epoch === null ||
      negotiationId === null
    )
      return COUNTED_PAGE_PICTURE;
    if (givenUp?.epoch === epoch && givenUp.negotiationId === negotiationId)
      return COUNTED_PAGE_PICTURE;
    const mark = marks.get(epoch);
    if (mark === undefined || mark.negotiationId !== negotiationId) return OWED;
    return mark.rtpTimestamp === null
      ? COUNTED_PAGE_PICTURE
      : { by: "named", rtpTimestamp: mark.rtpTimestamp };
  };

  return {
    note: (mark) => {
      const known = marks.get(mark.epoch);
      if (known !== undefined && known.negotiationId > mark.negotiationId)
        return;
      marks.set(mark.epoch, mark);
      spokenRound = Math.max(spokenRound ?? 0, mark.negotiationId);
      endSilence();
    },
    enterEpoch: (epoch) => {
      for (const known of marks.keys()) if (known < epoch) marks.delete(known);
      if (givenUp !== null && givenUp.epoch !== epoch)
        givenUp =
          givenUp.negotiationId === spokenRound ? null : { ...givenUp, epoch };
    },
    pagePicture,
    noteHeld: (held) => {
      if (!held) {
        endWaits();
        return;
      }
      cover ??= window.setTimeout(giveUp, MARK_COVER_MS);
      if (pagePicture().by !== "owed") endSilence();
      else silence ??= window.setTimeout(giveUp, MARK_SILENCE_MS);
    },
    reset: () => {
      endWaits();
      marks.clear();
      givenUp = null;
      spokenRound = null;
    },
  };
}
