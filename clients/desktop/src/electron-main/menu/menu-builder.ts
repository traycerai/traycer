import {
  Menu,
  type BaseWindow,
  type MenuItemConstructorOptions,
} from "electron";
import type { ChordString } from "@traycer-clients/shared/keybindings/chord-core";
import {
  desktopTopLevelMenuItemId,
  type MenuCommandId,
} from "../../ipc-contracts/window-types";
import {
  TRAYCER_DOCUMENTATION_URL,
  TRAYCER_RELEASE_NOTES_URL,
} from "../app/support-links";
import type { MenuState } from "./menu-state";

export interface MenuBuildActions {
  command(command: MenuCommandId, senderWindow: BaseWindow | null): void;
  /**
   * Whether a reload accelerator may run, given the tab that received the key
   * and the page with focus now.
   */
  reloadKeyAllowed(
    item: ViewReloadItem,
    senderWindow: BaseWindow | undefined,
  ): boolean;
  toggleAppDevTools(senderWindow: BaseWindow | undefined): void;
  focusWindow(windowId: string): void;
  openExternal(url: string): void;
}

export function buildApplicationMenu(
  state: MenuState,
  actions: MenuBuildActions,
): Electron.Menu {
  return Menu.buildFromTemplate(
    [
      ...buildAppMenu(state, actions),
      buildFileMenu(state, actions),
      buildEditMenu(state, actions),
      buildViewMenu(state, actions),
      buildWindowMenu(state, actions),
      buildHelpMenu(state, actions),
    ].filter(isMenuItem),
  );
}

