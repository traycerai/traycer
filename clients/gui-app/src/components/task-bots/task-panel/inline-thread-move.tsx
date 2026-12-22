import { usePanelSetAside } from "./use-panel-set-aside";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  useThreadPlacement,
  useThreadPlacementSupported,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { threadDestination } from "./use-thread-drop";

export function ThreadMovePending() {
  return (
    <span role="status" className="inline-flex items-center gap-1 text-ui-sm">
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
      />
      <span className="sr-only">Moving thread</span>
    </span>
  );
}

function focusDestination(select: HTMLSelectElement | null) {
  select?.focus({ preventScroll: true });
}

export function InlineThreadMove({
  epicId,
  chatId,
  close,
  cancel,
}: {
  epicId: string;
  chatId: string;
  close: () => void;
  cancel: () => void;
}) {
  const isSetAside = usePanelSetAside();
  const handle = useOpenEpicHandle();
  const chats = useEpicStore((state) => state.chats.byId);
  const chat = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  const hostId = chat?.hostId;
  const supported = useThreadPlacementSupported(hostId ?? null);
  const mutation = useThreadPlacement();
  const source = hostId
    ? { hostId, nodeId: chatId, ownerUserId: chat.userId }
    : null;
  const choices =
    source && supported
      ? Object.values(chats).filter((row) =>
          threadDestination(
            handle.store.getState(),
            source,
            row.id,
            isSetAside,
          ),
        )
      : [];
  return (
    <div className="flex w-full items-center gap-1">
      <select
        ref={focusDestination}
        className="min-w-0 flex-1 bg-background text-ui-sm"
        aria-label="Move thread to"
        disabled={!choices.length || mutation.isPending}
        value={mutation.isPending ? (mutation.variables.newParentId ?? "") : ""}
        onChange={(event) => {
          const newParentId = event.target.value;
          if (
            !source ||
            !supported ||
            !threadDestination(
              handle.store.getState(),
              source,
              newParentId,
              isSetAside,
            )
          )
            return;
          mutation.mutate(
            {
              epicId,
              chatId,
              hostId: source.hostId,
              newParentId,
              threadAction: "move",
            },
            {
              onSuccess: (result) => {
                if (result.updated) close();
              },
            },
          );
        }}
      >
        <option disabled value="">
          {choices.length ? "Move thread to…" : "No destinations available"}
        </option>
        {choices.map((row) => (
          <option key={row.id} value={row.id}>
            {row.threadOf
              ? (chats[row.threadOf]?.title || "Untitled bot") + " / "
              : "Bot · "}
            {row.title || "Untitled"}
          </option>
        ))}
      </select>
      {mutation.isPending ? <ThreadMovePending /> : null}
      <Button variant="ghost" disabled={mutation.isPending} onClick={cancel}>
        Cancel
      </Button>
    </div>
  );
}
