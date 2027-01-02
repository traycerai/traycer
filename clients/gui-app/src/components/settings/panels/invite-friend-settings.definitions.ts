import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const INVITE_FRIEND = defineSettingsSection("invite-friend", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Invite a friend",
    description: "Share your link to earn credits.",
    keywords: [
      "invite",
      "friend",
      "refer",
      "referral",
      "link",
      "share",
      "earn",
      "credits",
    ],
  },
});
