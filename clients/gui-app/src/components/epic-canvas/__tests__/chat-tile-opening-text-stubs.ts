/**
 * What the suites of a chat's text ahead of its first snapshot
 * (`chat-tile-opening-text*.test.tsx`) stub beside the paged tile. Import it
 * after `chat-tile-queue-edit-stubs`, before anything imports the tile.
 */
import { vi } from "vitest";
import type { ServiceRowProps } from "@/components/chat/service-rows/service-row-view";

const held = vi.hoisted(() => ({ asksHost: false }));
export const find: { asksHost: boolean } = held;

// Find's question to the host about the whole chat. Its client is not here.
vi.mock("@/components/chat/chat-find-index-source", () => ({
  ChatFindIndexSource: () => {
    held.asksHost = true;
    return null;
  },
}));

// The line of a service: it offers what the reader's role allows. Its account
// is not here.
vi.mock("@/components/chat/service-rows/service-rows", () => ({
  ServiceRowFor: ({ canEdit, children }: ServiceRowProps) =>
    children({
      added: null,
      standing: canEdit ? "Request new permissions" : "Kept out",
      add: null,
      leave: null,
    }),
}));

// The phone's message box, with the theme it reads.
vi.mock("@/components/home/mobile/composer-options-sheet", () => ({
  ComposerOptionsSheet: () => null,
}));
