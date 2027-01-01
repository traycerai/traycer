import { createFileRoute, redirect } from "@tanstack/react-router";
import { normalizeEpicFocusSearch } from "./epic-route-search";

/** The task address older builds made. It opens the same task at `/task`. */
export const Route = createFileRoute("/epics/$epicId/$tabId")({
  validateSearch: (search: Record<string, unknown>) =>
    normalizeEpicFocusSearch(search),
  // It only redirects, to a page the tabs draw: no loading screen here either.
  pendingMs: Infinity,
  beforeLoad: ({ params, search }) => {
    redirect({
      to: "/task/$epicId/$tabId",
      params,
      search,
      hash: true,
      replace: true,
      throw: true,
    });
  },
});
