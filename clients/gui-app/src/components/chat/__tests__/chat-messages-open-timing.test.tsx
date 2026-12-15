import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import { selectOpen } from "@/lib/perf/open-timing";
import {
  BOT,
  EPIC_ID,
  OLD_ROWS,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  cleanup();
  cleanUpOldHistoryEnvironment();
  vi.restoreAllMocks();
});

it("records the first paint of a retained chat only when it becomes visible", async () => {
  installOldHistoryEnvironment();
  const log = vi.spyOn(appLogger, "info");
  const selected = Date.now();
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - selected);
  selectOpen(EPIC_ID, BOT);
  const view = mount({
    ...scene(null, OLD_ROWS),
    courierSkin: false,
    visible: false,
  });
  await settle();
  expect(log).not.toHaveBeenCalledWith("[open-timing]", expect.anything());
  const shown = performance.now();
  view.update({ visible: true });
  await settle();
  expect(rowOf(OLD_ROWS[0].id)).not.toBeNull();
  expect(log).toHaveBeenCalledWith(
    "[open-timing]",
    expect.objectContaining({
      epicId: EPIC_ID,
      chatId: BOT,
      outcome: "painted",
      rowsPaintedMs: shown + 32,
      chatReused: true,
    }),
  );
});
