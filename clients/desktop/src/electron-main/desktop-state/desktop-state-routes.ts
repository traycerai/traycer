import type { DesktopStateRoute } from "../../ipc-contracts/desktop-state-types";

/**
 * The stores whose records the main process keeps in files. A store not
 * listed here keeps its Local Storage.
 */
export const DESKTOP_STATE_ROUTES: readonly DesktopStateRoute[] = [];
