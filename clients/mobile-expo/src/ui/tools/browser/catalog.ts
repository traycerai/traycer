import { withoutClosedBrowserCatalogTabs } from "@/hooks/browser/browser-catalog-closed-tabs";
import { call } from "../../../live/directory/rpc";
import { taskCatalogs } from "../task-catalog";

/** The browser tabs of a task on every computer. */
export const browserCatalog = taskCatalogs({
  catalog: "browser",
  async read(remote, taskId, signal) {
    const answer = await call(
      remote,
      "browser.catalog.read",
      { epicId: taskId },
      signal,
    );
    switch (answer.kind) {
      case "available":
        return { scope: "cloud", records: answer.snapshot.records };
      case "local-only":
      case "inaccessible":
        return { scope: answer.kind, records: [] };
      case "unavailable":
        return null;
    }
  },
  withoutClosed: (remote, taskId, records) =>
    withoutClosedBrowserCatalogTabs(remote.userId, taskId, records),
});
