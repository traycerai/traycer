import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { connectorBotKeySchema } from "./connector-bot-settings";

export const linearUuidSchema = lazySchema(() => z.uuid().lowercase());
export const linearIdSchema = lazySchema(() =>
  z.strictObject({
    installKey: linearUuidSchema,
    ownershipGeneration: linearUuidSchema,
  }),
);
export const linearStampSchema = lazySchema(() =>
  linearIdSchema.extend({ stamp: linearUuidSchema }),
);
export const linearAppChangeSchema = lazySchema(() =>
  connectorBotKeySchema.extend(linearStampSchema.shape),
);
export type Key = z.infer<typeof connectorBotKeySchema>;
export type Id = z.infer<typeof linearIdSchema>;
export type Stamp = z.infer<typeof linearStampSchema>;

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

type UiPath = "/connect/launch" | "/linear/approve";
function uiUrl(path: UiPath) {
  return z.url({ protocol: /^https$/ }).refine((value) => {
    const url = parseUrl(value);
    if (!url) return false;
    return (
      value === url.origin + path + url.hash &&
      /^#[A-Za-z0-9_-]+$/.test(url.hash)
    );
  });
}
export const linearLaunchUrlSchema = lazySchema(() => uiUrl("/connect/launch"));
export const linearAdminUrlSchema = lazySchema(() => uiUrl("/linear/approve"));

/** A syntactically valid link may still belong to a different deployment. */
export function isLinearUiUrl(
  value: string,
  origin: string,
  path: UiPath,
): boolean {
  const schema =
    path === "/connect/launch" ? linearLaunchUrlSchema : linearAdminUrlSchema;
  return schema.safeParse(value).success && new URL(value).origin === origin;
}

export const linearWorkspaceUrlSchema = lazySchema(() =>
  z.string().refine((value) => {
    const match = /^https:\/\/linear\.app\/([^/?#]+)$/.exec(value);
    if (!match) return false;
    try {
      const key = decodeURIComponent(match[1]);
      return (
        key !== "." && key !== ".." && encodeURIComponent(key) === match[1]
      );
    } catch {
      return false;
    }
  }),
);

export const linearActionSchema = lazySchema(() =>
  z.enum(["connect", "reconnect", "approve", "copy", "cancel", "disconnect"]),
);
export const linearStateSchema = lazySchema(() =>
  z.enum([
    "unavailable",
    "service",
    "none",
    "full",
    "waiting",
    "needs_admin",
    "waiting_admin",
    "naming",
    "connected",
    "no_teams",
    "reinstall",
    "needs_approval",
    "name_refused",
  ]),
);
export const linearRowSchema = lazySchema(() =>
  z.strictObject({
    state: linearStateSchema,
    ref: linearStampSchema.nullable(),
    workspaceName: z.string().nullable(),
    workspaceUrl: linearWorkspaceUrlSchema.nullable(),
    name: z.string().nullable(),
    number: z.int().positive().nullable(),
    expiresAt: z.iso.datetime().nullable(),
    actions: z.array(linearActionSchema),
  }),
);
function reply(reader: boolean) {
  const link = z.strictObject({
    url: linearAdminUrlSchema,
    expiresAt: z.iso.datetime(),
  });
  const schema = z.strictObject({
    linearApp: reader
      ? linearRowSchema
          .strip()
          .extend({ ref: linearStampSchema.strip().nullable() })
      : linearRowSchema,
    launchUrl: linearLaunchUrlSchema.optional(),
    adminLink: (reader ? link.strip() : link).optional(),
  });
  return (reader ? schema.strip() : schema).refine(
    (value) => value.launchUrl === undefined || value.adminLink === undefined,
  );
}
export const linearAppReplySchema = lazySchema(() => reply(false));
export const linearAppReplyReaderSchema = lazySchema(() => reply(true));
export type State = z.infer<typeof linearStateSchema>;
export type Action = z.infer<typeof linearActionSchema>;
export type Row = z.infer<typeof linearRowSchema>;
export type Reply = z.infer<typeof linearAppReplySchema>;

/** The server also checks the client and callback against the bound trip. */
export const linearAuthorizeUrlSchema = lazySchema(() =>
  z.url({ protocol: /^https$/ }).refine((value) => {
    const url = parseUrl(value);
    if (!url) return false;
    const params = url.searchParams;
    if (
      !value.startsWith("https://linear.app/oauth/authorize?") ||
      url.hash ||
      params.has("update_scopes_on_existing_token") ||
      ["client_id", "state", "redirect_uri", "scope", "response_type"].some(
        (key) => params.getAll(key).length !== 1 || !params.get(key)?.trim(),
      ) ||
      params.get("response_type") !== "code" ||
      params.getAll("actor").length > 1
    )
      return false;
    const actor = params.get("actor") ?? "user";
    const callback = parseUrl(params.get("redirect_uri") ?? "");
    if (
      !callback ||
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash
    )
      return false;
    const scopes = params.get("scope")?.split(",").sort().join(",");
    if (actor === "app")
      return (
        callback.pathname === "/connector/oauth/callback/linear" &&
        (scopes === "read,write" ||
          scopes === "app:assignable,app:mentionable,read,write")
      );
    return (
      actor === "user" &&
      callback.pathname === "/connector/oauth/callback/linear-person" &&
      (scopes === "read" || scopes === "read,write" || scopes === "admin,write")
    );
  }),
);
export const linearNamingUrlSchema = lazySchema(() =>
  linearAuthorizeUrlSchema.refine((value) =>
    parseUrl(value)?.searchParams.get("scope")?.split(",").includes("admin"),
  ),
);
