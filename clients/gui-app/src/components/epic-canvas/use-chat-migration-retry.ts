import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useChatMigrationRetryPending,
  useRetryChatMigration,
} from "@/lib/epic-selectors";

const RETRY_CHAT_MIGRATION_METHOD = "epic.retryChatMigration";

/** The chat migration's Try again, as a control offers it. */
export interface ChatMigrationRetry {
  /** The status lane's host serves Try again. */
  readonly available: boolean;
  /** A Try again sent on this binding has not been answered yet. */
  readonly pending: boolean;
  readonly onRetry: () => void;
}

/** Try again for the surrounding task, offered where its host serves it. */
export function useChatMigrationRetry(): ChatMigrationRetry {
  const pending = useChatMigrationRetryPending();
  const onRetry = useRetryChatMigration();
  const available = useHostSupportsMethod(
    useEpicSessionHostId(),
    RETRY_CHAT_MIGRATION_METHOD,
  );
  return { available, pending, onRetry };
}
