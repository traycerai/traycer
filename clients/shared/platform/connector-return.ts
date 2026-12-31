import { stringify } from "uuid";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  connectorReturnAttemptIdSchema,
  connectorReturnPrepareBodySchema,
  connectorReturnProviderSchema,
  connectorReturnSelectionSchema,
  connectorReturnStartBodySchema,
} from "@traycer/protocol/environment/connector-returns";

export const connectorAttemptScopeSchema = lazySchema(() =>
  z.strictObject({ userId: z.string().min(1), familyId: z.string().min(1) }),
);
export type ConnectorAttemptScope = z.infer<typeof connectorAttemptScopeSchema>;

// A restart needs the selection and private verifier for status readback.
// Launch destinations, browser receipts and manually entered codes never persist.
export const connectorAttemptRecordSchema = lazySchema(() =>
  connectorReturnStartBodySchema.extend({
    environmentId: z.string().min(1),
    provider: connectorReturnProviderSchema,
    selection: connectorReturnSelectionSchema,
    phaseId: z.uuid().nullable(),
    expiresAtMs: z.number().int().positive(),
    copies: z.number().int().nonnegative(),
  }),
);
export type ConnectorAttemptRecord = z.infer<
  typeof connectorAttemptRecordSchema
>;

export interface ConnectorReturnStore {
  save(
    scope: ConnectorAttemptScope,
    record: ConnectorAttemptRecord,
  ): Promise<void>;
  remove(scope: ConnectorAttemptScope, attemptId: string): Promise<void>;
  /** Only attempts belonging to this sign-in and this window. */
  restore(
    scope: ConnectorAttemptScope,
  ): Promise<readonly ConnectorAttemptRecord[]>;
}

export interface ConnectorReturnDelivery {
  readonly attemptId: string;
  /** Null when the page asks for a new attempt, which proves nothing. */
  readonly receipt: string | null;
}

export function parseConnectorReturn(
  url: string,
  scheme: string | null,
): ConnectorReturnDelivery | null {
  // Compare the original bytes. URL parsing would silently normalize dot
  // segments, whitespace and other spellings the handoff never emits.
  if (
    scheme === null ||
    !connectorReturnPrepareBodySchema.shape.scheme.safeParse(scheme).success
  ) {
    return null;
  }
  const again = `${scheme}://connector/retry#`;
  if (url.startsWith(again)) {
    const attemptId = url.slice(again.length);
    return connectorReturnAttemptIdSchema.safeParse(attemptId).success
      ? { attemptId, receipt: null }
      : null;
  }
  const prefix = `${scheme}://connector/return#`;
  if (url.length !== prefix.length + 64 || !url.startsWith(prefix)) return null;
  const fragment = url.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{64}$/.test(fragment)) return null;

  // The UUID and receipt share a base64 quantum at byte 16. Split only
  // after decoding the complete 48-byte value.
  const bytes = atob(fragment.replace(/-/g, "+").replace(/_/g, "/"));
  if (
    (bytes.charCodeAt(6) & 0xf0) !== 0x40 ||
    (bytes.charCodeAt(8) & 0xc0) !== 0x80
  ) {
    return null;
  }
  return {
    attemptId: stringify(
      Uint8Array.from(bytes.slice(0, 16), (c) => c.charCodeAt(0)),
    ),
    receipt: btoa(bytes.slice(16))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .slice(0, -1),
  };
}
