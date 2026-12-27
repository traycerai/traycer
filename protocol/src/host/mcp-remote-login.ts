import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { providerIdSchema } from "./provider-ids";
import { nativeAuthPollContextSchema } from "./provider-native-schemas";

export const remoteMcpLoginRequestSchema = lazySchema(() =>
  z
    .object({
      hostId: z.string().min(1),
      providerId: providerIdSchema,
      context: nativeAuthPollContextSchema,
      action: z.enum(["login", "forceReauth"]),
    })
    .strict(),
);
export type RemoteMcpLoginRequest = z.infer<typeof remoteMcpLoginRequestSchema>;

export const mcpLoginReturnSchema = lazySchema(() => {
  const value = z.string().min(1).max(8192);
  const common = { state: value, iss: value.optional() };
  return z.union([
    z.object({ ...common, code: value }).strict(),
    z.object({ ...common, error: value }).strict(),
  ]);
});
export type McpLoginReturn = z.infer<typeof mcpLoginReturnSchema>;

export const remoteMcpClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("start"),
        hasBinaryPayload: z.literal(false),
        request: remoteMcpLoginRequestSchema,
      })
      .strict(),
    z
      .object({
        kind: z.literal("return"),
        hasBinaryPayload: z.literal(false),
        result: mcpLoginReturnSchema,
      })
      .strict(),
  ]),
);

export const remoteMcpServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({ kind: z.literal("ready"), hasBinaryPayload: z.literal(false) })
      .strict(),
    z
      .object({
        kind: z.literal("approval"),
        hasBinaryPayload: z.literal(false),
        url: z.string().max(32768),
      })
      .strict(),
    z
      .object({
        kind: z.literal("finished"),
        hasBinaryPayload: z.literal(false),
        result: z.enum(["done", "denied", "unsupported", "failed", "timeout"]),
      })
      .strict(),
  ]),
);
export type RemoteMcpServerFrame = z.infer<typeof remoteMcpServerFrameSchema>;
export type RemoteMcpLoginResult =
  | Extract<RemoteMcpServerFrame, { kind: "finished" }>["result"]
  | "other"
  | "oldHost"
  | "busy";

// Only the first start frame creates an attempt. Replaying the empty
// subscription cannot repeat a login or recover its approval link.
export const providersMcpRemoteLoginV10 = defineStreamRpcContract({
  method: "providers.mcpRemoteLogin",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: lazySchema(() => z.object({}).strict()),
  clientFrameSchema: remoteMcpClientFrameSchema,
  serverFrameSchema: remoteMcpServerFrameSchema,
});

export function mcpApprovalTarget(
  link: string,
): { redirect: URL; state: string } | null {
  try {
    if (link.length > 32768) return null;
    const approval = new URL(link);
    const states = approval.searchParams.getAll("state");
    const redirects = approval.searchParams.getAll("redirect_uri");
    if (
      approval.protocol !== "https:" ||
      approval.username ||
      approval.password ||
      states.length !== 1 ||
      !states[0] ||
      states[0].length > 8192 ||
      redirects.length !== 1
    )
      return null;
    const raw = redirects[0];
    if (
      !raw ||
      !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\//.test(raw)
    )
      return null;
    const redirect = new URL(raw);
    if (
      !redirect.port ||
      redirect.href !== raw ||
      raw.includes("#") ||
      ["state", "code", "error", "iss"].some((key) =>
        redirect.searchParams.has(key),
      )
    )
      return null;
    return { redirect, state: states[0] };
  } catch {
    return null;
  }
}
