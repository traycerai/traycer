import { createFileRoute } from "@tanstack/react-router";
import { ApprovalsSettingsPanel } from "@/components/settings/panels/permissions-settings-panel";

export const Route = createFileRoute("/settings/approvals")({
  component: ApprovalsSettingsPanel,
});
