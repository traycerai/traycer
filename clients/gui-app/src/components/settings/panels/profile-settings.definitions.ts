import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const PROFILE = defineSettingsSection("profile", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Profile and sign-in",
    description: "Your name, your email and how you sign in.",
    keywords: ["account", "profile", "name", "picture", "avatar", "username"],
  },
  account: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Account",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  email: {
    kind: "row",
    group: "account",
    search: { anchor: "profile-email" },
    label: "Email",
    description: "For your account, invoices and payment receipts.",
    availableWhen: alwaysAvailable,
    keywords: ["address", "mail", "receipt address", "change email"],
  },
  signIn: {
    kind: "row",
    group: "account",
    search: { anchor: "profile-sign-in" },
    label: "Ways to sign in",
    description: "Add or remove a way to sign in on the Traycer website.",
    availableWhen: alwaysAvailable,
    keywords: [
      "sign-in methods",
      "login",
      "connect",
      "link",
      "github",
      "google",
      "apple",
    ],
  },
  deleteAccount: {
    kind: "group",
    search: { anchor: "profile-delete-account" },
    label: "Delete account",
    description:
      "Permanently delete your Traycer account and all associated data.",
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    // What someone who wants to leave types, whatever the page calls it.
    keywords: [
      "remove",
      "close",
      "cancel",
      "data",
      "erase",
      "gdpr",
      "privacy",
      "leave",
    ],
  },
});
