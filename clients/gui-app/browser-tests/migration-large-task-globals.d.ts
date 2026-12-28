export interface LargeTaskControl {
  readonly roleRequests: () => readonly {
    method: "supported" | "preview" | "change";
    chatIds: readonly string[];
  }[];
  readonly onlyLargeBot: () => void;
  readonly archiveParentTask: () => void;
  readonly openFirst: () => void;
  readonly appendWorker: () => void;
  readonly insertWorkerBefore: () => void;
  readonly makeBot: (chatId: string) => void;
  readonly takeAway: (chatId: string) => void;
  readonly removeFirstWorkers: (count: number) => void;
  readonly setArchived: (chatId: string, archived: boolean) => void;
  readonly nameMany: (count: number) => void;
  readonly updateTitle: (chatId: string, title: string) => void;
  readonly markDone: (chatId: string) => void;
  readonly markManyChanging: (count: number) => void;
  readonly refuse: (chatId: string) => void;
  readonly refuseLong: (chatId: string) => void;
  readonly turnIntoLesson: () => void;
}

declare global {
  interface Window {
    __largeTask: LargeTaskControl;
  }
}
