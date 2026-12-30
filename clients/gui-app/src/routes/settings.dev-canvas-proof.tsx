import { createFileRoute } from "@tanstack/react-router";
import { CanvasProofPanel } from "@/components/settings/panels/developer-proof-panels";
export const Route = createFileRoute("/settings/dev-canvas-proof")({
  component: CanvasProofPanel,
});
