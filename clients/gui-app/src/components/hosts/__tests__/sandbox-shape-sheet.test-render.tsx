import type { Mock } from "vitest";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import type { StageShape } from "@/lib/sandboxes/sandbox-stage-model";

export function renderSheet(onUseShape: Mock) {
  return renderSheetWithInitialShape(onUseShape, {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: 10_080,
  });
}

export function renderSheetWithInitialShape(
  onUseShape: Mock,
  initialShape: StageShape,
) {
  const sheet = () => (
    <SandboxShapeSheet
      open
      onOpenChange={() => undefined}
      configuration={{ kind: "personal" }}
      defaults={null}
      initialShape={initialShape}
      initialName=""
      initialAccount={null}
      chatAccount={null}
      context={{ audience: "private", reachHost: null }}
      onUseShape={onUseShape}
    />
  );
  const view = renderWithQueryClient(sheet());
  // A new element each time: React skips a rerender with the one it has.
  return { ...view, rerenderSameSheet: () => view.rerender(sheet()) };
}
