import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const MESSAGE_REVIEW = defineSettingsSection("message-review", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Message review",
    description: "Review messages sent to your team's bots.",
    keywords: ["a2a", "inbox", "review queue", "message screening"],
  },
});
