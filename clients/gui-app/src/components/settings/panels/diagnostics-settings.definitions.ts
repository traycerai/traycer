import {
  alwaysAvailable,
  neverOffered,
} from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Retired into each host's Diagnostics tab on Hosts (`HOST_OVERVIEW`). Its
// definitions stay for `DiagnosticsSettingsPanel` and `log-level-controls.ts`,
// while no shell offers this section in search.
export const HOST_DIAGNOSTICS = defineSettingsSection("diagnostics", {
  page: {
    availableWhen: neverOffered,
    label: "Diagnostics",
    description:
      "Log verbosity and recent log output for the host selected above.",
    keywords: [
      "logs",
      "debug",
      "verbose",
      "troubleshoot",
      "host",
      "cli",
      "support",
      "log file",
      "log detail",
      "log level",
      "cli log level",
      "host log level",
      "verbosity",
      "trace",
      "logging",
    ],
  },
  logDetail: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Log detail",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  // Both rows are named per machine, not per host: the store is
  // `~/.traycer/cli/config.json`, shared by every Traycer host environment
  // this OS user runs.
  cliLogLevel: {
    kind: "row",
    group: "logDetail",
    search: { contributesTo: "page" },
    label: "CLI log level",
    description:
      "Verbosity of the Traycer CLI's logs. Applies to every Traycer host on this computer.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  hostLogLevel: {
    kind: "row",
    group: "logDetail",
    search: { contributesTo: "page" },
    label: "Host log level",
    description:
      "Verbosity of the background host process's logs. Applies to every Traycer host on this computer.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
});
