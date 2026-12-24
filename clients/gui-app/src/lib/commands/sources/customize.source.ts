import { useMemo } from "react";
import { LAYOUT_EDITOR_HELD_ELSEWHERE_REASON } from "@/lib/layout/editor-lease";
import { openLayoutEditor } from "@/lib/layout/editor-session";
import { useLayoutEditorDoor } from "@/lib/layout/use-layout-editor-door";
import { navigateToLayoutArea } from "@/lib/settings-navigation";
import { CUSTOMIZATION_LABEL } from "@/lib/settings-sections";
import type { CommandItem, ReactCommandSource } from "@/lib/commands/types";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";

/**
 * The palette's two layout doors (L-15, L-33): "Customize layout" opens
 * the editor on the sample workspace, "Layout settings" opens the same form in
 * Settings. Both outrank tasks for "layout" (`paletteFilter`).
 *
 * `entry: "keyboard"` unconditionally - the palette is reached by typing, and
 * the entry method gates the View Transition as well as being reported (L-30,
 * L-54). A palette row selected with the mouse is still a palette row.
 */
export const customizeSource: ReactCommandSource = {
  id: "customize",
  useItems: () => {
    const editing = useLayoutEditorStore((state) => state.session !== null);
    const door = useLayoutEditorDoor();
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      // Nothing to offer from inside a session: the editor is already open and
      // its own chrome is how it is left.
      if (editing) return [];
      const settingsItem: CommandItem = {
        id: "customize:layout-settings",
        label: "Layout settings",
        description: `Open Settings, ${CUSTOMIZATION_LABEL}.`,
        keywords: ["layout", "settings", "appearance", "chrome"],
        group: "actions",
        scope: "actions",
        shortcut: null,
        actionId: null,
        subpage: null,
        run: () => {
          navigateToLayoutArea(null);
        },
      };
      // Where the editor can never open (the installed app), its door would
      // only redirect to the settings row beside it.
      if (door === "absent") return [settingsItem];
      const item = {
        id: "customize:layout",
        label: "Customize layout",
        keywords: ["layout", "customize", "appearance", "chrome", "arrange"],
        group: "actions",
        scope: "actions",
        shortcut: null,
        actionId: null,
        subpage: null,
      } as const;
      // Said rather than silently refused: the door declines while another
      // window holds the lease (L-32), and a row that does nothing when
      // pressed is worse than a row that explains itself.
      if (door === "held-elsewhere") {
        return [
          {
            ...item,
            description: LAYOUT_EDITOR_HELD_ELSEWHERE_REASON,
            disabled: true,
            run: () => undefined,
          },
        ];
      }
      return [
        {
          ...item,
          description: "Arrange your layout using sample content.",
          // `ctx.router`, never `useNavigate()`: the palette mounts above
          // `RouterProvider`, where the hook has no router to navigate with.
          run: (ctx) => {
            openLayoutEditor({
              source: "command_palette",
              entry: "keyboard",
              target: null,
              origin: { kind: "tab" },
              navigateToTabIntent: ctx.router.navigateToTabIntent,
            });
          },
        },
        settingsItem,
      ];
    }, [editing, door]);
  },
};
