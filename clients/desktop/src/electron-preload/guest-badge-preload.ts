import { contextBridge } from "electron";
import { removePageBadge } from "../ipc-contracts/page-badge";

// Runs in a browser guest's main frame and in its service workers. Main does
// the same for the pages embedded in the tab, where no preload runs.
contextBridge.executeInMainWorld({ func: removePageBadge });
