import type { ChatProjection } from "@/stores/epics/open-epic/types";

export interface LargeTaskControl {
  readonly roleRequests: () => readonly {
    method: "supported" | "preview" | "change";
    chatIds: readonly string[];
  }[];
  readonly replace: (chats: readonly ChatProjection[]) => void;
  readonly onlyLargeBot: () => void;
  readonly archiveParentTask: () => void;
  readonly openAll: () => void;
  readonly openFirst: () => void;
  readonly makeBot: (chatId: string) => void;
  readonly makeManyBots: (count: number) => void;
  readonly takeAway: (chatId: string) => void;
  readonly removeFirstWorkers: (count: number) => void;
  readonly setArchived: (chatId: string, archived: boolean) => void;
  readonly nameMany: (count: number) => void;
  readonly updateTitle: (chatId: string, title: string) => void;
  readonly markDone: (chatId: string) => void;
  readonly markManyChanging: (count: number) => void;
  readonly refuse: (chatId: string) => void;
  readonly refuseLong: (chatId: string) => void;
  readonly turnIntoWait: () => void;
  readonly turnIntoLesson: () => void;
}

declare global {
  interface Window {
    __largeTask: LargeTaskControl;
  }
}
