import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** One transferred sign-in, including the provider's own document. */
export const PROFILE_SYNC_MAX_CREDENTIAL_BYTES = 256 * 1024;

export const profileSyncProviderSchema = lazySchema(() =>
  z.enum(["claude", "codex", "grok", "antigravity"]),
);
export type ProfileSyncProvider = z.infer<typeof profileSyncProviderSchema>;

export const profileSyncStatusSchema = lazySchema(() =>
  z.enum([
    "synced",
    "syncing",
    "sign-in-needed",
    "device-offline",
    "update-needed",
    "cannot-sync",
  ]),
);
export type ProfileSyncStatus = z.infer<typeof profileSyncStatusSchema>;

/** A closed set of words; the app owns the sentence each one renders. */
export const profileSyncReasonSchema = lazySchema(() =>
  z.enum([
    "provider-not-installed",
    "provider-disabled",
    "unsupported-sign-in",
    "keychain-store",
    "keychain-locked",
    "account-changed",
    "account-mismatch",
    "account-unknown",
    "destination-refused",
    "transfer-failed",
    /** The profile was removed on the other device; an explicit sync adds it
     * again. */
    "removed-on-device",
  ]),
);
export type ProfileSyncReason = z.infer<typeof profileSyncReasonSchema>;

/** The provider's own document travels unchanged, so a field a CLI adds later
 * survives without a host release. The hosts read only the fields they need
 * from it and never log it. */
const providerDocumentSchema = lazySchema(() =>
  z.record(z.string(), z.unknown()),
);

export const profileSyncCredentialSchema = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("claude-oauth"),
        /** The `claudeAiOauth` object only; MCP sign-ins never travel. */
        document: providerDocumentSchema,
        /** The `oauthAccount` block of the profile's `.claude.json`, which is
         * where the CLI keeps who the sign-in belongs to. `null` when the
         * source has none yet. */
        account: providerDocumentSchema.nullable(),
      }),
      z.strictObject({
        kind: z.literal("claude-api-key"),
        apiKey: z.string().min(1).max(PROFILE_SYNC_MAX_CREDENTIAL_BYTES),
      }),
      z.strictObject({
        kind: z.literal("codex-auth-file"),
        document: providerDocumentSchema,
      }),
      z.strictObject({
        kind: z.literal("grok-api-key"),
        apiKey: z.string().min(1).max(PROFILE_SYNC_MAX_CREDENTIAL_BYTES),
      }),
      z.strictObject({
        kind: z.literal("grok-auth-file"),
        document: providerDocumentSchema,
      }),
      z.strictObject({
        kind: z.literal("antigravity-oauth"),
        document: providerDocumentSchema,
      }),
      z.strictObject({
        kind: z.literal("antigravity-api-key"),
        apiKey: z.string().min(1).max(PROFILE_SYNC_MAX_CREDENTIAL_BYTES),
      }),
    ])
    .refine(
      (value) =>
        new TextEncoder().encode(JSON.stringify(value)).byteLength <=
        PROFILE_SYNC_MAX_CREDENTIAL_BYTES,
      { message: "Sign-in exceeds byte limit" },
    ),
);
export type ProfileSyncCredential = z.infer<typeof profileSyncCredentialSchema>;