function buildAppMenu(
  state: MenuState,
  actions: MenuBuildActions,
): readonly MenuItemConstructorOptions[] {
  if (state.platform !== "darwin") {
    return [];
  }
  const updates = [
    ...hostUpdateItems(state, actions),
    ...restartHostItems(state, actions),
    ...(state.canCheckForUpdates ? [checkForUpdatesItem(state, actions)] : []),
  ];
  return [
    {
      label: state.appName,
      submenu: [
        {
          label: `About ${state.appName}`,
          click: (_item, browserWindow) =>
            actions.command("app.aboutDetails", browserWindow ?? null),
        },
        { type: "separator" },
        settingsItem(state.platform, actions),
        authItem(state, actions),
        ...(updates.length === 0
          ? []
          : [
              { type: "separator" } satisfies MenuItemConstructorOptions,
              ...updates,
            ]),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers", label: "Hide others" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
  ];
}

function buildFileMenu(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  const nonMacAccountItems =
    state.platform === "darwin"
      ? []
      : [
          settingsItem(state.platform, actions),
          authItem(state, actions),
          { type: "separator" } satisfies MenuItemConstructorOptions,
        ];
  return {
    id: desktopTopLevelMenuItemId("file"),
    label: "File",
    submenu: [
      {
        label: "New window",
        accelerator: "CmdOrCtrl+Shift+N",
        click: (_item, browserWindow) =>
          actions.command("epic.newWindow", browserWindow ?? null),
      },
      {
        label: "Open task in new window…",
        accelerator: "CmdOrCtrl+Shift+O",
        enabled: state.windows.length > 0,
        click: (_item, browserWindow) =>
          actions.command("epic.openInNewWindow", browserWindow ?? null),
      },
      {
        label: "Close tab",
        // The renderer's `epic.close` chord. ⌘W is `tab.close` there (the
        // tile), so a menu equivalent on ⌘W would close the task tab from any
        // focus sink the renderer does not cancel the key in.
        accelerator: "CmdOrCtrl+Shift+W",
        registerAccelerator: registerTerminalConflictingAccelerator(
          state.platform,
        ),
        enabled: state.canCloseTab,
        click: (_item, browserWindow) =>
          actions.command("epic.closeTab", browserWindow ?? null),
      },
      ...(state.platform === "darwin"
        ? []
        : [{ type: "separator" } satisfies MenuItemConstructorOptions]),
      ...nonMacAccountItems,
      ...(state.platform === "darwin"
        ? []
        : [terminalConflictingRole("quit", state.platform)]),
    ],
  };
}

function buildEditMenu(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  return {
    id: desktopTopLevelMenuItemId("edit"),
    label: "Edit",
    submenu: [
      rendererOwnedHistoryRole("undo", state.platform),
      rendererOwnedHistoryRole("redo", state.platform),
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      terminalConflictingRole("selectAll", state.platform),
      { type: "separator" },
      {
        label: "Find",
        accelerator: "CommandOrControl+F",
        registerAccelerator: registerTerminalConflictingAccelerator(
          state.platform,
        ),
        click: (_menuItem, browserWindow) =>
          actions.command("view.findInPage", browserWindow ?? null),
      },
      {
        label: "Find next",
        accelerator: "CommandOrControl+G",
        registerAccelerator: registerTerminalConflictingAccelerator(
          state.platform,
        ),
        click: (_menuItem, browserWindow) =>
          actions.command("view.findNext", browserWindow ?? null),
      },
      {
        label: "Find previous",
        accelerator: "Shift+CommandOrControl+G",
        click: (_menuItem, browserWindow) =>
          actions.command("view.findPrevious", browserWindow ?? null),
      },
    ],
  };
}

/**
 * Electron's native undo/redo roles consume their accelerators and call
 * `webContents.undo()` / `webContents.redo()`. That bypasses editors with a
 * JavaScript-owned history, including @pierre/diffs. Keep the roles for menu
 * clicks, but leave the keyboard event with the renderer so the focused editor
 * can run its own unmodified Cmd/Ctrl-Z and Shift-Cmd/Ctrl-Z commands.
 *
 * `registerAccelerator` releases the chord on Windows/Linux. Electron ignores
 * that flag on macOS, so an explicit empty accelerator is required there to
 * override the role's built-in keyboard equivalent.
 */
function rendererOwnedHistoryRole(
  role: "undo" | "redo",
  platform: NodeJS.Platform,
): MenuItemConstructorOptions {
  return platform === "darwin"
    ? { role, accelerator: "" }
    : { role, registerAccelerator: false };
}

export interface ViewReloadItem {
  readonly label: string;
  readonly command: "view.reload" | "view.forceReload";
  readonly accelerator: string;
  /** `accelerator` as a chord, which the shared key matching reads. */
  readonly chord: ChordString;
  /**
   * Whether the accelerator runs the item for a key the app page leaves
   * unconsumed. Off macOS a terminal or composer keeps Ctrl+R, so Reload's
   * runs for a browser tab's key only.
   */
  readonly runsForAppPage: boolean;
}

/** The View menu's reload items. */
export function viewReloadItems(
  platform: NodeJS.Platform,
): readonly ViewReloadItem[] {
  return [
    {
      label: "Reload",
      command: "view.reload",
      accelerator: "CmdOrCtrl+R",
      chord: "mod+r",
      runsForAppPage: platform === "darwin",
    },
    {
      label: "Force reload",
      command: "view.forceReload",
      accelerator: "Shift+CmdOrCtrl+R",
      chord: "mod+shift+r",
      runsForAppPage: true,
    },
  ];
}

function buildViewMenu(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  const fullscreenSection =
    state.platform === "darwin"
      ? []
      : [
          { type: "separator" } satisfies MenuItemConstructorOptions,
          {
            role: "togglefullscreen",
            label: "Toggle full screen",
          } satisfies MenuItemConstructorOptions,
        ];
  const submenu: MenuItemConstructorOptions[] = [
    ...viewReloadItems(state.platform).map(
      (item): MenuItemConstructorOptions => ({
        label: item.label,
        accelerator: item.accelerator,
        click: (_item, window, event) => {
          if (
            state.platform !== "darwin" &&
            event.triggeredByAccelerator === true &&
            !actions.reloadKeyAllowed(item, window)
          ) {
            return;
          }
          actions.command(item.command, window ?? null);
        },
      }),
    ),
    { type: "separator" },
    {
      label: "Actual size",
      click: (_item, browserWindow) =>
        actions.command("view.resetZoom", browserWindow ?? null),
    },
    {
      label: "Zoom in",
      click: (_item, browserWindow) =>
        actions.command("view.zoomIn", browserWindow ?? null),
    },
    {
      label: "Zoom out",
      click: (_item, browserWindow) =>
        actions.command("view.zoomOut", browserWindow ?? null),
    },
    // macOS injects a native full screen item into the View menu; adding the
    // Electron role here creates duplicate "Toggle Full Screen" rows.
    ...fullscreenSection,
  ];
  return {
    id: desktopTopLevelMenuItemId("view"),
    label: "View",
    submenu,
  };
}

function buildWindowMenu(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  const windowItems = state.windows.map((entry) => ({
    label: entry.title,
    type: "checkbox" as const,
    checked: entry.windowId === state.focusedWindowId,
    click: () => actions.focusWindow(entry.windowId),
  }));
  return {
    id: desktopTopLevelMenuItemId("window"),
    label: "Window",
    submenu: [
      {
        label: "Minimize",
        accelerator: "CmdOrCtrl+M",
        registerAccelerator: registerTerminalConflictingAccelerator(
          state.platform,
        ),
        enabled: state.windows.length > 0,
        click: (_item, browserWindow) =>
          actions.command("window.minimizeWindow", browserWindow ?? null),
      },
      ...(state.platform === "darwin"
        ? [
            {
              label: "Zoom",
              enabled: state.windows.length > 0,
              click: (_item, browserWindow) =>
                actions.command("window.zoomWindow", browserWindow ?? null),
            } satisfies MenuItemConstructorOptions,
          ]
        : []),
      { type: "separator" },
      ...windowItems,
      ...(windowItems.length > 0
        ? [{ type: "separator" } satisfies MenuItemConstructorOptions]
        : []),
      state.platform === "darwin"
        ? {
            label: "Close window",
            enabled: state.windows.length > 0,
            click: (_item, browserWindow) =>
              actions.command("window.closeWindow", browserWindow ?? null),
          }
        : terminalConflictingRole("close", state.platform),
    ],
  };
}

function buildHelpMenu(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  const updates = [
    ...restartHostItems(state, actions),
    ...(state.canCheckForUpdates ? [checkForUpdatesItem(state, actions)] : []),
  ];
  return {
    id: desktopTopLevelMenuItemId("help"),
    label: "Help",
    role: "help",
    submenu: [
      {
        label: "Documentation",
        click: () => actions.openExternal(TRAYCER_DOCUMENTATION_URL),
      },
      {
        label: "Release notes",
        click: () => actions.openExternal(TRAYCER_RELEASE_NOTES_URL),
      },
      {
        label: "Report issue…",
        click: (_item, browserWindow) =>
          actions.command("app.reportIssue", browserWindow ?? null),
      },
      { type: "separator" },
      // This command inspects Traycer. The browser tile has its own DevTools
      // action; Electron's role would select a guest through global focus.
      ...(state.canOpenDevTools
        ? [
            {
              label: "Toggle developer tools",
              accelerator:
                state.platform === "darwin" ? "Alt+Command+I" : "Ctrl+Shift+I",
              click: (_item, window) => actions.toggleAppDevTools(window),
            } satisfies MenuItemConstructorOptions,
          ]
        : []),
      {
        label: "Open logs",
        click: (_item, browserWindow) =>
          actions.command("app.openLogs", browserWindow ?? null),
      },
      ...(updates.length === 0
        ? []
        : [
            { type: "separator" } satisfies MenuItemConstructorOptions,
            ...updates,
          ]),
      { type: "separator" },
      {
        label: "About Traycer",
        click: (_item, browserWindow) =>
          actions.command("app.aboutDetails", browserWindow ?? null),
      },
    ],
  };
}

function settingsItem(
  platform: NodeJS.Platform,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  return {
    label: "Settings",
    accelerator: "CmdOrCtrl+,",
    registerAccelerator: registerTerminalConflictingAccelerator(platform),
    click: (_item, browserWindow) =>
      actions.command("app.openSettings", browserWindow ?? null),
  };
}

function registerTerminalConflictingAccelerator(
  platform: NodeJS.Platform,
): boolean {
  return platform === "darwin";
}

/**
 * Off macOS a registered accelerator fires only for a key the focused page
 * leaves unconsumed. These roles' Ctrl keys are the page's there: xterm types
 * them in a terminal, and the renderer's keybindings decide them elsewhere.
 * Registered, one the page left would also close the window, quit, or select
 * all. Keep the native menu action, but release its accelerator on
 * Windows/Linux. macOS keeps its native menu key equivalents.
 */
function terminalConflictingRole(
  role: "close" | "quit" | "selectAll",
  platform: NodeJS.Platform,
): MenuItemConstructorOptions {
  return {
    role,
    ...(role === "selectAll" ? { label: "Select all" } : {}),
    registerAccelerator: registerTerminalConflictingAccelerator(platform),
  };
}

function authItem(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  if (state.authSession.status === "signed-in") {
    return {
      label: "Sign out",
      click: (_item, browserWindow) =>
        actions.command("app.signOut", browserWindow ?? null),
    };
  }
  return {
    label: "Sign in",
    enabled: state.authSession.status !== "signing-in",
    click: (_item, browserWindow) =>
      actions.command("app.signIn", browserWindow ?? null),
  };
}

/** Empty when this instance runs no local host (`MenuState.offerRestartHost`). */
function restartHostItems(
  state: MenuState,
  actions: MenuBuildActions,
): readonly MenuItemConstructorOptions[] {
  if (!state.offerRestartHost) return [];
  return [
    {
      label: "Restart host…",
      click: (_item, browserWindow) =>
        actions.command("host.restart", browserWindow ?? null),
    },
  ];
}

function hostUpdateItems(
  state: MenuState,
  actions: MenuBuildActions,
): readonly MenuItemConstructorOptions[] {
  if (state.hostUpdateAvailableVersion === null) return [];
  return [
    {
      label: `Update to ${state.hostUpdateAvailableVersion}`,
      click: (_item, browserWindow) =>
        actions.command("host.installUpdate", browserWindow ?? null),
    },
  ];
}

function checkForUpdatesItem(
  state: MenuState,
  actions: MenuBuildActions,
): MenuItemConstructorOptions {
  return {
    label: "Check for updates",
    enabled: state.canCheckForUpdates,
    click: (_item, browserWindow) =>
      actions.command("app.checkForUpdates", browserWindow ?? null),
  };
}

function isMenuItem(
  item: MenuItemConstructorOptions | false,
): item is MenuItemConstructorOptions {
  return item !== false;
}
