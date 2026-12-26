import { chatFindSegmentUnitId } from "@/components/chat/chat-find";
import { useCourierDisclosure } from "@/components/courier/use-courier-disclosure";
import {
  type CardFind,
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";

/**
 * Whether the reader opened a run of failures, by its first one: the same for
 * its card and its line, so the one opens as the other was left.
 */
export function useFailuresOpen(firstErrorId: string): {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  /** How find holds the run open, for the row its match is in. */
  readonly find: CardFind | null;
} {
  const unitId = chatFindSegmentUnitId(firstErrorId);
  const find = useCardFind(unitId);
  const [open, setOpen] = useOpenedByFind(
    find,
    useCourierDisclosure(`courier-failures:${firstErrorId}`),
  );
  return { open, setOpen, find };
}
