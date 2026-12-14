/**
 * The account label for ONE recorded profile snapshot.
 *
 * Takes the structural pair rather than `ChatSessionAnchor` because there are
 * now two carriers of the same recorded fact - a session anchor's
 * `profileId`/`labelSnapshot`, and an assistant row's own `turnProfile` - and
 * they must render identically. A second copy of these three lines is how the
 * two start disagreeing about what a tombstoned profile reads as.
 */
export function profileLabelFromSnapshot(snapshot: {
  readonly profileId: string | null;
  readonly labelSnapshot: string | null;
}): string {
  if (snapshot.labelSnapshot !== null) {
    return snapshot.labelSnapshot;
  }
  return snapshot.profileId === null ? "Terminal account" : "profile";
}
