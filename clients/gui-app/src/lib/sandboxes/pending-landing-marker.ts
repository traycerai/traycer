import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { landingDraftIntroSchema } from "@traycer-clients/shared/landing-draft-intro";
import { jsonValuesEqual } from "@/lib/json-values-equal";

/** A returned marker must remain visible to the account that owns the pending send. */
export function pendingLandingIntroAdmitted(
  intro: unknown,
  accountId: string,
): boolean {
  if (intro === undefined) return true;
  const parsed = landingDraftIntroSchema.safeParse(intro);
  return (
    parsed.success &&
    (parsed.data.accountId === null || parsed.data.accountId === accountId) &&
    jsonValuesEqual(parsed.data, intro)
  );
}

/** An intro must survive under the device-only wrapper without normalization loss. */
export function pendingLandingMarkerMatch(
  pending: Readonly<Record<string, unknown>>,
  content: unknown,
  deviceOnly: unknown,
  accountId: string,
): boolean {
  if (!Object.hasOwn(pending, "intro"))
    return content !== null && deviceOnly === undefined;
  if (!pendingLandingIntroAdmitted(pending.intro, accountId)) return false;
  if (
    content !== null ||
    !isFieldRecord(deviceOnly) ||
    Object.keys(deviceOnly).length !== 2 ||
    !Object.hasOwn(deviceOnly, "content") ||
    !Object.hasOwn(deviceOnly, "intro")
  )
    return false;
  return jsonValuesEqual(deviceOnly.intro, pending.intro);
}
