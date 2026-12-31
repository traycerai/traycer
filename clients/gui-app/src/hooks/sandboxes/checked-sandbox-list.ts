import { readTap, readPoint } from "@/lib/sandboxes/sandbox-delivery-timing";
import { withSandboxReadTap } from "@traycer-clients/shared/host-client/sandbox-read-timing";
import {
  type ListCheckReader,
  type ListCheckResponse,
  listCheckUnsupported,
  readListCheckResponse,
} from "@traycer/protocol/common/list-check-reader";
import type { SandboxPatchCounts } from "@traycer/protocol/common/list-volume";
import { LIST_CHECK_HEADER } from "@traycer/protocol/common/list-check";
import { isListRead, type ListRead } from "@traycer/protocol/common/list-read";
import {
  SANDBOX_CONTROL_FETCH_TIMEOUT_MS,
  decodeSandboxList,
  sandboxControlFailure,
  type SandboxListExchange,
  type SandboxListSend,
  type SandboxListTransport,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  composeRequestAbort,
  untilAborted,
} from "@traycer-clients/shared/auth/request-abort";
import { listActivity } from "@/lib/list-reads";
import { sandboxFailureMessage } from "./sandbox-failure-copy";

interface SandboxListSession extends Pick<
  SandboxListTransport,
  "prepare" | "finish"
> {
  reader: ListCheckReader;
  userId: string;
  credentialGeneration: number;
  current(): boolean;
  send(
    id: number,
    request: Omit<SandboxListSend, "bearer">,
  ): Promise<SandboxListExchange> | null;
}

function retryLabel(source: ListRead): ListRead {
  const label = source.replace(/:.+$/, ":retry");
  return isListRead(label) ? label : source;
}

function decode(body: unknown) {
  const result = decodeSandboxList(200, body);
  if (result.kind !== "ok") throw new Error(sandboxFailureMessage(result));
  return result.response;
}

function failedRequest() {
  return new Error(
    sandboxFailureMessage({
      kind: "network-error",
      detail: "the request never completed",
    }),
  );
}

async function success(
  { status, hint, text }: Extract<SandboxListExchange, { kind: "response" }>,
  ordinary: boolean,
) {
  const response = await readListCheckResponse({
    // The original endpoint accepts any successful status with a valid list.
    status: ordinary ? 200 : status,
    headers: new Headers(hint === null ? {} : { [LIST_CHECK_HEADER]: hint }),
    text: () => Promise.resolve(text),
  });
  if (ordinary && response.kind === "response" && response.body === undefined)
    throw failedRequest();
  return response;
}

function refusal(
  status: number,
  text: string,
  conditional: boolean,
): ListCheckResponse {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const code =
    body &&
    typeof body === "object" &&
    "code" in body &&
    typeof body.code === "string"
      ? body.code
      : null;
  if (
    conditional &&
    listCheckUnsupported("sandboxes", status, {
      serviceRefusal: code !== null,
      code,
      spentTeamHost: false,
      hasCodeHeader: false,
    })
  )
    return { kind: "unsupported" };
  throw new Error(sandboxFailureMessage(sandboxControlFailure(status, body)));
}

// The first HTTP budget also bounds proxy acquisition on the recovery leg.
async function prepareRecovery(session: SandboxListSession, deadline: number) {
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw failedRequest();
  const abort = composeRequestAbort(null, remaining);
  const next = session.prepare();
  try {
    return await untilAborted(next, abort.signal);
  } catch (error) {
    if (!abort.signal.aborted) throw error;
    void next
      .then(({ id }) => session.finish(id, "discard"))
      .catch(() => undefined);
    throw failedRequest();
  } finally {
    abort.clear();
  }
}

export async function readCheckedSandboxList(
  session: SandboxListSession,
  source: ListRead,
  current: () => boolean,
  order: number,
) {
  let prepared = await session.prepare();
  const service = prepared.serverBaseUrl;
  let deadline = 0;
  let whole = false;
  let fallback = false;
  const receipt = { pending: true, completed: false };
  let staged = false;
  function finish(
    outcome: "accept" | "accept-whole" | "discard",
    patch: SandboxPatchCounts | void,
  ) {
    if (!receipt.pending) return;
    receipt.pending = false;
    const sent = patch
      ? session.finish(prepared.id, outcome, patch)
      : session.finish(prepared.id, outcome);
    void sent.catch(() => undefined);
  }

  try {
    const candidate = await session.reader.read({
      scope: {
        operation: "sandboxes",
        authority: ["user", session.userId, session.credentialGeneration],
        service,
        query: {},
      },
      current,
      order,
      decode,
      fallback(reason) {
        if (reason === "whole") whole = true;
        else fallback = true;
      },
      async send(attempt, dispatch) {
        const recovery = attempt.kind === "ordinary" && attempt.recovery;
        if (recovery) {
          finish("discard");
          receipt.completed = false;
          prepared = await prepareRecovery(session, deadline);
          receipt.pending = true;
          if (prepared.serverBaseUrl !== service) throw failedRequest();
        } else {
          deadline = performance.now() + SANDBOX_CONTROL_FETCH_TIMEOUT_MS;
        }
        const timeoutMs = deadline - performance.now();
        if (timeoutMs <= 0 || !dispatch()) throw failedRequest();
        const mode = fallback ? "fallback" : attempt.kind;
        readPoint(order, "listSend", recovery ? "recovery" : mode);
        const call = withSandboxReadTap(readTap(order), () =>
          session.send(prepared.id, {
            read: recovery ? retryLabel(source) : source,
            body: attempt.kind === "ordinary" ? null : attempt.body,
            timeoutMs,
            fallback,
          }),
        );
        if (!call) throw failedRequest();
        const result = await call;
        readPoint(order, "listAnswer", result.kind);
        if (result.kind === "network-error")
          throw new Error(sandboxFailureMessage(result));
        receipt.completed = result.status >= 200 && result.status < 300;
        if (!current()) throw failedRequest();
        return receipt.completed
          ? success(result, attempt.kind === "ordinary")
          : refusal(result.status, result.text, attempt.kind === "conditional");
      },
    });
    if (!candidate) return null;
    staged = true;
    return {
      kind: "ok" as const,
      response: candidate.value,
      commit() {
        const committed = candidate.commit();
        finish(
          whole ? "accept-whole" : "accept",
          committed ? candidate.sandboxPatch : undefined,
        );
      },
      discard() {
        candidate.discard();
        finish("discard");
      },
    };
  } finally {
    if (!staged) {
      if (receipt.completed && !current())
        listActivity.count(source, "discard", 1);
      finish("discard");
    }
  }
}
