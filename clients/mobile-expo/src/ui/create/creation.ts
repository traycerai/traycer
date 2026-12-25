import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { RequestOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { EpicCreateRefusal } from "@traycer/protocol/host/epic/unary-schemas";
import {
  type LocalStoreRepairRequest,
  openLocalStoreRepair,
} from "@/stores/local-store/local-store-repair-store";
import type { Chat, ComputerClient } from "../../client";
import type { Toast } from "../shell/toast";

export type Remote = NonNullable<ComputerClient["remote"]>;

export function request<M extends keyof HostRpcRegistry & string>(
  remote: Remote,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
) {
  return requestWithin(remote, method, params, undefined);
}

/** `timeoutMs` undefined is the connection's own limit for an answer. */
export async function requestWithin<M extends keyof HostRpcRegistry & string>(
  remote: Remote,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
  timeoutMs: number | undefined,
) {
  if (remote.signal.aborted) throw new Error("Disconnected");
  const result = await remote.session.sendUnary(
    method,
    params,
    null,
    remote.signal,
    null,
    timeoutMs,
    false,
    null,
  );
  if (remote.signal.aborted) throw new Error("Disconnected");
  return result;
}

export class CreateRefused extends Error {}

/** The computer cannot open its local store, which a person can have repaired. */
class StoreRefused extends CreateRefused {
  constructor(readonly repair: LocalStoreRepairRequest) {
    super(`${repair.refusal.message} ${repair.refusal.remedy}`);
  }
}

/** The error for a computer's own refusal to create something. */
export function refusedBy(
  hostId: string,
  refusal: {
    readonly kind: string;
    readonly message: string;
    readonly remedy: string;
  },
): CreateRefused {
  const { kind, message, remedy } = refusal;
  if (kind !== "local-store-unavailable")
    return new CreateRefused(`${message} ${remedy}`);
  const store: EpicCreateRefusal = { kind, message, remedy };
  return new StoreRefused({ hostId, refusal: store });
}

/** What to tell the person, with Repair where that is the way out. */
export function refusalToast(error: unknown): Toast {
  if (!(error instanceof CreateRefused))
    return { message: "Couldn't create task.", tone: "error" };
  return {
    message: error.message,
    tone: "error",
    action:
      error instanceof StoreRefused
        ? { label: "Repair", onPress: () => openLocalStoreRepair(error.repair) }
        : undefined,
  };
}

export async function addChat(
  remote: Remote | null,
  epicId: string,
  parentId: string | null,
  chatId: string,
): Promise<Chat> {
  const worker = parentId !== null;
  if (remote !== null) {
    const bindings = worker
      ? null
      : await request(remote, "worktree.listBindingsForEpic", { epicId });
    const result = await request(remote, "epic.createChat", {
      epicId,
      hostId: remote.hostId,
      chatId,
      title: "",
      parentId,
      workspaceMode: bindings?.rows.length === 0 ? "folderless" : "inherit",
    });
    if (result.refusal) throw refusedBy(remote.hostId, result.refusal);
    if (result.chatId !== chatId) throw new Error("Unexpected chat");
  }
  const now = Date.now();
  return {
    id: chatId,
    title: worker ? "Untitled worker" : "New bot",
    kind: worker ? "worker" : "bot",
    parentId,
    createdAt: now,
    updatedAt: now,
  };
}
