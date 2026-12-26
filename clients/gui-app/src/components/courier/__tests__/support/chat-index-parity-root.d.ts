interface FixtureChat {
  readonly head: {
    readonly messageShards: readonly { readonly sha256: string }[];
    readonly eventShards: readonly { readonly sha256: string }[];
  };
  readonly parts: ReadonlyMap<
    string,
    {
      readonly shard: {
        readonly messages: readonly {
          readonly raw: import("@traycer/protocol/persistence/epic/messages").Message;
        }[];
        readonly events: readonly {
          readonly raw: import("@traycer/protocol/persistence/epic/chat-events").ChatEvent;
        }[];
      };
    }
  >;
}

interface IndexReader {
  readRange(request: unknown): Promise<{
    readonly messages: readonly Message[];
    readonly events: readonly ChatEvent[];
  }>;
  forFocused(ruleVersion: number): IndexReader;
}

declare module "@parity/root/at-rest-fake" {
  export class FakeChatServer {
    constructor(fixture: FixtureChat);
    view(
      viewer: string,
      request: { readonly taskId: string; readonly chatId: string },
    ): Promise<
      | {
          readonly ok: true;
          readonly body: {
            readonly chat: unknown;
            readonly partKeyPrefix: string;
            readonly index: {
              readonly orderGeneration: number;
              readonly indexRevision: number;
              readonly rowCount: number;
              readonly builtFromHeadSha256: string;
              readonly builtFromHeadJson: string;
              readonly derived: unknown;
            } | null;
          };
        }
      | { readonly ok: false; readonly body?: unknown }
    >;
  }

  export class FakePartReader {
    constructor(fixture: FixtureChat);
  }
}

declare module "@parity/root/chat-fixtures" {
  export const FIXTURE_CHAT_ID: string;
  export const FIXTURE_TASK_ID: string;
}

declare module "@parity/root/index-fixtures" {
  export interface ChatIndexParityFixture {
    readonly fixture: FixtureChat;
    readonly fold: unknown;
  }
  export function chatIndexParityFixture(
    id: "chat3" | "chat4" | "chat5",
  ): ChatIndexParityFixture;
  export function chatIndexSplitMessageFixture(): {
    readonly fixture: FixtureChat;
  };
}

declare module "@parity/root/at-rest-index" {
  import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
  import type { Message } from "@traycer/protocol/persistence/epic/messages";

  export class AtRestIndexReader implements IndexReader {
    constructor(source: unknown, partReader: unknown, view: unknown);
    readRange(request: unknown): Promise<{
      readonly messages: readonly Message[];
      readonly events: readonly ChatEvent[];
    }>;
    forFocused(ruleVersion: number): AtRestIndexReader;
  }
  export function atRestViewOf(input: unknown): unknown | null;
  export function serverRowSource(
    server: unknown,
    viewer: () => string,
    view: unknown,
  ): unknown;
}

declare module "@parity/root/focused-chat-server" {
  import { FakeChatServer } from "@parity/root/at-rest-fake";

  export class FocusedChatServer extends FakeChatServer {
    constructor(fixture: FixtureChat, fold: unknown, focusedEpoch: number);
    readonly pointer: { readonly focused?: unknown };
  }
}

declare module "@parity/root/host-snapshot" {
  import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
  import type { Message } from "@traycer/protocol/persistence/epic/messages";

  export function hostParitySnapshot(
    fixture: FixtureChat,
    request: unknown,
    source: {
      readonly messages: readonly Message[];
      readonly events: readonly ChatEvent[];
    },
  ): Promise<{
    readonly detailedRanges: readonly {
      readonly request: unknown;
      readonly range: {
        readonly messages: readonly Message[];
        readonly events: readonly ChatEvent[];
      };
    }[];
    readonly focusedBodyRanges: ReadonlyMap<
      string,
      {
        readonly messages: readonly Message[];
        readonly events: readonly ChatEvent[];
      }
    >;
    readonly focusedEntries: readonly {
      readonly unitKey: string;
      readonly skeleton: { readonly rowId: string };
    }[];
    readonly focusedRows: readonly { readonly rowId: string }[];
  }>;
}
