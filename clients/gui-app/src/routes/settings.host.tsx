import { createFileRoute } from "@tanstack/react-router";
import { HostsPage } from "@/components/settings/hosts/hosts-page";

export const Route = createFileRoute("/settings/host")({
  component: HostsPage,
});
