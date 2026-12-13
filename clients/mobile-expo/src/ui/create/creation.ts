import { CURRENT_EPIC_VERSION } from "@traycer-clients/shared/epic/epic-version";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatInitialMessageV15,
  TaskRepoIdentifier,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import type { RequestOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { Chat, ComputerClient, Task } from "../../client";
import { confirmFirstMessage } from "./first-message";

export type Remote = NonNullable<ComputerClient["remote"]>;

export async function request<M extends keyof HostRpcRegistry & string>(
  remote: Remote,
  method: M,
  params: RequestOfMethod<HostRpcRegistry, M>,
) {
  if (remote.signal.aborted) throw new Error("Disconnected");
  const result = await remote.session.sendUnary(
    method,
    params,
    null,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
  if (remote.signal.aborted) throw new Error("Disconnected");
  return result;
}

export const factoryChoices = [
  {
    label: "Review every pull request",
    bot: "Reviews",
    task: "Pull request Factory",
  },
  {
    label: "Ship the weekly release",
    bot: "Release",
    task: "Weekly release Factory",
  },
  { label: "Sort new bug reports", bot: "Triage", task: "Bug report Factory" },
  {
    label: "Keep dependencies up to date",
    bot: "Updates",
    task: "Dependency Factory",
  },
];

export class CreateRefused extends Error {}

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
    if (result.refusal)
      throw new CreateRefused(
        result.refusal.message + " " + result.refusal.remedy,
      );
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

export interface Created {
  task: Task;
  chat: Chat;
  initialMessage: string;
  deliveryUnconfirmed: boolean;
  factoryPending: boolean;
}

export async function markFactory(
  remote: Remote,
  epicId: string,
): Promise<boolean> {
  // Personal tasks are promoted to the cloud after creation. Only the kind
  // write is safe to repeat while the cloud record catches up.
  for (const wait of [0, 1000, 2000, 4000]) {
    if (remote.signal.aborted) return false;
    if (wait) await new Promise<void>((resolve) => setTimeout(resolve, wait));
    try {
      await request(remote, "epic.setTaskKind", {
        epicId,
        kind: "factory",
        appearance: null,
      });
      return true;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        (error.code === "E_INVALID_ARGUMENT" ||
          error.code === "E_WRITE_NOT_APPLIED")
      ))
        return false;
    }
  }
  return false;
}

export async function startTask(
  remote: Remote | null,
  kind: "task" | "factory",
  text: string,
  settings: ChatRunSettings,
  folders: readonly WorktreeFolderIntent[],
): Promise<Created> {
  const choice =
    kind === "factory"
      ? factoryChoices.find((item) => item.label === text.trim())
      : undefined;
  const now = Date.now();
  const epicId = globalThis.crypto.randomUUID();
  const chatId = globalThis.crypto.randomUUID();
  const title = choice?.task ?? "";
  const task: Task = {
    id: epicId,
    kind,
    title: title || text.trim().replace(/\s+/g, " ").slice(0, 72),
    createdAt: now,
    updatedAt: now,
  };
  const chat: Chat = {
    id: chatId,
    kind: "bot",
    title: choice?.bot ?? "New bot",
    createdAt: now,
    updatedAt: now,
  };
  if (remote === null) {
    return {
      task,
      chat,
      initialMessage: text,
      deliveryUnconfirmed: false,
      factoryPending: false,
    };
  }

  const initialMessage: CreateChatInitialMessageV15 = {
    messageId: globalThis.crypto.randomUUID(),
    clientActionId: globalThis.crypto.randomUUID(),
    content: {
      type: "doc",
      content: text.split(/\r?\n/).map((line) => ({
        type: "paragraph",
        content: line ? [{ type: "text", text: line }] : [],
      })),
    },
    settings,
    sender: { type: "user", userId: remote.userId },
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
  };
  const repos = new Map<string, TaskRepoIdentifier>();
  for (const { repoIdentifier: repo } of folders) {
    if (repo) repos.set(`${repo.owner}/${repo.repo}`, repo);
  }
  const response = await request(remote, "epic.create", {
    owner: null,
    epic: {
      id: epicId,
      title,
      initialUserPrompt: text,
      status: "todo",
      createdBy: remote.userId,
      createdAt: now,
      updatedAt: now,
      version: CURRENT_EPIC_VERSION,
      specCount: 0,
      ticketCount: 0,
      storyCount: 0,
      reviewCount: 0,
    },
    repoIdentifiers: Array.from(repos.values()),
    workspaces: folders.map(({ workspacePath }) => ({ workspacePath })),
    chat: {
      chatId,
      hostId: remote.hostId,
      title: choice?.bot ?? "",
      parentId: null,
      workspaceMode: folders.length ? "inherit" : "folderless",
      worktreeIntent: folders.length
        ? {
            entries: folders.map((entry, i) => ({
              ...entry,
              isPrimary: i === 0,
            })),
          }
        : null,
      initialMessage,
    },
  });
  if (response.refusal)
    throw new CreateRefused(
      response.refusal.message + " " + response.refusal.remedy,
    );
  // From here on, failure cannot return the UI to a create button. A task
  // already exists, even when either follow-up operation fails.
  const [delivered, marked] = await Promise.all([
    response.initialTurnStarted === true ||
      confirmFirstMessage(remote, epicId, chatId, initialMessage).catch(
        () => false,
      ),
    kind !== "factory" || markFactory(remote, epicId),
  ]);
  return {
    task: marked ? task : { ...task, kind: "task" },
    chat,
    initialMessage: "",
    deliveryUnconfirmed: !delivered,
    factoryPending: !marked,
  };
}
