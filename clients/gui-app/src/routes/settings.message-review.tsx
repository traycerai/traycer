import { createFileRoute } from "@tanstack/react-router";
import { TeamMessageReview } from "@/components/settings/environment/team-message-review";

export const Route = createFileRoute("/settings/message-review")({
  component: TeamMessageReview,
});
