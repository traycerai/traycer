import {
  PROVIDER_ID_VALUES,
  type ProviderId,
} from "@traycer/protocol/host/provider-ids";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderLoginCapability,
} from "@traycer/protocol/host/provider-schemas";

type Controls = "enabled" | "disabled" | "hidden";
type Row = readonly [
  oauthArgs: string[] | null,
  terminal: boolean,
  personalPage: "tab" | "section" | "neither",
  personalBefore: Controls,
  personalNow: Controls,
  teamNow: Controls,
];

const authLogin = ["auth", "login"];
const deviceLogin = ["login", "--device-auth"];
const acpSetup = ["acp", "--setup"];

// The original team page offered Add for every editor. Personal rows model
// the usage tab and ambient profile returned for a configured CLI (Kiro 3).
const rows: Record<ProviderId, Row> = {
  "claude-code": [authLogin, false, "section", "enabled", "enabled", "enabled"],
  codex: [deviceLogin, false, "section", "enabled", "enabled", "enabled"],
  grok: [deviceLogin, false, "section", "enabled", "enabled", "enabled"],
  antigravity: [[], false, "section", "enabled", "enabled", "enabled"],
  kiro: [["login"], true, "section", "enabled", "enabled", "hidden"],
  opencode: [null, true, "section", "disabled", "disabled", "hidden"],
  kilocode: [authLogin, true, "section", "disabled", "disabled", "hidden"],
  kimi: [["login"], false, "section", "enabled", "hidden", "hidden"],
  devin: [["acp"], false, "neither", "hidden", "hidden", "hidden"],
  pi: [null, false, "neither", "hidden", "hidden", "hidden"],
  cursor: [null, false, "tab", "hidden", "hidden", "hidden"],
  traycer: [null, false, "tab", "hidden", "hidden", "hidden"],
  openrouter: [null, false, "tab", "hidden", "hidden", "hidden"],
  huggingface: [null, false, "tab", "hidden", "hidden", "hidden"],
  amp: [null, true, "neither", "hidden", "hidden", "hidden"],
  commandcode: [["login"], true, "neither", "hidden", "hidden", "hidden"],
  copilot: [["login"], true, "neither", "hidden", "hidden", "hidden"],
  droid: [null, true, "neither", "hidden", "hidden", "hidden"],
  hermes: [acpSetup, true, "neither", "hidden", "hidden", "hidden"],
  omp: [null, true, "neither", "hidden", "hidden", "hidden"],
  qwen: [null, true, "neither", "hidden", "hidden", "hidden"],
  reasonix: [["setup"], true, "neither", "hidden", "hidden", "hidden"],
};

export const profileOfferCases = PROVIDER_ID_VALUES.map((providerId) => {
  const [
    oauthArgs,
    terminal,
    personalPage,
    personalBefore,
    personalNow,
    teamNow,
  ] = rows[providerId];
  const loginCapability: ProviderLoginCapability | null =
    oauthArgs === null && !terminal
      ? null
      : {
          oauthArgs,
          terminalLogin: terminal ? {} : null,
          token: null,
          codePaste: null,
          remoteSafe:
            providerId === "codex" ||
            providerId === "grok" ||
            providerId === "kimi"
              ? {}
              : null,
          selfOpensBrowser: null,
        };
  return {
    providerId,
    name: PROVIDER_DISPLAY_NAMES[providerId],
    profilesTab:
      providerId === "antigravity" ? "Profiles" : "Profiles & Limits",
    loginCapability,
    personalPage,
    personalBefore,
    personalNow,
    teamNow,
  };
});
