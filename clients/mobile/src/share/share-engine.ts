import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatKind } from "@traycer/protocol/host/bot/schemas";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  CURRENT_EPIC_VERSION,
  CURRENT_PHASE_VERSION,
} from "@traycer-clients/shared/epic/epic-version";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  ShareComputers,
  isOffline,
  isOwnComputer,
  type ShareNetwork,
} from "./share-computer";
import {
  ShareFailure,
  accountChanged,
  noAccess,
  signedOut,
  tracyOff,
} from "./share-failure";
import {
  isEmptyShare,
  shareMessageContent,
  type ShareMessage,
} from "./share-message";
import { sendShare, type ShareIds } from "./share-send";
import { ShareSignIn, type ShareItems } from "./share-sign-in";
import type { SharedContext } from "./shared-items";

const TASK_PAGE_SIZE = 30;

/**
 * Where a share goes, as the person picked it. Tracy is never an id: it is
 * found again from the account each time, so nothing stale can name another
 * chat.
 */
export type ShareDestination =
  | { readonly kind: "tracy" }
  | {
      readonly kind: "chat";
      readonly taskId: string;
      readonly chatId: string;
      readonly ownerUserId: string;
      readonly hostId: string;
    };

export interface ShareTask {
  readonly taskId: string;
  readonly title: string;
}

export interface ShareChat {
  readonly destination: Extract<ShareDestination, { kind: "chat" }>;
  readonly title: string;
  readonly computer: string;
  readonly online: boolean;
  /** The team's chat rather than the person's own. */
  readonly team: boolean;
}

interface LocatedChat {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly entry: RemoteHostDirectoryEntry;
}

/** A task's chat as either list gives it. */
interface ChatRow {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly title: string | null;
  /** `null` until the chat's computer has stated it. */
  readonly kind: ChatKind | null;
  readonly parentChatId: string | null;
  readonly updatedAt: number;
  readonly writable: boolean;
}

function cloudChatRow(row: CloudChatSummaryV17): ChatRow {
  return {
    chatId: row.identity.chatId,
    ownerUserId: row.identity.ownerUserId,
    hostId: row.ownerHostId,
    title: row.title,
    kind: row.chatKind ?? null,
    parentChatId: row.parentChatId,
    updatedAt: row.metadataUpdatedAt,
    writable: row.isOwnedByViewer && !row.isArchived,
  };
}

/** One share sheet's work, for the account it opened with. */
export class ShareEngine {
  private readonly computers: ShareComputers;

  private constructor(
    private readonly signIn: ShareSignIn,
    network: ShareNetwork,
  ) {
    this.computers = new ShareComputers(signIn, network);
  }

  static async open(
    items: ShareItems,
    network: ShareNetwork,
  ): Promise<ShareEngine> {
    return new ShareEngine(
      await ShareSignIn.open(items, network.authnBaseUrl),
      network,
    );
  }

  /** Who is sharing, and whether Tracy is theirs to pick. */
  async account(): Promise<{
    readonly userId: string;
    readonly tracyEnabled: boolean;
  }> {
    const choices = await this.signIn.choices();
    return {
      userId: this.signIn.userId,
      tracyEnabled: choices?.tracyEnabled === true,
    };
  }

  async tasks(
    query: string,
    cursor: string | null,
  ): Promise<{
    readonly tasks: readonly ShareTask[];
    readonly cursor: string | null;
  }> {
    // A list asked for anew also finds the computers turned on since.
    if (cursor === null && query.trim().length === 0) {
      this.computers.lookAgain();
    }
    const page = await this.computers.request(
      await this.readingComputer(),
      "epic.listTasks",
      {
        limit: TASK_PAGE_SIZE,
        ...(cursor === null ? {} : { cursor }),
        filters: query.trim().length === 0 ? null : { query: query.trim() },
        extensionPhaseVersion: CURRENT_PHASE_VERSION,
        extensionEpicVersion: CURRENT_EPIC_VERSION,
      },
    );
    return {
      tasks: page.tasks.flatMap(({ epic }) => {
        const light = epic?.light ?? null;
        return light === null
          ? []
          : [{ taskId: light.id, title: light.title || "Untitled task" }];
      }),
      cursor: page.hasMore ? (page.nextCursor ?? null) : null,
    };
  }

