import { app } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { TakenPressStorage } from "@traycer-clients/shared/platform/webhook-link";
import { createJsonFileStore } from "./json-file-store";

function storePath(): string {
  return join(app.getPath("userData"), "webhook-link-presses.json");
}

function parsePresses(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The Webhook tile's taken presses, kept for the next start of the app. */
export function webhookLinkPressStorage(): TakenPressStorage {
  const store = createJsonFileStore<string>(storePath(), "", parsePresses);
  return {
    read: () => {
      try {
        return parsePresses(JSON.parse(readFileSync(storePath(), "utf8")));
      } catch {
        return null;
      }
    },
    write: (text) => void store.save(text),
  };
}
