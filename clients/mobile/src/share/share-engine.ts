import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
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

  /** The chats of a task this person can write in: their own and their team's. */
  async chats(taskId: string): Promise<readonly ShareChat[]> {
    const [rows, computers] = await Promise.all([
      this.chatRows(await this.readingComputer(), taskId),
      this.computers.list(),
    ]);
    return rows
      .filter(
        (row) =>
          row.isOwnedByViewer && !row.isArchived && row.parentChatId === null,
      )
      .sort((a, b) => b.metadataUpdatedAt - a.metadataUpdatedAt)
      .map((row) => {
        const entry = computers.find(
          (computer) => computer.hostId === row.ownerHostId,
        );
        return {
          destination: {
            kind: "chat",
            taskId,
            chatId: row.identity.chatId,
            ownerUserId: row.identity.ownerUserId,
            hostId: row.ownerHostId,
          },
          title: row.title ?? "Untitled chat",
          computer: entry?.label ?? "Unavailable computer",
          online: entry !== undefined && !isOffline(entry),
          team: row.identity.ownerUserId !== this.signIn.userId,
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
    const choices = await this.signIn.choices();
    if (choices === null) throw signedOut();
    const { destination } = input;
    if (destination.kind === "tracy" && !choices.tracyEnabled) throw tracyOff();
    const chat =
      destination.kind === "tracy"
        ? await this.locateTracy()
        : await this.locateChat(destination);
    const transport = await this.computers.connect(chat.entry);
    await sendShare(transport.streamClient, {
      epicId: chat.taskId,
      chatId: chat.chatId,
      chatOwnerUserId: chat.ownerUserId,
      userId: this.signIn.userId,
      content: shareMessageContent(input.message),
      accountContext: choices.accountContext,
      ...input.ids,
    });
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

  private async chatRows(
    entry: RemoteHostDirectoryEntry,
    taskId: string,
  ): Promise<readonly CloudChatSummary[]> {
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
