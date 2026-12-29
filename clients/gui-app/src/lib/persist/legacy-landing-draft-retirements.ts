import { sentLandingSchema } from "@traycer-clients/shared/landing-send-operations";
import { z } from "zod";
import { persistKey, STORE_KEYS } from "./keys";

export const landingDraftRetirementPrefix = `${persistKey(STORE_KEYS.landingDraftRetirement)}:`;

const retirementSchema = z.object({
  sentLanding: sentLandingSchema.optional(),
  hostId: z.string().nullable(),
  pendingDelete: z.boolean(),
  ownerResolved: z.boolean(),
  retract: z.boolean().default(false),
  confirmedAt: z.number().optional(),
});

export type LegacyLandingDraftRetirement = z.infer<typeof retirementSchema>;

export function landingDraftRetirementKey(draftId: string): string {
  return landingDraftRetirementPrefix + encodeURIComponent(draftId);
}

export function readStoredLandingDraftRetirement(
  draftId: string,
): LegacyLandingDraftRetirement | undefined {
  return readLandingRetirementAt(landingDraftRetirementKey(draftId));
}

export function readLandingRetirementAt(
  key: string,
): LegacyLandingDraftRetirement | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return undefined;
    const parsed = retirementSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function storedLandingDraftRetirementIds(): readonly string[] {
  return retirementIdsUnder(landingDraftRetirementPrefix);
}

export function retirementIdsUnder(prefix: string): readonly string[] {
  const ids: string[] = [];
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (!id.includes(":")) ids.push(decodeURIComponent(id));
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
