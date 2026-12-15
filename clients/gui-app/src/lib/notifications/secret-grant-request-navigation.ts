import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

/**
 * Epic id the UI may navigate to for a grant request row, when the payload or
 * authenticated detail names one. Never inferred from destinations or secret names.
 */
export function verifiedSecretGrantRequestEpicId(
  row: MergedNotificationRow,
): string | null {
  const payload = row.payload;
  if (payload !== null) {
    if (payload.kind === "epic") {
      return payload.epicId;
    }
    if (
      (payload.kind === "chat" ||
        payload.kind === "approval" ||
        payload.kind === "interview" ||
        payload.kind === "feedbackDraft") &&
      payload.epicId !== undefined
    ) {
      return payload.epicId;
    }
  }
  const secrets = row.secrets ?? null;
  if (secrets === null) {
    return null;
  }
  const epicId = secrets.epicId ?? null;
  if (epicId === null || epicId.length === 0) {
    return null;
  }
  return epicId;
}
