import { toast } from "sonner";
import type {
  Author,
  SkillInUse,
  SkillOwner,
  SkillPlace,
  WaitingChange,
} from "./skill-store-answers";

/**
 * Said when what the person was looking at changed under them: a write that
 * came too late, or an open skill or change that went from the list. One id,
 * so a stale write and the page noticing the same change say it once.
 */
export function sayChangedWhileLooking(): void {
  toast.info("This changed while you were looking.", {
    id: "skill-store-changed-while-looking",
  });
}

/** The frozen lock's tooltip, on a row. */
export const FROZEN_LOCK_TOOLTIP =
  "Frozen. Agents' changes need an admin's approval.";

/** The ⋯ menu's item on a customized built-in, and what it says once done; the version it makes gives it as its reason. */
export const RESET_TO_TRAYCERS = "Reset to Traycer's";

/** Beside View, where the person is not the reviewer, on a strip line and in a review. */
export const WAITING_FOR_AN_ADMIN = "Waiting for an admin";

/**
 * Who asked for or made something: Traycer for its own text, else the agent
 * whose call made it (its bot's, for something saved before agents were
 * recorded), or the person. An agent's name does not arrive when the person
 * cannot open its chat, nor a person's when they have no display name or an
 * erased account.
 */
export function authorName(author: Author): string {
  if (author.traycer) return "Traycer";
  if (author.agent !== null) return author.agent.name ?? "A bot";
  if (author.bot !== null) return author.bot.name ?? "A bot";
  return author.person ?? "Someone";
}

/** An agent made it, so its name carries the bot mark. */
export function authorIsAgent(author: Author): boolean {
  return author.agent !== null || author.bot !== null;
}

/** The bell's line under a waiting change's skill: who asked, and for what. */
export function requestLine(change: WaitingChange): string {
  const who = authorName(change.by);
  return change.gone
    ? `${who} wants to remove it`
    : `${who} wants to change it`;
}

/** How far a place reaches. A bot lives in a task, so a task reaches further than a bot. */
const PLACE_REACH: Readonly<Record<SkillPlace["kind"], number>> = {
  all_users: 4,
  all_environments: 3,
  environment: 2,
  factory: 1,
  bot: 0,
};

/** The place a skill is shown by: the widest that applies here. */
export function widestPlace(places: SkillInUse["places"]): SkillPlace {
  return places.reduce((widest, place) =>
    PLACE_REACH[place.kind] > PLACE_REACH[widest.kind] ? place : widest,
  );
}

export interface PlaceWords {
  readonly text: string;
  readonly tooltip: string;
}

/**
 * One place in the page's words. `personal`: the page is open for a person's
 * own environment, where a team's skill arrives only as `all_users` and
 * carries the team's name.
 */
export function placeWords(
  place: SkillPlace,
  owner: SkillOwner,
  personal: boolean,
): PlaceWords {
  switch (place.kind) {
    case "all_users": {
      if (!personal)
        return {
          text: "Everywhere",
          tooltip: "Also on each member's own computers.",
        };
      return {
        text: owner.name ?? "A team",
        tooltip: `From ${owner.name ?? "a team"}. Also on each member's own computers.`,
      };
    }
    case "all_environments":
    case "environment":
      return personal
        ? { text: "Personal", tooltip: "Every agent on your own computers." }
        : { text: "Team", tooltip: "Every agent on the team's computers." };
    case "factory":
      return place.name === null
        ? { text: "A task", tooltip: "Used only in a task." }
        : { text: place.name, tooltip: `Used only in the task ${place.name}.` };
    case "bot":
      return place.name === null
        ? { text: "A bot", tooltip: "Used only by a bot." }
        : { text: place.name, tooltip: `Used only by ${place.name}.` };
  }
}

/**
 * The chip for where a skill applies: its widest place, with "+N" for the
 * others, which its tooltip names.
 */
export function placeChipWords(
  places: SkillInUse["places"],
  owner: SkillOwner,
  personal: boolean,
): PlaceWords {
  const widest = widestPlace(places);
  const words = placeWords(widest, owner, personal);
  const others = places.filter((place) => place !== widest);
  if (others.length === 0) return words;
  return {
    text: `${words.text} +${String(others.length)}`,
    tooltip: others
      .map((place) => placeWords(place, owner, personal).text)
      .join(", "),
  };
}
