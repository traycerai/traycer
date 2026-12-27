export {};
declare global {
  interface Window {
    deletedThread?: {
      remove: (reason: "deleted" | "revoked" | "moved" | "offline") => void;
      confirmRestore: () => void;
      deleteHere: () => Promise<void>;
      count: () => number;
      hasDraft: (
        kind: "message" | "picture" | "interview" | "answer",
      ) => boolean;
    };
  }
}
