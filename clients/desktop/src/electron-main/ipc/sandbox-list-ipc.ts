import type { WebContents } from "electron";
import { z } from "zod";
import { isListRead, type ListRead } from "@traycer/protocol/common/list-read";
import {
  CHECK_BODY_BYTES,
  PATCH_COMPARE_ROWS,
  listCheckRequestSchemas,
} from "@traycer/protocol/common/list-check";
import { listVolume } from "@traycer/protocol/common/list-volume";
import {
  exchangeSandboxList,
  SANDBOX_CONTROL_FETCH_TIMEOUT_MS,
  SANDBOX_LIST_READ_LIMIT_MS,
  type SandboxListSend,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

function validRequest(value: unknown): value is SandboxListSend {
  if (
    !value ||
    typeof value !== "object" ||
    !("bearer" in value && typeof value.bearer === "string") ||
    !("read" in value && isListRead(value.read)) ||
    !("fallback" in value && typeof value.fallback === "boolean") ||
    !(
      "timeoutMs" in value &&
      typeof value.timeoutMs === "number" &&
      value.timeoutMs > 0 &&
      value.timeoutMs <= SANDBOX_CONTROL_FETCH_TIMEOUT_MS
    ) ||
    !("body" in value)
  )
    return false;
  if (value.body === null) return true;
  if (
    value.fallback ||
    typeof value.body !== "string" ||
    Buffer.byteLength(value.body) > CHECK_BODY_BYTES
  )
    return false;
  try {
    const input = listCheckRequestSchemas.sandboxes.safeParse(
      JSON.parse(value.body),
    );
    return input.success && input.data.hostId === undefined;
  } catch {
    return false;
  }
}

const patchCounts = z.strictObject({
  changedRows: z.int().positive().max(PATCH_COMPARE_ROWS),
  activityOnlyRows: z.int().nonnegative().max(PATCH_COMPARE_ROWS),
  activityOnlyBytes: z.int().nonnegative(),
  avoidableBytes: z.int().nonnegative(),
});

interface PendingRead {
  read?: ListRead;
  proxy: string | null;
  phase: "ready" | "sending" | "ordinary" | "checked";
  release(): void;
}

const MAX_PENDING_PER_WINDOW = 16;

export function registerSandboxListIpc(
  bridge: Pick<RunnerIpcBridge, "handleInvoke">,
  serverBaseUrl: string,
  proxyToken: () => Promise<string | null>,
): void {
  let sequence = 0;
  const reads = new WeakMap<WebContents, Map<number, PendingRead>>();
  bridge.handleInvoke(
    RunnerHostInvoke.prepareSandboxList,
    async ({ sender }) => {
      const proxy = await proxyToken();
      if (sender.isDestroyed()) throw new Error("Sandbox list window closed");
      const existing = reads.get(sender);
      const pending = existing ?? new Map<number, PendingRead>();
      if (!existing) {
        reads.set(sender, pending);
        const clear = () => {
          sender.off("destroyed", clear);
          sender.off("render-process-gone", clear);
          reads.delete(sender);
          for (const entry of pending.values()) entry.release();
        };
        sender.once("destroyed", clear);
        sender.once("render-process-gone", clear);
      }
      if (pending.size >= MAX_PENDING_PER_WINDOW)
        pending.values().next().value?.release();
      const id = ++sequence;
      const timer = setTimeout(
        () => pending.delete(id),
        SANDBOX_LIST_READ_LIMIT_MS,
      );
      timer.unref();
      pending.set(id, {
        proxy,
        phase: "ready",
        release() {
          clearTimeout(timer);
          pending.delete(id);
        },
      });
      return { id, serverBaseUrl };
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.sendSandboxList,
    async ({ sender }, id, request) => {
      const entry =
        typeof id === "number" ? reads.get(sender)?.get(id) : undefined;
      if (!entry || entry.phase !== "ready" || !validRequest(request))
        throw new Error("Invalid sandbox list request");
      entry.phase = "sending";
      entry.read = request.read;
      const proxy = entry.proxy;
      entry.proxy = null;
      const response = await exchangeSandboxList(serverBaseUrl, proxy, request);
      if (
        response.kind === "response" &&
        response.status >= 200 &&
        response.status < 300
      )
        entry.phase = request.body === null ? "ordinary" : "checked";
      else entry.release();
      return response;
    },
  );

  // Main owns the volume clock. A completed download only counts once
  // the query in the originating window adopts that particular response.
  bridge.handleInvoke(
    RunnerHostInvoke.finishSandboxList,
    ({ sender }, id, outcome, patch) => {
      const entry =
        typeof id === "number" ? reads.get(sender)?.get(id) : undefined;
      if (!entry) return;
      entry.release();
      if (entry.phase !== "ordinary" && entry.phase !== "checked") return;
      if (outcome === "accept-whole" && entry.phase === "checked")
        listVolume.note("sandboxes", "fallbacks");
      if (outcome === "accept" || outcome === "accept-whole")
        listVolume.note("sandboxes", "accepted");
      if (
        outcome === "accept" &&
        entry.phase === "checked" &&
        entry.read &&
        patch
      ) {
        const counts = patchCounts.safeParse(patch);
        if (
          counts.success &&
          counts.data.activityOnlyRows <= counts.data.changedRows
        )
          listVolume.sandboxPatch(entry.read, counts.data);
      }
    },
  );
}
