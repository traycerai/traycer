import { CurrentDraftTarget } from "@/components/environments/draft-destination";
import { DestinationReaders } from "@/components/environments/task-destination";
import { use, useState, type ReactNode } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  teamFirstChatLine,
  type LandingOwnerTeam,
} from "@/components/home/composer/landing-owner-model";

/** The first-chat line under a team sandbox: who will read the first chat. */
export function LandingTeamChatLine(props: {
  readonly owner: LandingOwnerTeam | null;
  readonly hostId: string | null;
  readonly pending: boolean;
}): ReactNode {
  // Only the label may outlive an invalidated answer. A send still has to
  // wait for the new owner, even if both answers name the same team.
  const viewer = useAuthStore((state) => state.contextMetadata?.userId);
  const { hostId, owner, pending } = props;
  const [last, setLast] = useState({ viewer, hostId, owner });
  const same = last.viewer === viewer && last.hostId === hostId;
  const drawn = pending && same ? last.owner : owner;
  if (!same || drawn !== last.owner) setLast({ viewer, hostId, owner: drawn });
  const target = use(CurrentDraftTarget);
  if (target) return <DestinationReaders target={target} />;
  if (drawn === null) return null;
  return (
    <p
      className="m-0 px-1 text-ui-xs text-muted-foreground"
      data-testid="landing-team-first-chat-line"
    >
      {teamFirstChatLine(drawn.slug)}
    </p>
  );
}
