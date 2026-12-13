import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useArtifactTreeSurface,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { TaskPanelArtifactsTreeTab } from "../task-panel-tree-tabs";

const holder = vi.hoisted(() => ({ coarse: true }));
const probes = vi.hoisted(() => ({
  artifact: null as ArtifactTreeSurface | null,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => holder.coarse,
}));
// The panel sections themselves are the desktop column's and have their own
// suites; here the section is a probe of what its surface hands down.
vi.mock("@/components/epic-canvas/sidebar/epic-sidebar", () => ({
  EpicLeftPanelLoneSection: function Probe(props: {
    readonly panelId: string;
  }) {
    probes.artifact = useArtifactTreeSurface();
    return <div data-testid={`section-${props.panelId}`} />;
  },
}));

function artifactSurface(): ArtifactTreeSurface {
  if (probes.artifact === null) throw new Error("no artifact surface mounted");
  return probes.artifact;
}

beforeEach(() => {
  holder.coarse = true;
  probes.artifact = null;
});

afterEach(cleanup);

describe("<TaskPanelArtifactsTreeTab />", () => {
  it("mounts the artifacts panel under an artifact surface that closes the drawer on a row's tap", () => {
    const close = vi.fn();
    render(
      <TaskPanelDrawerContext value={close}>
        <TaskPanelArtifactsTreeTab epicId="epic" tabId="tab" />
      </TaskPanelDrawerContext>,
    );

    expect(screen.getByTestId("section-artifacts")).toBeTruthy();
    artifactSurface().onRowActivated();
    expect(close).toHaveBeenCalledOnce();
  });

  it("reveals row controls on a coarse pointer only", () => {
    const touch = render(
      <TaskPanelArtifactsTreeTab epicId="epic" tabId="tab" />,
    );
    expect(artifactSurface().revealRowControls).toBe(true);
    touch.unmount();

    holder.coarse = false;
    render(<TaskPanelArtifactsTreeTab epicId="epic" tabId="tab" />);
    expect(artifactSurface().revealRowControls).toBe(false);
  });

  it("does not throw on a row's tap without a drawer around it", () => {
    render(<TaskPanelArtifactsTreeTab epicId="epic" tabId="tab" />);

    expect(() => artifactSurface().onRowActivated()).not.toThrow();
  });
});
