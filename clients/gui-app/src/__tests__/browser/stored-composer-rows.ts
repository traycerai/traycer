import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import { isJsonContent, isRecord } from "@/lib/editor/prosemirror-json";
import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { recordMapStoragePrefix } from "@/lib/persist/keys";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";

/** The exact committed row and any other location that could hold a stray copy. */
export function storedComposerRows(
  userId: string,
  address: ChatDraftAddress,
): Promise<{
  row: string | null;
  other: string[];
}> {
  return requireAccountStorageLock(() => {
    // Read the committed bytes. A store rehydrate could finish a pending write.
    const key = stampDraftKey(userId, chatDraftKey(address));
    const location = phoneDraftRowKey(
      COMPOSER_DRAFTS_KEY,
      userId,
      "drafts",
      key,
    );
    const prefix = recordMapStoragePrefix(COMPOSER_DRAFTS_KEY);
    const other: string[] = [];
    for (const name of Object.keys(localStorage)) {
      if (
        name === location ||
        (name !== COMPOSER_DRAFTS_KEY && !name.startsWith(prefix))
      )
        continue;
      const bytes = localStorage.getItem(name);
      if (bytes !== null && bytes !== "null") other.push(name, bytes);
    }
    const raw = localStorage.getItem(location);
    if (raw === null || raw === "null") return { row: null, other };
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      !isRecord(value.state) ||
      !isRecord(value.state.drafts) ||
      Object.keys(value.state.drafts).length !== 1 ||
      !isRecord(value.state.drafts[key]) ||
      !isJsonContent(value.state.drafts[key].content, 0)
    ) {
      throw new Error("Stored composer row does not match its owner and chat");
    }
    return { row: JSON.stringify(value.state.drafts[key].content), other };
  });
}
