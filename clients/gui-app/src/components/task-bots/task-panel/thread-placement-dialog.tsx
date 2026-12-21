import { useState } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useThreadPlacement,
  useThreadPlacementSupported,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

function placementSource(
  chats: Readonly<Record<string, ChatProjection>>,
  chatId: string,
) {
  const chat = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  return chat?.chatKind === "thread" ? chat : null;
}

function destinations(
  source: ChatProjection,
  chats: Readonly<Record<string, ChatProjection>>,
) {
  const children = new Map<string, string[]>();
  for (const row of Object.values(chats)) {
    if (row.threadOf !== source.threadOf || !row.originThreadId) continue;
    const ids = children.get(row.originThreadId) ?? [];
    ids.push(row.id);
    children.set(row.originThreadId, ids);
  }
  const excluded = new Set([source.id]);
  for (const id of excluded)
    for (const child of children.get(id) ?? []) excluded.add(child);
  const current = source.originThreadId ?? source.threadOf;
  const eligible = (row: ChatProjection) =>
    row.hostId === source.hostId &&
    row.userId === source.userId &&
    row.ownedByViewer &&
    !row.external &&
    !row.pendingMove &&
    row.archivedAt === null;
  return Object.values(chats).filter((row) => {
    if (!eligible(row) || excluded.has(row.id) || row.id === current)
      return false;
    if (row.chatKind === "bot") return true;
    const bot = row.threadOf ? chats[row.threadOf] : undefined;
    return (
      row.chatKind === "thread" && bot?.chatKind === "bot" && eligible(bot)
    );
  });
}

export function ThreadPlacementDialog({
  epicId,
  chatId,
  title,
  action,
  close,
}: {
  readonly epicId: string;
  readonly chatId: string;
  readonly title: string;
  readonly action: "move" | "promote";
  readonly close: () => void;
}) {
  const chats = useEpicStore((state) => state.chats.byId);
  const source = placementSource(chats, chatId);
  const [selected, select] = useState("");
  const mutation = useThreadPlacement();
  const supported = useThreadPlacementSupported(source?.hostId ?? null);
  if (!supported || !source) return null;
  const promote = action === "promote";
  const choices = promote ? [] : destinations(source, chats);
  const ready = promote || choices.some((row) => row.id === selected);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <PlacementHeader promote={promote} title={title} />
        {!promote && (
          <div className="flex max-h-[45vh] flex-col gap-1 overflow-y-auto">
            {choices.length === 0 && (
              <p>No other bots or threads available on this computer.</p>
            )}
            {choices.map((row) => (
              <Button
                key={row.id}
                variant={selected === row.id ? "secondary" : "ghost"}
                className="justify-start"
                aria-pressed={selected === row.id}
                onClick={() => select(row.id)}
              >
                <span className="truncate">
                  {row.threadOf
                    ? (chats[row.threadOf]?.title || "Untitled bot") + " / "
                    : "Bot · "}
                  {row.title || "Untitled"}
                </span>
              </Button>
            ))}
          </div>
        )}
        {mutation.isPending ? (
          <p role="status">Waiting for active turns to finish…</p>
        ) : null}
        {mutation.data?.updated === false && (
          <p role="alert">This thread could not be moved.</p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {mutation.isPending ? "Close" : "Cancel"}
          </Button>
          <Button
            disabled={!ready || mutation.isPending}
            onClick={() =>
              mutation.mutate(
                {
                  hostId: source.hostId,
                  epicId,
                  chatId,
                  threadAction: action,
                  newParentId: promote ? null : selected,
                },
                {
                  onSuccess: (result) => {
                    if (result.updated) close();
                  },
                },
              )
            }
          >
            {mutation.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {promote ? "Make bot" : "Move thread"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PlacementHeader({
  promote,
  title,
}: {
  readonly promote: boolean;
  readonly title: string;
}) {
  return (
    <DialogHeader>
      <DialogTitle>
        {promote ? `Make “${title}” a bot?` : `Move “${title}”`}
      </DialogTitle>
      <DialogDescription>
        {promote
          ? "This thread will become an independent bot. Its nested threads will stay with it. You can’t turn it back into a thread."
          : "Nested threads move with this thread. They’ll use the destination bot’s instructions and skills."}
      </DialogDescription>
    </DialogHeader>
  );
}
