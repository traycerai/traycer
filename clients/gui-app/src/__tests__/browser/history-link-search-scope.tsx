import { armHistoryModalScope } from "@/lib/history-scope-handoff";
import { parseHistorySearch } from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";

/**
 * The History modal as a `/epics` link opens it: the link's search is in the
 * history search store and its scope is armed before the modal mounts. The
 * rest is `settings-modal-only.tsx`, imported only once both are set, because
 * importing it mounts the page. Parameters: `historyQuery`, `historyScope`
 * (`all`, `tasks` or `messages`), plus that fixture's `kind` and `theme`.
 */
const params = new URLSearchParams(window.location.search);
const scope = params.get("historyScope");
useHistorySearchStore.setState({
  search: parseHistorySearch({ historyQuery: params.get("historyQuery") }),
});
armHistoryModalScope(scope === "tasks" || scope === "messages" ? scope : "all");

void import("./settings-modal-only");
