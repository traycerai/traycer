import { createFileRoute } from "@tanstack/react-router";
import { ProfileSettingsPanel } from "@/components/settings/panels/profile-settings-panel";

export const Route = createFileRoute("/settings/profile")({
  component: ProfileSettingsPanel,
});
