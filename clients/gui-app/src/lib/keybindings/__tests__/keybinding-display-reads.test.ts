/// <reference types="node" />

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEST_FILE_DIR = path.dirname(fileURLToPath(import.meta.url));
const GUI_APP_SRC_DIR = path.resolve(TEST_FILE_DIR, "..", "..", "..");

const RAW_BINDING_READER_RE = /\b(?:useKeybindingStore|useBindingForAction)\b/;

/**
 * Every production file under `clients/gui-app/src` that mentions
 * `useKeybindingStore` or `useBindingForAction`, verified by reading the file.
 * Any display path must use `useShownChord` instead so browser-reserved chords
 * stay hidden everywhere.
 */
const ALLOWED_RAW_READERS: Readonly<Record<string, string>> = {
  "components/chat/chat-messages.tsx":
    "checks whether a pressed chord is a configured app keybinding (non-display)",
  "components/layout/bridges/reserved-browser-chords-bridge.tsx":
    "registers active bindings with the desktop shell",
  "components/sandbox/sandbox-frame.tsx":
    "forwards active bindings from sandboxed iframes",
  "components/settings/controls/chord-capture-core.tsx":
    "comment-only mention of useKeybindingStore",
  "components/settings/controls/chord-capture-input.tsx":
    "conflict checks while editing a binding in Settings",
  "components/settings/panels/keybindings-settings-panel.tsx":
    "Settings shows and edits the configured chord",
  "hooks/composer/use-dictation-hotkey.ts":
    "matches key events for the dictation hotkey",
  "hooks/notifications/use-notification-center.ts":
    "matches key events with the raw chord and returns advertisedChord for display",
  "lib/account-settings/settings-table.ts":
    "saves the person's own bindings with the account and puts them back",
  "lib/commands/sources/actions.source.ts":
    "reads all bindings and passes every row through advertisedChord",
  "lib/keybindings/dispatch.ts":
    "dispatches keyboard events against configured bindings",
  "providers/keybinding-provider.tsx":
    "matches keyboard events against configured bindings",
  "stores/settings/keybinding-store.ts":
    "defines useKeybindingStore, useBindingForAction, and useShownChord",
};

function walkProductionSourceFiles(dir: string, out: Array<string>): void {
  for (const entry of readdirSync(dir)) {
    if (entry === "__tests__" || entry === "test-support") continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkProductionSourceFiles(full, out);
      continue;
    }
    if (!/\.(?:ts|tsx)$/.test(entry) || /\.test\.(?:ts|tsx)$/.test(entry)) {
      continue;
    }
    out.push(full);
  }
}

describe("keybinding display-read census", () => {
  it("allows only non-display or audited files to mention useKeybindingStore or useBindingForAction", () => {
    const files: Array<string> = [];
    walkProductionSourceFiles(GUI_APP_SRC_DIR, files);

    const found = files
      .filter((file) => RAW_BINDING_READER_RE.test(readFileSync(file, "utf8")))
      .map((file) =>
        path.relative(GUI_APP_SRC_DIR, file).split(path.sep).join("/"),
      )
      .sort();

    const expected = Object.keys(ALLOWED_RAW_READERS).sort();
    const unexpected = found.filter((file) => !(file in ALLOWED_RAW_READERS));
    const stale = expected.filter((file) => !found.includes(file));

    expect(
      { unexpected, stale },
      "A new reader must use useShownChord for display, or be added to ALLOWED_RAW_READERS with a reason.",
    ).toEqual({ unexpected: [], stale: [] });

    const missingReason = Object.entries(ALLOWED_RAW_READERS)
      .filter(([, reason]) => {
        const trimmed = reason.trim();
        return trimmed.length < 20 || !trimmed.includes(" ");
      })
      .map(([file]) => file);

    expect(
      missingReason,
      "Each ALLOWED_RAW_READERS entry must explain why the file reads raw bindings.",
    ).toEqual([]);
  });
});
