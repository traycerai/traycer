/**
 * The settings that follow a person to every app they sign in to.
 *
 * - `userSettings.get` - the account's whole list.
 * - `userSettings.merge` - sends single settings; the rest stay as they are.
 *
 * The list lives on traycer-server and only the server pool answers for it, so
 * it works with no computer. No host registers a resolver: a peer that does
 * not serve these answers `E_HOST_UNSUPPORTED`, which says nothing about what
 * the account holds.
 *
 * The server orders changes by arrival. No request carries a time, so a device
 * with a wrong clock can neither win nor lose by it.
 *
 * The server knows no setting by name. A name or value an app does not know is
 * stored and answered as it is, and the reader skips it.
 */
import { z } from "zod";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * What the server refuses past, whole request and all. Every size is the UTF-8
 * bytes of the encoded JSON. Not part of the schemas, so a limit can move
 * without a new contract version.
 */
export const USER_SETTINGS_LIMITS = {
  /** Changes in one merge; at least one. */
  changes: 200,
  /** One merge's request body. */
  requestBytes: 512 * 1024,
  /** One setting's value. */
  valueBytes: 128 * 1024,
  /** Settings one account holds. */
  names: 500,
  /** The account's whole list, names included. */
  totalBytes: 1024 * 1024,
} as const;

/** What both methods answer: the whole list, after the merge for a merge. */
export const userSettingsResponseSchema = lazySchema(() =>
  z.object({
    settings: z.record(z.string(), z.json()),
    /**
     * Goes up with every write, so of two answers the higher one is newer.
     * `null`: the account has never stored a setting. A read that failed is an
     * error, never an empty list.
     */
    revision: z.number().int().nullable(),
  }),
);
export type UserSettingsResponse = z.infer<typeof userSettingsResponseSchema>;

const userSettingsGetRequestSchema = lazySchema(() => z.object({}));

export const userSettingsGetV10 = defineRpcContract({
  method: "userSettings.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: userSettingsGetRequestSchema,
  responseSchema: userSettingsResponseSchema,
});

const userSettingsChangeSchema = lazySchema(() =>
  z.object({
    /** A letter, then letters, digits, `.`, `_` or `-`; at most 120 in all. */
    name: z.string(),
    /** There is no delete: `null` is a value like any other. */
    value: z.json(),
    /**
     * `false`: the person made this change, store it. `true`: the device had
     * this before the account did, so store it only when the account holds no
     * value under the name. It never replaces one.
     */
    onlyIfEmpty: z.boolean(),
  }),
);
export type UserSettingsChange = z.infer<typeof userSettingsChangeSchema>;

/** Applied in the order given. Sending the same merge twice is safe. */
export const userSettingsMergeRequestSchema = lazySchema(() =>
  z.object({ changes: z.array(userSettingsChangeSchema) }),
);
export type UserSettingsMergeRequest = z.infer<
  typeof userSettingsMergeRequestSchema
>;

export const userSettingsMergeV10 = defineRpcContract({
  method: "userSettings.merge",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: userSettingsMergeRequestSchema,
  responseSchema: userSettingsResponseSchema,
});
