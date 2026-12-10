import { z } from "zod";
import { persistKey, scopedPersistKey, STORE_KEYS } from "./keys";

export const landingDraftRetirementPrefix = `${persistKey(STORE_KEYS.landingDraftRetirement)}:`;

const retirementSchema = z.object({
  hostId: z.string().nullable(),
  pendingDelete: z.boolean(),
  ownerResolved: z.boolean(),
  retract: z.boolean().default(false),
  confirmedAt: z.number().optional(),
  editAccount: z.string().optional(),
});

export type LegacyLandingDraftRetirement = z.infer<typeof retirementSchema>;

export function landingDraftRetirementKey(draftId: string): string {
  return scopedPersistKey(
    STORE_KEYS.landingDraftRetirement,
    encodeURIComponent(draftId),
  );
}

export function readStoredLandingDraftRetirement(
  draftId: string,
): LegacyLandingDraftRetirement | undefined {
  try {
    const raw = window.localStorage.getItem(landingDraftRetirementKey(draftId));
    if (raw === null) return undefined;
    const parsed = retirementSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function storedLandingDraftRetirementIds(): readonly string[] {
  const ids: string[] = [];
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(landingDraftRetirementPrefix)) continue;
      ids.push(
        decodeURIComponent(key.slice(landingDraftRetirementPrefix.length)),
      );
    }
  } catch {
    // Receipts already read can still be offered.
  }
  return ids;
}

export function forgetStoredLandingDraftRetirement(draftId: string): void {
  try {
    window.localStorage.removeItem(landingDraftRetirementKey(draftId));
  } catch {
    // Main can acknowledge the receipt again when Chromium is writable.
  }
}
