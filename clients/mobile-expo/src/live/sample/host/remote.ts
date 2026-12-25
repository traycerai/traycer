import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { buildManifestFromRegistry } from "@traycer/protocol/framework/rpc-manifest";
import type { MethodVersionRegistry } from "@traycer/protocol/framework/versioned-rpc-types";
import {
  hostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { Connection, ConnectionState } from "../../../client";
import type { Answer, HostMethod, Params, Remote } from "../../directory/rpc";
import { SampleRefusal, type SampleAnswers, type SampleCall } from "./answers";

const manifest = buildManifestFromRegistry(hostRpcRegistry);

/** One simulated computer's connection. It answers from `answers` alone. */
export function openSampleRemote(options: {
  readonly hostId: string;
  readonly userId: string;
  readonly answers: SampleAnswers;
  readonly streamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly delayMs: number;
}): { readonly remote: Remote; close(): void } {
  const { hostId, userId, answers, delayMs } = options;
  const lifetime = new AbortController();
  const served = Object.fromEntries(
    Object.entries(manifest).filter(([method]) => method in answers),
  );
  recordNegotiatedHostManifest(hostId, served);

  async function sendUnary<M extends HostMethod>(
    method: M,
    params: Params<M>,
    _idempotencyKey: string | null,
    signal: AbortSignal | null,
  ): Promise<Answer<M>> {
    await pause(delayMs, signal);
    const answer = answers[method];
    if (answer === undefined)
      throw refusal(
        method,
        "E_HOST_UNSUPPORTED",
        `Host does not serve '${method}'`,
      );
    check(method, "request", params);
    const result = await ask(method, answer, params, {
      hostId,
      userId,
      signal,
    });
    if (signal?.aborted) throw refusal(method, "RPC_ERROR", "Cancelled.");
    check(method, "response", result);
    // Over a wire no two answers share an object, so a change is always seen.
    return structuredClone(result);
  }

  return {
    remote: {
      session: { sendUnary },
      streamClient: options.streamClient,
      connection: steady(lifetime.signal),
      hostId,
      userId,
      signal: lifetime.signal,
      unaryVersion: (method) => served[method] ?? null,
    },
    close() {
      lifetime.abort();
      options.streamClient.close("sample-closed");
    },
  };
}

/** A refusal arrives as it would over the wire, whatever code it carries. */
async function ask<Request, Reply>(
  method: string,
  answer: (params: Request, call: SampleCall) => Reply | Promise<Reply>,
  params: Request,
  call: SampleCall,
): Promise<Reply> {
  try {
    return await answer(params, call);
  } catch (error) {
    if (!(error instanceof SampleRefusal)) throw error;
    throw refusal(method, error.code, error.message);
  }
}

function check(
  method: HostMethod,
  side: "request" | "response",
  value: unknown,
): void {
  const { major, minor } = manifest[method];
  const registry: MethodVersionRegistry = hostRpcRegistry[method];
  const { contract } = registry[major].versions[minor];
  const schema =
    side === "request" ? contract.requestSchema : contract.responseSchema;
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw refusal(
      method,
      "RPC_ERROR",
      `The sample’s ${side} for '${method}' is not one a computer sends: ${parsed.error.message}`,
    );
}

function refusal(method: string, code: string, message: string): HostRpcError {
  return HostRpcError.fromWireEnvelope({ code, message }, "sample", method);
}

function pause(delayMs: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(refusal("", "RPC_ERROR", "Cancelled."));
      return;
    }
    const cancel = () => {
      clearTimeout(timer);
      reject(refusal("", "RPC_ERROR", "Cancelled."));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

/** Connected for as long as the sign-in lasts. */
function steady(signal: AbortSignal): Connection {
  const open: ConnectionState = {
    state: "connected",
    since: Date.now(),
    refusal: null,
  };
  let lost: ConnectionState | null = null;
  return {
    get() {
      if (signal.aborted)
        lost ??= { state: "lost", since: Date.now(), refusal: null };
      return lost ?? open;
    },
    subscribe(listener) {
      const entry = () => listener();
      signal.addEventListener("abort", entry);
      return () => signal.removeEventListener("abort", entry);
    },
    retry: () => undefined,
  };
}
