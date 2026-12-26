import { useState } from "react";
import { DEFAULT_COLLABORATOR_ROLE } from "@/lib/epic-collaborator-roles";
import {
  inviteKey,
  parseInviteIdentifier,
  validateInviteInput,
  type ParsedInviteIdentifier,
  type QueuedInvite,
} from "@/lib/epic-invites";
import type { InviteCardProps, InviteIdentifiers } from "./invite-card";

/** An invite card's own state: what is typed, and the invites not yet sent. */
export function useInviteQueue(input: {
  readonly identifiers: InviteIdentifiers;
  /** Email addresses already invited, which the queue does not take again. */
  readonly invitedEmails: ReadonlyArray<string>;
  readonly canInvite: boolean;
  readonly isPending: boolean;
  /** Answers the keys of the invites that were sent; the rest stay queued. */
  readonly onSend: (
    queued: ReadonlyArray<QueuedInvite>,
  ) => Promise<ReadonlySet<string>>;
}): InviteCardProps {
  const { identifiers, invitedEmails, canInvite, isPending, onSend } = input;
  const [typed, setTyped] = useState("");
  const [queued, setQueued] = useState<ReadonlyArray<QueuedInvite>>([]);

  const drop = (inviteKeys: ReadonlySet<string>): void => {
    setQueued((current) =>
      current.filter((invite) => !inviteKeys.has(inviteKey(invite))),
    );
  };
  const invited = new Set(
    invitedEmails.map((email) =>
      inviteKey({ identifier: email, identifierType: "email" }),
    ),
  );
  // An invite can be stored without its send saying so (no reply came back).
  if (queued.some((invite) => invited.has(inviteKey(invite)))) drop(invited);
  const parsed = acceptedInvite(typed, identifiers);
  const alreadyInvited = parsed !== null && invited.has(inviteKey(parsed));
  const { inputError, canAddInvite } = alreadyInvited
    ? { inputError: "Already invited.", canAddInvite: false }
    : validateInviteInput({
        parsedInvite: parsed,
        queuedInvites: queued,
        isInvitePending: isPending || !canInvite,
      });
  const canSendInvites = canInvite && queued.length > 0 && !isPending;

  return {
    identifiers,
    inviteInput: typed,
    inputError,
    queuedInvites: queued,
    isPending,
    canAddInvite,
    canSendInvites,
    onInputChange: setTyped,
    onAddToQueue: () => {
      if (!canAddInvite || parsed === null) return;
      setTyped("");
      setQueued((current) => [
        ...current,
        { ...parsed, role: DEFAULT_COLLABORATOR_ROLE },
      ]);
    },
    onRemoveFromQueue: (invite) => drop(new Set([inviteKey(invite)])),
    onSendInvites: () => {
      if (!canSendInvites) return;
      void onSend(queued).then(drop);
    },
  };
}

function acceptedInvite(
  typed: string,
  identifiers: InviteIdentifiers,
): ParsedInviteIdentifier | null {
  const parsed = parseInviteIdentifier(typed);
  return identifiers === "email" && parsed?.identifierType !== "email"
    ? null
    : parsed;
}
