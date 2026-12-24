import type { ReactNode } from "react";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { NewSkillsControl } from "./new-skills-control";

/** The Settings tab: how the environment's skills behave. */
export function SkillsSettingsTab(props: {
  readonly environment: SkillsPickEnvironment;
}): ReactNode {
  return <NewSkillsControl environment={props.environment} />;
}
