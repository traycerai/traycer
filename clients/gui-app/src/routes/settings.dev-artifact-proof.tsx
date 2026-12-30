import { createFileRoute } from "@tanstack/react-router";
import { ArtifactProofPanel } from "@/components/settings/panels/developer-proof-panels";

export const Route = createFileRoute("/settings/dev-artifact-proof")({
  component: ArtifactProofPanel,
});
