import {
  armSkillPageOpenIntent,
  armSkillReviewOpenIntent,
} from "@/stores/tabs/settings-open-intent-store";
import type { ComputerClient } from "../../../client";
import { fleetOf } from "../../settings/machine/fleet";
import type { Navigator } from "../../shell/navigator";
import type { SkillNotice } from "./derive";

/** Opens the notice's environment in Settings › Skills, at what it is about. */
export function openSkillNotice(
  go: Navigator,
  computer: ComputerClient,
  { environmentId, opens }: SkillNotice,
): void {
  if (computer.remote) fleetOf(computer).picked.set(environmentId);
  if (opens.kind === "review")
    armSkillReviewOpenIntent({
      environmentId,
      skillId: opens.skillId,
      opens: { kind: "review", version: opens.version },
    });
  else armSkillPageOpenIntent({ environmentId, opens: opens.kind });
  go.openSettings("skills");
}
