// Runs in desktop main, the phone's shell, or a browser shell: traycer-server's
// CORS list does not take the app renderer. Sent once, following no redirect;
// nothing here throws, logs or answers with any part of the server's body.
import { z } from "zod";
import {
  taskMoveGetRequestSchema,
  taskMovePreviewRequestSchema,
  taskMovePreviewResponseSchema,
  taskMoveProblemRequestSchema,
  taskMoveRefRequestSchema,
  taskMoveRefusalCodeSchema,
  taskMoveRequestRequestSchema,
  taskMoveResponseSchema,
  taskMoveStartRequestSchema,
  type TaskMove,
  type TaskMovePreviewResponse,
  type TaskMoveRefusalCode,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { composeRequestAbort, untilAborted } from "../auth/request-abort";
import type { EnvironmentTransport } from "../environment/environment-cloud";

/** The routes run on the server's `standard` forward tier (60 s); the margin lets its own answer arrive first. */
const TASK_MOVE_TIMEOUT_MS = 70_000;

/**
 * One call to `/api/tasks/move/<op>`. `cancel` and `decline` share a body;
 * accepting a request is `start` with the request's move id.
 */
export const taskMoveCallSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("preview"),
    body: taskMovePreviewRequestSchema,
  }),
  z.strictObject({ op: z.literal("start"), body: taskMoveStartRequestSchema }),
  z.strictObject({ op: z.literal("get"), body: taskMoveGetRequestSchema }),
  z.strictObject({ op: z.literal("cancel"), body: taskMoveRefRequestSchema }),
  z.strictObject({ op: z.literal("decline"), body: taskMoveRefRequestSchema }),
  z.strictObject({
    op: z.literal("request"),
    body: taskMoveRequestRequestSchema,
  }),
  z.strictObject({
    op: z.literal("problem"),
    body: taskMoveProblemRequestSchema,
  }),
]);

export type TaskMoveCall = z.infer<typeof taskMoveCallSchema>;

/**
 * `refused`: the server's refusal code, an unknown one read as `UNKNOWN`.
 * `unavailable`: no answer, or one this build cannot read.
 */
export type TaskMoveResult =
  | { readonly kind: "preview"; readonly preview: TaskMovePreviewResponse }
  | {
      readonly kind: "move";
      readonly move: TaskMove | null;
      readonly startsAllowed: boolean;
    }
  | { readonly kind: "refused"; readonly code: TaskMoveRefusalCode }
  | { readonly kind: "unavailable" };

const refusalBodySchema = z.object({ code: taskMoveRefusalCodeSchema });

function parsedText(text: string | null): unknown {
  if (text === null || text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function answerOf(call: TaskMoveCall, body: unknown): TaskMoveResult {
  if (call.op === "preview") {
    const parsed = taskMovePreviewResponseSchema.safeParse(body);
    return parsed.success
      ? { kind: "preview", preview: parsed.data }
      : { kind: "unavailable" };
  }
  const parsed = taskMoveResponseSchema.safeParse(body);
  return parsed.success
    ? {
        kind: "move",
        move: parsed.data.move,
        startsAllowed: parsed.data.startsAllowed,
      }
    : { kind: "unavailable" };
}

/**
 * One call to traycer-server's task move routes under the person's session.
 * The call is checked against the wire before anything is sent, so a shell
 * that forwards a renderer's call sends only a well-formed one.
 * `proxyToken`: the IAP id-token a staging desktop's main mints, sent as
 * `Proxy-Authorization`; every other caller passes `null`.
 */
export async function taskMoveViaHttp(
  serverBaseUrl: string,
  bearerToken: string,
  proxyToken: string | null,
  transport: EnvironmentTransport,
  call: TaskMoveCall,
): Promise<TaskMoveResult> {
  const checked = taskMoveCallSchema.safeParse(call);
  if (!checked.success) return { kind: "unavailable" };
  const base = serverBaseUrl.endsWith("/")
    ? serverBaseUrl
    : `${serverBaseUrl}/`;
  const headers: Record<string, string> =
    proxyToken === null
      ? {}
      : { "Proxy-Authorization": `Bearer ${proxyToken}` };
  headers.Authorization = `Bearer ${bearerToken}`;
  headers.Accept = "application/json";
  headers["Content-Type"] = "application/json";
  const abort = composeRequestAbort(null, TASK_MOVE_TIMEOUT_MS);
  let answer: { readonly status: number; readonly text: string | null };
  try {
    answer = await untilAborted(
      transport({
        url: new URL(`api/tasks/move/${checked.data.op}`, base).toString(),
        method: "POST",
        headers,
        body: checked.data.body,
        signal: abort.signal,
      }),
      abort.signal,
    );
  } catch {
    return { kind: "unavailable" };
  } finally {
    abort.clear();
  }
  if (answer.status === 401) return { kind: "unavailable" };
  const body = parsedText(answer.text);
  if (answer.status >= 400 && answer.status < 500) {
    const refusal = refusalBodySchema.safeParse(body);
    return refusal.success
      ? { kind: "refused", code: refusal.data.code }
      : { kind: "unavailable" };
  }
  if (answer.status < 200 || answer.status >= 300) {
    return { kind: "unavailable" };
  }
  return answerOf(checked.data, body);
}
