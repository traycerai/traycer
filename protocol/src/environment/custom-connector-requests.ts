import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * What a custom connector's form sends to authn and reads back, beside the
 * fields `mcp-servers` already takes. The app, the dashboard and authn share
 * this file, so it holds no form state and no words.
 */

/** How a connector signs in. Its extra headers go with any of the three. */
export const customConnectorSignInSchema = lazySchema(() =>
  z.enum(["browser", "key", "none"]),
);
export type CustomConnectorSignIn = z.infer<typeof customConnectorSignInSchema>;

/** A name every harness takes for a server: Claude Code and Codex take no other. */
const SERVER_KEY = /^[A-Za-z0-9_-]+$/;

/**
 * The key of a custom connector's `mcp_server` setting, which hosts give each
 * harness as the server's name. A name that is a key already is its own; any
 * other has each run of other characters made one `-`. A name with nothing of
 * a key in it gets one that is always the same for that name.
 */
export function connectorKey(name: string): string {
  if (SERVER_KEY.test(name)) return name;
  const key = name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (key !== "") return key;
  // FNV-1a, so the key needs no crypto and reads the same everywhere.
  let hash = 0x811c9dc5;
  for (const char of name) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `connector-${hash.toString(36)}`;
}

/** Whether an `mcp_server` key names this connector, as released apps or this rule wrote it. */
export function isConnectorKey(key: string, name: string): boolean {
  return key === name || key === connectorKey(name);
}

/** A header's name, unless the transport or MCP itself sets that header. */
const CUSTOM_HEADER_NAME =
  /^(?!(?:accept|accept-encoding|connection|content-length|content-type|cookie|expect|host|keep-alive|last-event-id|mcp-.*|origin|proxy-.*|referer|te|trailer|transfer-encoding|upgrade|user-agent|x-mcp-tools)$)[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/i;

/** Whether a person may send this header with their connector. */
export function isCustomHeaderName(name: string): boolean {
  return CUSTOM_HEADER_NAME.test(name);
}

export const customHeaderNameSchema = lazySchema(() =>
  z.string().regex(CUSTOM_HEADER_NAME),
);

const headerValues = lazySchema(() =>
  z.record(customHeaderNameSchema, z.string().min(1).max(8192)),
);

/**
 * `keyHeader` on a create or a patch: the header that carries the key. Null,
 * or left out beside a key, is today's behaviour: `Authorization: Bearer`, or
 * `x-goog-api-key` for a Google API address. `Authorization` keeps the
 * `Bearer` scheme; any other header carries the key alone.
 */
export const customConnectorKeyHeaderSchema = lazySchema(() =>
  customHeaderNameSchema.nullable(),
);

/**
 * `customHeaderChanges` on a patch. `rename` moves a saved value to another
 * name, because the form never holds the value. The key's own header is not
 * one of these: only `keyHeader` names it.
 *
 * `remove` and every `from` name the headers as they were saved, whatever else
 * the patch changes. First each header in `remove` goes, then all renames
 * happen at once, so two headers may swap names or one may take a removed
 * one's name. `set` comes last: its names are the new ones, and a value in it
 * takes the place of the header of that name. Names compare without case.
 */
export const customHeaderChangesSchema = lazySchema(() =>
  z.strictObject({
    set: headerValues,
    remove: z.array(z.string().min(1).max(256)),
    rename: z
      .array(
        z.strictObject({
          from: z.string().min(1).max(256),
          to: customHeaderNameSchema,
        }),
      )
      .optional(),
  }),
);
export type CustomHeaderChanges = z.infer<typeof customHeaderChangesSchema>;

/**
 * The credential part of a patch from this form. `signIn` marks it: with it,
 * the connector ends with that sign-in and keeps every saved value the patch
 * does not name, so `key` without `pat` or `patSecretId` keeps the saved key.
 * `browser` and `none` drop the key and keep the headers. Without `signIn`, a
 * patch means what it means from a released client.
 */
export const customConnectorCredentialPatchSchema = lazySchema(() =>
  z
    .strictObject({
      signIn: customConnectorSignInSchema,
      keyHeader: customConnectorKeyHeaderSchema.optional(),
      pat: z.string().min(1).max(4096).optional(),
      patSecretId: z.uuid().optional(),
      customHeaderChanges: customHeaderChangesSchema.optional(),
    })
    .refine(
      ({ signIn, keyHeader, pat, patSecretId }) =>
        signIn === "key"
          ? pat === undefined || patSecretId === undefined
          : keyHeader === undefined &&
            pat === undefined &&
            patSecretId === undefined,
      "a key goes with the key sign-in, typed or saved, not both",
    ),
);
export type CustomConnectorCredentialPatch = z.infer<
  typeof customConnectorCredentialPatchSchema
>;

/**
 * `GET …/mcp-servers/:id/sign-in`: what the form shows of a saved connector.
 * Names only, never a value.
 */
export const customConnectorSignInAnswerSchema = lazySchema(() =>
  z.strictObject({
    signIn: customConnectorSignInSchema,
    /** Null for the default header, and without a key. */
    keyHeader: z.string().min(1).nullable(),
    /**
     * The key. `owned` is one typed into the form, not a saved secret. Null
     * beside `signIn: "key"` is a key that is still in the connector's own row:
     * a patch keeps it as it keeps any other, but no check can try it.
     */
    secret: z
      .strictObject({
        id: z.uuid(),
        name: z.string().min(1),
        owned: z.boolean(),
      })
      .nullable(),
    /** The extra headers, without the key's own. */
    headerNames: z.array(z.string().min(1)),
  }),
);
export type CustomConnectorSignInAnswer = z.infer<
  typeof customConnectorSignInAnswerSchema
>;
export const customConnectorSignInAnswerReaderSchema = lazySchema(() =>
  customConnectorSignInAnswerSchema.strip().extend({
    secret: customConnectorSignInAnswerSchema.shape.secret
      .unwrap()
      .strip()
      .nullable(),
  }),
);

/**
 * `POST …/mcp-servers/check`. With only a `url` it asks how the address signs
 * in. With a key or headers it also tries them, before anything is saved. A
 * `secretId` is held to the destinations a save would hold it to.
 */
export const customConnectorCheckBodySchema = lazySchema(() =>
  z
    .strictObject({
      url: z.string().url().max(2048),
      key: z.string().min(1).max(4096).optional(),
      secretId: z.uuid().optional(),
      keyHeader: customConnectorKeyHeaderSchema.optional(),
      headers: headerValues.optional(),
    })
    .refine(
      ({ key, secretId }) => key === undefined || secretId === undefined,
      "a check tries a typed key or a saved one, not both",
    ),
);
export type CustomConnectorCheckBody = z.infer<
  typeof customConnectorCheckBodySchema
>;

export const customConnectorCheckAnswerSchema = lazySchema(() =>
  z.strictObject({
    /** What the address asks for by itself. Null when that can't be told. */
    signIn: customConnectorSignInSchema.nullable(),
    /** The server's own name, cut to the connector name rule. */
    name: z.string().min(1).max(128).nullable(),
    /** Null when no key or header was sent, or trying them gave no answer. */
    accepted: z.boolean().nullable(),
    /** How many tools it listed. Null when it listed none to this check. */
    tools: z.number().int().nonnegative().nullable(),
  }),
);
export type CustomConnectorCheckAnswer = z.infer<
  typeof customConnectorCheckAnswerSchema
>;
export const customConnectorCheckAnswerReaderSchema = lazySchema(() =>
  customConnectorCheckAnswerSchema.strip(),
);
