import type { SandboxStatusTone } from "@/lib/sandboxes/sandbox-status-row";

/** The colour of a state's dot. */
export const SANDBOX_DOT_TONE: Record<SandboxStatusTone, string> = {
  success: "text-success-foreground",
  info: "text-info-foreground",
  warning: "text-warning-foreground",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

/** The states that need the person; every other one reads as plain text. */
export const SANDBOX_WORD_TONE: Record<SandboxStatusTone, string | null> = {
  success: null,
  info: null,
  muted: null,
  warning: "text-warning-foreground",
  destructive: "text-destructive",
};
