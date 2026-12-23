import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

/** A card of shortcuts: its name leads a search to the page. */
function shortcutGroup<const Label extends string>(label: Label) {
  return {
    kind: "group",
    search: { contributesTo: "page" },
    label,
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  } as const;
}

export const KEYBINDINGS = defineSettingsSection("keybindings", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Keybindings",
    description:
      "Click a shortcut to change it. Backspace removes it. Number shortcuts are fixed.",
    keywords: [
      "shortcut",
      "shortcuts",
      "hotkey",
      "chord",
      "keyboard",
      "rebind",
      "key",
      "accelerator",
      "leader",
    ],
  },
  tasks: shortcutGroup("Tasks"),
  tabs: shortcutGroup("Tabs in a task"),
  splits: shortcutGroup("Split views"),
  find: shortcutGroup("Find"),
  panels: shortcutGroup("Panels"),
  open: shortcutGroup("Open and go to"),
  composer: shortcutGroup("Message box and models"),
  app: shortcutGroup("Zoom and music"),
  global: shortcutGroup("Global shortcuts"),
});
