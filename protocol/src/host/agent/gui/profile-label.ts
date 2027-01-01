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
 * Session anchors and turnProfile snapshots must render the same label,
 * including for a deleted profile.
 */
export function profileLabelFromSnapshot(snapshot: {
  readonly profileId: string | null;
  readonly labelSnapshot: string | null;
}): string {
  return snapshot.profileId === null
    ? localSignInLabel(snapshot.labelSnapshot)
    : (snapshot.labelSnapshot ?? "profile");
}