  /**
   * The chats of a task this person can write in, theirs and their team's:
   * bots and their threads, never the agents those started.
   */
  async chats(taskId: string): Promise<readonly ShareChat[]> {
    this.computers.lookAgain();
    const asked = await this.readingComputer();
    const rows = (await this.chatRows(asked, taskId)).map(cloudChatRow);
    const [chats, computers] = await Promise.all([
      // The cloud lists none for a task kept on one computer.
      rows.length > 0 ? rows : this.recordedChats(asked, taskId),
      this.computers.list(),
    ]);
    return chats
      .filter(
        (chat) =>
          chat.writable &&
          chat.kind !== "agent" &&
          (chat.kind !== null || chat.parentChatId === null),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((chat) => {
        const entry = computers.find(
          (computer) => computer.hostId === chat.hostId,
        );
        return {
          destination: {
            kind: "chat",
            taskId,
            chatId: chat.chatId,
            ownerUserId: chat.ownerUserId,
            hostId: chat.hostId,
          },
          title: chat.title || "Untitled chat",
          computer: entry?.label ?? "Unavailable computer",
          online: entry !== undefined && !isOffline(entry),
          team: chat.ownerUserId !== this.signIn.userId,
        };
      });
  }

  /**
   * Sends to `destination` and nowhere else. `userId` is the account the
   * content was shared under; anyone else signed in by now sends nothing.
   */
  async send(input: {
    readonly userId: string;
    readonly destination: ShareDestination;
    readonly message: ShareMessage;
    readonly ids: ShareIds;
  }): Promise<void> {
    if (input.userId !== this.signIn.userId) throw accountChanged();
    if (isEmptyShare(input.message)) {
      throw new ShareFailure("refused", "There's nothing to send.");
    }
    this.computers.lookAgain();
    const { destination } = input;
    await this.permitted(destination);
    const { chat, transport } = await this.reach(destination);
    await sendShare(transport.streamClient, {
      epicId: chat.taskId,
      chatId: chat.chatId,
      chatOwnerUserId: chat.ownerUserId,
      userId: this.signIn.userId,
      content: shareMessageContent(input.message),
      permitted: async () => {
        const { accountContext, runSettings } =
          await this.permitted(destination);
        return {
          accountContext,
          firstSettings:
            runSettings.byHostId[chat.entry.hostId] ?? runSettings.other,
        };
      },
      ...input.ids,
    });
  }

  /** The person's choices now, if they still are signed in and allow this. */
  private async permitted(
    destination: ShareDestination,
  ): Promise<SharedContext> {
    await this.signIn.bearer();
    const choices = await this.signIn.choices();
    if (choices === null) throw signedOut();
    if (destination.kind === "tracy" && !choices.tracyEnabled) throw tracyOff();
    return choices;
  }

  /** Nothing has gone out yet, so whatever fails here is a plain no. */
  private async reach(destination: ShareDestination) {
    try {
      const chat =
        destination.kind === "tracy"
          ? await this.locateTracy()
          : await this.locateChat(destination);
      return { chat, transport: await this.computers.connect(chat.entry) };
    } catch (error) {
      if (error instanceof ShareFailure) throw error;
      throw new ShareFailure(
        "offline",
        "Couldn't reach this chat's computer. Try again in a moment.",
      );
    }
  }

  close(): void {
    this.computers.close();
  }

  private async locateChat(
    destination: Extract<ShareDestination, { kind: "chat" }>,
  ): Promise<LocatedChat> {
    const entry = await this.computers.find(destination.hostId);
    if (entry === null) throw noAccess();
    return {
      taskId: destination.taskId,
      chatId: destination.chatId,
      ownerUserId: destination.ownerUserId,
      entry,
    };
  }

  /**
   * The person's own Tracy, asked of a computer of their own: a team's has
   * none. Its chat may run on another of their computers than the one asked.
   */
  private async locateTracy(): Promise<LocatedChat> {
    const { userId } = this.signIn;
    const own = (await this.computers.list()).filter((entry) =>
      isOwnComputer(entry, userId),
    );
    const asked = own.find((entry) => !isOffline(entry));
    if (asked === undefined) {
      throw new ShareFailure(
        "offline",
        "None of your computers is online. Turn one on, then try again.",
      );
    }
    const { epicId, botChatId } = await this.computers.request(
      asked,
      "epic.openAssistant",
      {},
    );
    if (epicId !== assistantTaskIdFor(userId)) throw noAccess();
    const row = (await this.chatRows(asked, epicId)).find(
      ({ identity }) =>
        identity.chatId === botChatId && identity.ownerUserId === userId,
    );
    // A chat just made may not be listed yet; the computer that made it has it.
    const entry =
      row === undefined
        ? asked
        : own.find((computer) => computer.hostId === row.ownerHostId);
    if (entry === undefined) throw noAccess();
    return { taskId: epicId, chatId: botChatId, ownerUserId: userId, entry };
  }

  private async recordedChats(
    entry: RemoteHostDirectoryEntry,
    taskId: string,
  ): Promise<readonly ChatRow[]> {
    const answer = await this.computers.request(entry, "epic.listChatRecords", {
      epicId: taskId,
      hasDocReplica: false,
      knownRevision: null,
      select: { kind: "without-agents" },
    });
    if (answer.kind !== "snapshot") return [];
    return answer.chats.map((row) => ({
      chatId: row.chatId,
      ownerUserId: row.ownerUserId,
      hostId: row.originHostId,
      title: row.title,
      kind: row.chatKind ?? null,
      parentChatId: row.parentChatId,
      updatedAt: row.updatedAt,
      // An `own` row with another owner is the team's.
      writable:
        !row.archived &&
        row.pendingMove !== true &&
        (row.ownerUserId === this.signIn.userId || row.origin === "own"),
    }));
  }

  private async chatRows(
    entry: RemoteHostDirectoryEntry,
    taskId: string,
  ): Promise<readonly CloudChatSummaryV17[]> {
    const answer = await this.computers.request(entry, "epic.listCloudChats", {
      taskId,
    });
    return answer.chats;
  }

  /** Any computer can read the account's lists; the person's own comes first. */
  private async readingComputer(): Promise<RemoteHostDirectoryEntry> {
    const online = (await this.computers.list()).filter(
      (entry) => !isOffline(entry),
    );
    const entry =
      online.find((computer) => isOwnComputer(computer, this.signIn.userId)) ??
      online.at(0);
    if (entry === undefined) {
      throw new ShareFailure(
        "offline",
        "None of your computers is online. Turn one on, then try again.",
      );
    }
    return entry;
  }
}
