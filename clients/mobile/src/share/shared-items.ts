import { accountContextSchema } from "@traycer/protocol/common/schemas";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";
import type { ShareChoices } from "@traycer-clients/shared/platform/runner-host";
import { z } from "zod";

/**
 * The keychain items the iOS app and its share extension both read. The names
 * are also listed in `ios/App/Shared/SharedKeychain.swift`.
 */
export const SHARED_CREDENTIALS_KEY = "credentials";
export const SHARED_ROTATION_CODE_KEY = "rotation-code";
export const SHARED_CONTEXT_KEY = "context";

/**
 * What the person chose in the app that a share follows. Another account's
 * (`userId`) are not read.
 */
export interface SharedContext extends ShareChoices {
  readonly version: 1;
}

const sharedContextSchema: z.ZodType<SharedContext> = z.object({
  version: z.literal(1),
  userId: z.string().min(1),
  tracyEnabled: z.boolean(),
  accountContext: accountContextSchema,
  tracySettings: z.object({
    byHostId: z.record(z.string(), chatRunSettingsSchema),
    other: chatRunSettingsSchema.nullable(),
  }),
});

export function parseSharedContext(raw: string | null): SharedContext | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const context = sharedContextSchema.safeParse(parsed);
  return context.success ? context.data : null;
}
