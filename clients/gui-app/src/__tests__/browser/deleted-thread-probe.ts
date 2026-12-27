export const DRAFT_MESSAGE = "Please keep these notes for the on-call team.";

declare global {
  interface Window {
    deletedThread?: {
      disconnect: () => void;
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
