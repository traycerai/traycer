import { TriangleAlert, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { plural } from "@/lib/task-move/task-move-dependencies";
import {
  inMovePreview,
  isTargetAsleepOrOffline,
  type MoveFacts,
} from "@/lib/task-move/task-move-facts";
import {
  savedOn,
  taskMoveRefusalSentence,
} from "@/lib/task-move/task-move-overview";
import {
  CheckAgain,
  LabelledControl,
  WarningLine,
  type RecheckProps,
} from "./task-move-review-row";
import { Names } from "./task-move-comparison";
import type { SavedCopies } from "./use-saved-copies";
function SourceWarning({
  source,
  recipient,
}: {
  readonly source: MoveFacts["work"][number];
  readonly recipient: string | undefined;
}): ReactNode {
  if (source.state === "unlisted" && !recipient)
    return <strong>We couldn’t check this computer.</strong>;
  if (source.state === "unlisted")
    return <strong>We couldn't check {source.label || "a computer"}.</strong>;
  return (
    <span>
      {source.state === "outdated" ? (
        <>
          <strong>
            Traycer on {source.label ?? "the computer"} is too old.
          </strong>{" "}
          Update it there
        </>
      ) : (
        <>
          <strong>{source.label ?? "The computer"} is off.</strong> Turn it on
        </>
      )}{" "}
      <span className="@max-[31rem]:[@media(max-height:38rem)]:hidden">
        {recipient
          ? "to hand over everything as it is now."
          : "to move everything as it is now."}
      </span>
      <span className="hidden @max-[31rem]:[@media(max-height:38rem)]:inline">
        for all messages.
      </span>
    </span>
  );
}

function recipientWarning(
  copy: SavedCopies["copies"][number],
  recipient: string,
): string {
  if (copy.date === null) return `${copy.title} has to sync first.`;
  if (copy.sources.some((source) => source.state === "unlisted"))
    return `If ${recipient} takes ${copy.title} ${savedOn(copy.date)}, its newer messages are lost for good.`;
  return `Otherwise ${recipient} can take ${copy.title} ${savedOn(copy.date)}. Its newer messages are lost for good.`;
}

export function SavedWarning({
  saved,
  recipient,
  ...check
}: RecheckProps &
  (
    | { readonly saved: SavedCopies; readonly recipient?: never }
    | {
        readonly saved: Pick<SavedCopies, "copies">;
        readonly recipient: string;
      }
  )): ReactNode {
  const hosts = new Map(
    saved.copies.flatMap((copy) =>
      copy.sources.map((c) => [c.hostId, c] as const),
    ),
  );
  return (
    <div className="mb-2 space-y-2 rounded-lg border border-warning/30 bg-warning/10 p-3.5 text-sm text-foreground [&_label>span:last-child]:text-warning-foreground [@media(max-height:38rem)]:mb-0 [@media(max-height:38rem)]:space-y-0.5 [@media(max-height:38rem)]:px-2 [@media(max-height:38rem)]:py-1 @max-[31rem]:[@media(max-height:38rem)]:text-ui-xs">
      <div className="flex items-center justify-between gap-2 @max-[31rem]/inline:flex-col @max-[31rem]/inline:items-start @min-[31rem]/inline:leading-4.5">
        <div className="min-w-0 flex-1">
          {[...hosts.values()].map((c) => (
            <div key={c.hostId} className="flex items-start gap-2.5">
              <TriangleAlert
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
              />
              <SourceWarning source={c} recipient={recipient} />
            </div>
          ))}
        </div>
        <CheckAgain {...check} />
      </div>
      <div className="space-y-2 pl-6 [@media(max-height:38rem)]:pl-0">
        {saved.copies.map((copy) =>
          recipient !== undefined ? (
            <p
              key={copy.key}
              className="text-[0.8125rem] leading-4.5 text-warning-foreground"
            >
              {recipientWarning(copy, recipient)}
            </p>
          ) : (
            <LabelledControl
              key={copy.key}
              label={`Move ${copy.title} ${savedOn(copy.date)}`}
              sub={
                <>
                  Its newer messages are lost for good.
                  <span className="@max-[31rem]:[@media(max-height:38rem)]:hidden">
                    {" "}
                    Files stay on {copy.files}.
                  </span>
                </>
              }
              testId={undefined}
              control={{
                kind: "checkbox",
                checked: saved.checked.has(copy.key),
                disabled: check.locked,
                onToggle: () => saved.toggle(copy.key),
              }}
            />
          ),
        )}
      </div>
    </div>
  );
}

function permanentLoss(facts: MoveFacts): string | null {
  const access = !!facts.access.losses?.length;
  if (facts.access.shareLinkStops) return access ? "access and links" : "links";
  return access ? "access" : null;
}

function refusalOf(
  facts: MoveFacts,
  computerError: string | null,
): string | null {
  const explainedAtComputer =
    computerError !== null &&
    facts.ready.missing.some(
      (item) =>
        item.kind === "chat" && item.problem.reason === "on-target-computer",
    );
  for (const item of facts.ready.missing) {
    if (
      explainedAtComputer &&
      item.kind === "refusal" &&
      item.code === "CHAT_NOT_MOVABLE"
    )
      continue;
    if (
      explainedAtComputer &&
      item.kind === "chat" &&
      item.problem.reason === "on-target-computer"
    )
      continue;
    if (item.kind === "refusal" && item.code !== "TARGET_HOST_INVALID")
      return taskMoveRefusalSentence(item.code, facts.teamName);
    if (item.kind === "target")
      return "There’s no computer to move the bots to.";
    if (item.kind === "owner-clash")
      return "Another bot has the same ID. Leave one behind to continue.";
    if (item.kind === "chat" && !item.tree.canStay)
      return `${item.problem.chat.title} can’t move right now.`;
  }
  return null;
}

export function MoveWarnings({
  facts,
  saved,
  computerError,
  reviewError,
  ...check
}: RecheckProps & {
  readonly reviewError: string | null;
  readonly computerError: string | null;
  readonly facts: MoveFacts;
  readonly saved: SavedCopies;
}): ReactNode {
  const refusal = reviewError ?? refusalOf(facts, computerError);
  const shells = new Set(
    facts.runningShells.map((c) => c.ownerUserId + "\n" + c.chatId),
  );
  const running = facts.trees
    .filter((t) =>
      t.members.some((c) => shells.has(c.ownerUserId + "\n" + c.chatId)),
    )
    .map((t) => t.root.title);
  const off =
    !computerError &&
    facts.target &&
    isTargetAsleepOrOffline(facts.target) &&
    facts.trees.some(inMovePreview);
  const privateTrees =
    facts.direction === "team-to-person"
      ? []
      : facts.trees.filter(
          (t) =>
            (t.fate.kind === "current" || t.fate.kind === "saved") &&
            t.privateChildren > 0,
        );

  return (
    <>
      {saved.copies.length > 0 && <SavedWarning saved={saved} {...check} />}
      {refusal ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2"
          data-testid="task-move-blocker"
        >
          <WarningLine>{refusal}</WarningLine>
          <CheckAgain {...check} />
        </div>
      ) : null}
      {privateTrees.map((t) => (
        <WarningLine key={`${t.root.ownerUserId}\n${t.root.chatId}`}>
          {facts.teamName} will see{" "}
          {plural(t.privateChildren, "private chat", "private chats")} of{" "}
          {t.root.title}
        </WarningLine>
      ))}
      {running.length > 0 && (
        <WarningLine>
          Running commands stop for{" "}
          <Names names={running} count={`${String(running.length)} bots`} />.
          Cancelling won’t restart them.
        </WarningLine>
      )}
      {off ? (
        <div className="hidden [@media(max-height:38rem)]:block">
          <WarningLine>
            {facts.target.label} is off. Bots wait until it’s on.
          </WarningLine>
        </div>
      ) : null}
    </>
  );
}

export function PermanentWarning({
  facts,
}: {
  readonly facts: MoveFacts;
}): ReactNode {
  const loss = permanentLoss(facts);
  return (
    <div className="flex shrink-0 items-start gap-2 @max-[31rem]:leading-4">
      <Undo2 aria-hidden className="mt-0.25 size-3.75 shrink-0" />
      <p>
        {facts.selection?.count !== 0 && (
          <strong className="font-semibold text-foreground">
            Earlier bot changes can’t be undone after the move.{" "}
          </strong>
        )}
        {loss ? `Moving it back won’t restore ${loss}. ` : null}The task is
        read-only while it moves.
      </p>
    </div>
  );
}
