import { createFileRoute, redirect } from "@tanstack/react-router";
import { InviteFriendSettingsPanel } from "@/components/settings/panels/invite-friend-settings-panel";
import { isSettingsSectionVisible } from "@/lib/settings-sections";

export const Route = createFileRoute("/settings/invite-friend")({
  /** As `settings.link-phone.tsx`: a build without this section opens General. */
  beforeLoad: () => {
    if (isSettingsSectionVisible("invite-friend")) return;
    redirect({ throw: true, to: "/settings/general", replace: true });
  },
  component: InviteFriendSettingsPanel,
});
