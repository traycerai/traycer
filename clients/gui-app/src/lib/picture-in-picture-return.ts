// Shared with the standalone sandbox loader bundle (`sandbox-document.ts`
// reads the settle time): keep this module free of imports.

/**
 * How long after a video leaves its floating picture-in-picture window its
 * play state is read. The window's Close button pauses the video, and that
 * pause lands just after the leave, so an earlier read takes Close for a
 * return to the video.
 */
export const PICTURE_IN_PICTURE_SETTLE_MS = 300;

/**
 * Chromium floats one video at a time. A video that takes the window makes
 * the one in it leave while it still plays, and that leave is no request to
 * go back to the old video: the reader is watching the new one.
 */
let lastEnteredAt = Number.NEGATIVE_INFINITY;

export function notePictureInPictureEntered(): void {
  lastEnteredAt = performance.now();
}

/** Whether another video took the floating window while a leave settled. */
export function pictureInPictureTakenOver(): boolean {
  return performance.now() - lastEnteredAt < 2 * PICTURE_IN_PICTURE_SETTLE_MS;
}
