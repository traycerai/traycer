import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";

export const Route = createFileRoute("/settings/environments")({
  component: EnvironmentsPage,
});
