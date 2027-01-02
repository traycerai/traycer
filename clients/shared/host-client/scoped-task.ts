import { scopedSandboxCallSchema } from "./scoped-sandbox";
import { z } from "zod";
import {
  bindingSchema,
  environmentKeySchema,
  referenceSchema,
  targetedOperationSchema,
} from "@traycer/protocol/environment/multi-environment";
import {
  sendPreviewRequestSchema,
  taskHomeSchema,
  taskMoveSchema,
} from "@traycer/protocol/environment/operation-codecs";
import { parseScopedMethods } from "@traycer/protocol/auth/user-record-negotiation";
import { dispatchScoped } from "@traycer/protocol/environment/compatibility";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentTransport,
} from "../environment/environment-cloud";

const move = z.literal("scoped.epic.move");
// Keep the desktop bridge closed over specific routes. A renderer cannot
// choose a server URL, request headers, HTTP verb or arbitrary operation.
export const scopedTaskCallSchema = z.union([
  scopedSandboxCallSchema,
  z.strictObject({
    method: z.literal("scoped.connector.rule"),
    path: z.literal("/api/connector-bindings/scoped/overlaps"),
    payload: z.strictObject({
      taskId: referenceSchema,
      bindingId: referenceSchema,
    }),
  }),
  z.strictObject({
    method: z.literal("scoped.epic.list"),
    path: z.literal("/api/tasks/scoped/list"),
    payload: z.strictObject({
      environmentId: environmentKeySchema,
      cursor: referenceSchema.nullable(),
      limit: z.int().positive(),
    }),
  }),
  z.strictObject({
    method: move,
    path: z.literal("/api/tasks/move/scoped/preview"),
    payload: z.strictObject({
      home: taskHomeSchema,
      operation: targetedOperationSchema,
      receiver: bindingSchema,
      moveId: z.uuid(),
    }),
  }),
  z.strictObject({
    method: move,
    path: z.literal("/api/tasks/move/scoped/confirm"),
    payload: taskMoveSchema,
  }),
  z.strictObject({
    method: move,
    path: z.literal("/api/tasks/move/scoped/status"),
    payload: z.strictObject({ operationId: referenceSchema, moveId: z.uuid() }),
  }),
  z
    .strictObject({
      method: z.literal("scoped.work.createTarget"),
      path: z.string(),
      payload: sendPreviewRequestSchema,
    })
    .refine(
      ({ path, payload }) =>
        path ===
        "/api/environments/" +
          payload.operation.target.environmentId +
          "/send-preview",
    ),
]);
export type ScopedTaskCall = z.infer<typeof scopedTaskCallSchema>;
export type ScopedTaskExchange = (
  token: string,
  call: ScopedTaskCall | null,
) => Promise<unknown>;

export async function requestScopedTask(
  currentBearer: () => string | null,
  exchange: ScopedTaskExchange,
  input: ScopedTaskCall,
  operationId: string,
): Promise<unknown> {
  const token = currentBearer();
  if (!token) throw new Error(SETTINGS_REFUSED_MESSAGE);
  const header = await exchange(token, null);
  const methods = parseScopedMethods(
    typeof header === "string" ? header : null,
  );
  const sent = dispatchScoped(input.method, methods, operationId, () => {
    const current = currentBearer();
    if (!current) throw new Error(SETTINGS_REFUSED_MESSAGE);
    return exchange(current, input);
  });
  if ("kind" in sent) throw new Error(SETTINGS_REFUSED_MESSAGE);
  const answer = await sent;
  if (!currentBearer()) throw new Error(SETTINGS_REFUSED_MESSAGE);
  return answer;
}

// As for legacy Move, desktop main and the phone's native HTTP layer own
// these requests. Null reads only the task server's negotiated method header.
export async function scopedTaskViaHttp(
  serverBaseUrl: string,
  auth: { bearerToken: string; proxyToken: string | null },
  transport: EnvironmentTransport,
  input: unknown,
): Promise<unknown> {
  const checked = scopedTaskCallSchema.nullable().safeParse(input);
  if (!checked.success) throw new Error(SETTINGS_REFUSED_MESSAGE);
  const call = checked.data;
  const headers: Record<string, string> = {
    Authorization: "Bearer " + auth.bearerToken,
    Accept: "application/json",
  };
  if (auth.proxyToken !== null)
    headers["Proxy-Authorization"] = "Bearer " + auth.proxyToken;
  if (call) headers["Content-Type"] = "application/json";
  const abort = composeRequestAbort(null, call ? 70000 : 15000);
  try {
    const response = await untilAborted(
      transport({
        url: new URL(
          call?.path ?? "/api/scoped-methods",
          serverBaseUrl,
        ).toString(),
        method: call ? "POST" : "GET",
        headers,
        body: call?.payload ?? null,
        signal: abort.signal,
      }),
      abort.signal,
    );
    if (response.status < 200 || response.status >= 300)
      throw new Error(CLOUD_UNAVAILABLE_MESSAGE);
    if (!call) return response.scopedMethods ?? null;
    if (!response.text) throw new Error(CLOUD_UNAVAILABLE_MESSAGE);
    const result: unknown = JSON.parse(response.text);
    return result;
  } catch {
    throw new Error(CLOUD_UNAVAILABLE_MESSAGE);
  } finally {
    abort.clear();
  }
}
