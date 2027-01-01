import type { SendQueuedInvitesResult } from "@/hooks/epic/use-epic-send-queued-invites-mutation";
import { formatInviteLabel } from "@/lib/epic-invites";

/**
 * What to tell the sender about the entries that stay queued, in one message,
 * or `null` when every entry was sent. Addresses and handles are grouped so
 * that many of them read as one sentence each.
 */
export function inviteProblemsMessage(
  result: Pick<
    SendQueuedInvitesResult,
    "missedInvites" | "unlistedInvites" | "failedInvites"
  >,
): string | null {
  const sentences: string[] = [];
  const missedEmails = result.missedInvites.filter(
    (invite) => invite.identifierType === "email",
  );
  const missedHandles = result.missedInvites.filter(
    (invite) => invite.identifierType !== "email",
  );
  if (missedEmails.length > 0) {
    sentences.push(
      `No Traycer account found for ${labels(missedEmails)}. Check the address or ask them to sign up with it, then invite them again.`,
    );
  }
  if (missedHandles.length > 0) {
    sentences.push(
      `No match for ${labels(missedHandles)}. Ask for their Traycer email.`,
    );
  }
  if (result.unlistedInvites.length > 0) {
    sentences.push("Check the address and whether they’ve joined Traycer.");
  }
  if (result.failedInvites.length > 0) {
    sentences.push(`Couldn't invite ${labels(result.failedInvites)}`);
  }
  return sentences.length === 0 ? null : sentences.join(" ");
}

function labels(invites: SendQueuedInvitesResult["failedInvites"]): string {
  return invites.map(formatInviteLabel).join(", ");
}
