import type { ReactNode } from "react";
import { ChangePickedTo } from "@/components/chat-role-change/change-picked-to";
import { RoleChangeHeading } from "@/components/chat-role-change/role-change-heading";
import type { ChatPicking } from "@/components/chat-role-change/use-chat-picking";
import { Button } from "@/components/ui/button";
import {
  useHeadingWord,
  type HeadingWord,
} from "@/lib/chat-role-change/role-change-store";
import { countOf } from "@/lib/task-bots/bot-rules-copy";

/** How many chats are picked together, or else how the last change went. */
export function ChatsHeading(props: {
  readonly epicId: string;
  readonly picking: ChatPicking;
}): ReactNode {
  const { epicId, picking } = props;
  const word = useHeadingWord(epicId);
  const count =
    picking.areLatest && picking.picked.length > 0
      ? `${String(picking.picked.length)} selected`
      : null;
  const words = count ?? wordsForSeveral(word);
  return (
    <>
      <span role="status" className="sr-only">
        {words}
      </span>
      {words === null ? (
        <RoleChangeHeading epicId={epicId} />
      ) : (
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden
            className={count === null ? undefined : "text-foreground"}
          >
            {words}
          </span>
          {count === null ? null : (
            <ChangePickedTo
              epicId={epicId}
              picking={picking}
              onChange={() => undefined}
            >
              <Button type="button" variant="underlined" size="inline">
                Change to…
              </Button>
            </ChangePickedTo>
          )}
        </div>
      )}
    </>
  );
}

function wordsForSeveral(word: HeadingWord | null): string | null {
  if (word?.stopped === "too-many") return "Too many at once. Pick fewer.";
  if (word?.stopped === "picked-together")
    return "Couldn't change them together.";
  const others = word?.done?.others.length ?? 0;
  return others === 0 ? null : `${countOf(others + 1, "chat")} changed`;
}
