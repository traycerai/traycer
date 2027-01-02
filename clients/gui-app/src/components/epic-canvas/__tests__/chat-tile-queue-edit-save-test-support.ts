import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, vi } from "vitest";
import { cleanUpQueueEditTileTest } from "./chat-tile-queue-edit-harness";
import { resetQueueEditRowTile } from "./chat-tile-queue-edit-row-test-support";
import { drawQueueAsRows } from "./queue-rows-test-support";

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));

beforeEach(drawQueueAsRows);
beforeEach(resetQueueEditRowTile);
afterEach(cleanUpQueueEditTileTest);
