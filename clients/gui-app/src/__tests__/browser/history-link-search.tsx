import { parseHistorySearch } from "@/lib/history-search";
import { useHistorySearchStore } from "@/stores/home/history-search-store";

/**
 * The History modal as a `/epics` link opens it: the link's search is in the
 * history search store before the modal mounts. The rest is
 * `settings-modal-only.tsx`, imported only once it is set, because importing it
 * mounts the page. Parameters: `historyQuery`, plus that fixture's `kind` and
 * `theme`.
 */
const params = new URLSearchParams(window.location.search);
useHistorySearchStore.setState({
  search: parseHistorySearch({ historyQuery: params.get("historyQuery") }),
});

void import("./settings-modal-only");
