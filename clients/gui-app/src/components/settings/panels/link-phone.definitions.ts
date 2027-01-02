import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const LINK_PHONE = defineSettingsSection("link-phone", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Link mobile app",
    description: "Sign the Traycer mobile app in by scanning this code.",
    keywords: [
      "phone",
      "mobile",
      "qr",
      "pair",
      "link",
      "ios",
      "android",
      "code",
      "scan",
    ],
  },
  getApp: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Get the app",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["download", "install", "store"],
  },
  iphone: {
    kind: "row",
    group: "getApp",
    search: { contributesTo: "page" },
    label: "iPhone",
    description: "App Store",
    availableWhen: alwaysAvailable,
    keywords: ["download", "install", "ios", "apple"],
  },
  android: {
    kind: "row",
    group: "getApp",
    search: { contributesTo: "page" },
    label: "Android",
    description: "Google Play",
    availableWhen: alwaysAvailable,
    keywords: ["download", "install", "play store"],
  },
});
