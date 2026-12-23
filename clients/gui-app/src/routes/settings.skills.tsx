import { createFileRoute } from "@tanstack/react-router";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";

export const Route = createFileRoute("/settings/skills")({
  component: SkillsSettingsPage,
});
