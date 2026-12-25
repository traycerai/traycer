import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createVideoPageMarks,
  isPictureFrom,
  MARK_SILENCE_MS,
} from "@/lib/browser-view/sessions/video-page-marks";

function mark(
  epoch: number,
  negotiationId: number,
  rtpTimestamp: number | null,
) {
  return {
    kind: "videoMark",
    hasBinaryPayload: false,
    epoch,
    negotiationId,
    rtpTimestamp,
  } as const;
}

/** The marks of one subscription, and the page its viewer is on. */
function marksFor(hostNamesPictures: boolean) {
  const page = { epoch: 10, negotiationId: 1 };
  const marks = createVideoPageMarks({
    hostNamesPictures: () => hostNamesPictures,
    current: () => page,
    onGivenUp: () => undefined,
  });
  return { marks, page };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createVideoPageMarks", () => {
  it("keeps a mark that arrives before its epoch", () => {
    const { marks, page } = marksFor(true);
    page.epoch = 9;
    marks.note(mark(10, 1, 500));
    marks.enterEpoch(9);
    expect(marks.pagePicture()).toEqual({ by: "owed" });
    page.epoch = 10;
    marks.enterEpoch(10);

    expect(marks.pagePicture()).toEqual({ by: "named", rtpTimestamp: 500 });
  });

  it("owes the mark of a round other than the one that answered", () => {
    const { marks, page } = marksFor(true);

    marks.note(mark(10, 1, 500));
    page.negotiationId = 2;

    expect(marks.pagePicture()).toEqual({ by: "owed" });
  });

  it("keeps the newer round's mark when an older round's arrives late", () => {
    const { marks, page } = marksFor(true);
    page.negotiationId = 2;
    marks.note(mark(10, 2, 700));

    marks.note(mark(10, 1, 500));

    expect(marks.pagePicture()).toEqual({ by: "named", rtpTimestamp: 700 });
  });

  it("counts where the host could not name the picture", () => {
    const { marks } = marksFor(true);

    marks.note(mark(10, 1, null));

    expect(marks.pagePicture()).toEqual({ by: "counted" });
  });

  it("counts while the host names no pictures", () => {
    const { marks } = marksFor(false);

    expect(marks.pagePicture()).toEqual({ by: "counted" });
  });

  it("forgets its marks with the transport that numbered them", () => {
    const { marks } = marksFor(true);
    marks.note(mark(10, 1, 500));

    marks.reset();

    expect(marks.pagePicture()).toEqual({ by: "owed" });
  });

  it("waits for a mark again in the round after one it gave up on", () => {
    vi.useFakeTimers();
    const { marks, page } = marksFor(true);
    marks.noteHeld(true);
    vi.advanceTimersByTime(MARK_SILENCE_MS);
    expect(marks.pagePicture()).toEqual({ by: "counted" });

    page.negotiationId = 2;

    expect(marks.pagePicture()).toEqual({ by: "owed" });
  });
});

describe("isPictureFrom", () => {
  it.each([
    { picture: "the named one", rtpTimestamp: 500, from: 500, isFrom: true },
    { picture: "a later one", rtpTimestamp: 501, from: 500, isFrom: true },
    { picture: "an earlier one", rtpTimestamp: 499, from: 500, isFrom: false },
    {
      picture: "a later one past the wrap",
      rtpTimestamp: 5,
      from: 0xffff_fff0,
      isFrom: true,
    },
    {
      picture: "an earlier one before the wrap",
      rtpTimestamp: 0xffff_fff0,
      from: 5,
      isFrom: false,
    },
  ])("answers $isFrom for $picture", ({ rtpTimestamp, from, isFrom }) => {
    expect(isPictureFrom(rtpTimestamp, from)).toBe(isFrom);
  });
});
