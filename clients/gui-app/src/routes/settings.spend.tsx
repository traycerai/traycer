import { createFileRoute } from "@tanstack/react-router";
import { LiveEnvironmentSpend } from "@/components/settings/panels/live-environment-spend";

export const Route = createFileRoute("/settings/spend")({
  component: LiveEnvironmentSpend,
});
