import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import {
  McpServersSettingsPanel,
  ProvidersSettingsPanel,
} from "@/components/settings/panels/providers-settings-panel";
import { TeamMessageReview } from "@/components/settings/environment/team-message-review";
import { SkillStoreScreen } from "../../tools/skills/SkillStore";
import type { SettingsPanels } from "../frame";
import { legacyPanel } from "../legacy";
import { sectionPanel } from "./section";

export const agentPanels: SettingsPanels = {
  providers: sectionPanel("providers", ProvidersSettingsPanel),
  "mcp-servers": sectionPanel("mcp-servers", McpServersSettingsPanel),
  skills: SkillStoreScreen,
  permissions: legacyPanel("Permissions"),
  "message-review": sectionPanel("message-review", TeamMessageReview),
  agents: legacyPanel("Agents"),
  fallback: sectionPanel("fallback", FallbackSettingsPanel),
};
