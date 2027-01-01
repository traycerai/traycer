import { DOOR_STATE_TITLES } from "@/lib/host/door-state-titles";
import type { DoorStateCoverVariant } from "@/lib/host/window-narration";

export interface DoorCoverCopy {
  readonly title: string;
  readonly description: string;
}

const DOOR_COVER_COPY: Readonly<
  Record<Exclude<DoorStateCoverVariant["kind"], "host-claimed">, DoorCoverCopy>
> = {
  "token-unavailable": {
    title: DOOR_STATE_TITLES["token-unavailable"],
    description: "We'll try again. Your draft is saved.",
  },
  "keys-unavailable": {
    title: "This computer needs to connect once before it can verify access",
    description: "Check its connection, then retry.",
  },
  "clock-skew": {
    title: "This computer's date or time appears incorrect",
    description: "Enable automatic date and time on that computer, then retry.",
  },
  "token-expired": {
    title: DOOR_STATE_TITLES["token-expired"],
    description:
      "Connect to the internet and retry. Work already started remains on this computer.",
  },
  "enrolment-broken": {
    title: "This computer's connection to the team needs repair",
    description:
      "Ask a team administrator to restore it. Work is still stored here.",
  },
  "membership-removed": {
    title: "You no longer have access to this team's computer",
    description: "Work you started continues for the team.",
  },
  "nobody-signed-in": {
    title: "Nobody is signed in on this computer",
    description: "Sign in on it to use it from here.",
  },
  "team-membership-required": {
    title: "This computer belongs to a team",
    description:
      "This account is not a member. Switch accounts to use Traycer here.",
  },
  "not-admitted": {
    title: "This account cannot access this computer",
    description: "Switch accounts to use it.",
  },
};

export function doorCoverCopy(
  variant: DoorStateCoverVariant,
  offersSignInAgain: boolean,
): DoorCoverCopy {
  if (offersSignInAgain) {
    return {
      ...DOOR_COVER_COPY["not-admitted"],
      description: "Sign in again. If that doesn't work, switch accounts.",
    };
  }
  if (variant.kind === "host-claimed") {
    return {
      title: `${variant.claimantName} claimed this computer`,
      description: `It no longer belongs to ${variant.teamName}.`,
    };
  }
  return DOOR_COVER_COPY[variant.kind];
}
