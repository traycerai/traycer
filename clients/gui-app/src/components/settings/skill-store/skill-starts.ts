import type { LaterSkillsStart } from "@/hooks/skill-store/use-skill-settings-mutations";
import { skillModeLabel } from "@/lib/skill-store/skill-store-words";
import type { Choice } from "./choice-select";
import { noPullRequestsIn } from "./skill-dialog-words";

type OnOrOff = readonly [Choice<"on">, Choice<"off">];

function onOrOff(them: "them" | "it"): OnOrOff {
  return [
    {
      value: "on",
      label: "On from the start",
      inText: "on from the start",
      description: null,
      off: false,
    },
    {
      value: "off",
      label: `Off until you turn ${them} on`,
      inText: `off until you turn ${them} on`,
      description: null,
      off: false,
    },
  ];
}

/** Whether the skills that a followed repository adds later come in on. */
export const LATER_SKILLS_ON_OR_OFF = onOrOff("them");

/** The same of any one skill that is added, as Sources asks it. */
export const ADDED_SKILL_ON_OR_OFF = onOrOff("it");

export type FollowedStart = Exclude<LaterSkillsStart, "off">;

/** What the skills of a followed repository can start on. `name` is the repository's, for why agents can't open pull requests in it. */
export function followedStarts(
  name: string,
  mayPropose: boolean,
  described: Readonly<Record<FollowedStart, string>>,
): readonly Choice<FollowedStart>[] {
  const start = (
    value: FollowedStart,
    description: string,
    off: boolean,
  ): Choice<FollowedStart> => {
    const label = skillModeLabel(value);
    return { value, label, inText: label, description, off };
  };
  return [
    start("auto_update", described.auto_update, false),
    start(
      "auto_update_proposing",
      mayPropose ? described.auto_update_proposing : noPullRequestsIn(name),
      !mayPropose,
    ),
  ];
}
