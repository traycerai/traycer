export const LOCAL_SIGN_IN_LABEL = "Local sign-in";

/** Older hosts may still send the previous default for a local sign-in. */
export function localSignInLabel(label: string | null): string {
  return label === null || label === "Terminal account"
    ? LOCAL_SIGN_IN_LABEL
    : label;
}

export function localSignInOnComputer(computerName: string | null): string {
  return `${LOCAL_SIGN_IN_LABEL} on ${computerName ?? "this computer"}`;
}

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
  return snapshot.profileId === null
    ? localSignInLabel(snapshot.labelSnapshot)
    : (snapshot.labelSnapshot ?? "profile");
}
