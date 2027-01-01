import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

/** Members and its computers are available for the picked team. */
export const MEMBERS = defineSettingsSection("members", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Members",
    description: "Who is in this team and what each person can change.",
    keywords: ["team", "invite", "role", "admin", "editor", "viewer", "seat"],
  },
  computers: {
    kind: "group",
    search: { anchor: "team-computers" },
    label: "Computers",
    description: "Computers connected to this team.",
    breadcrumb: "Members",
    availableWhen: alwaysAvailable,
    keywords: ["add a computer", "connect", "team"],
  },
});
