import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useArtifactTreeSurface,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import {
  useChatTreeSurface,
  type ChatTreeSurface,
} from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import {
  TaskPanelAgentsTreeTab,
  TaskPanelArtifactsTreeTab,
} from "../task-panel-tree-tabs";

const holder = vi.hoisted(() => ({
  coarse: true,
  start: vi.fn<(parentId: string | null) => void>(),
  addBot: vi.fn<(taskId: string) => void>(),
  unavailable: false,
  isPending: false,
  newChatOnOpened: null as (() => void) | null,
}));
const probes = vi.hoisted(() => ({
  chat: null as ChatTreeSurface | null,
  artifact: null as ArtifactTreeSurface | null,
}));

vi.mock("@/components/task-bots/task-panel-actions", () => ({
  addBotAction: holder.addBot,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => holder.coarse,
}));
vi.mock("@/components/epic-canvas/mobile/use-switcher-new-chat", () => ({
  useSwitcherNewChat: (
    _epicId: string,
    _tabId: string,
    onOpened: () => void,
  ) => {
    holder.newChatOnOpened = onOpened;
    return {
      start: holder.start,
      unavailable: holder.unavailable,
      isPending: holder.isPending,
    };
  },
}));
// The panel sections themselves are the desktop column's and have their own
// suites; here the section is a probe of what its surface hands down.
vi.mock("@/components/epic-canvas/sidebar/epic-sidebar", () => ({
  EpicLeftPanelLoneSection: function Probe(props: {
    readonly panelId: string;
  }) {
    probes.chat = useChatTreeSurface();
    probes.artifact = useArtifactTreeSurface();
    return <div data-testid={`section-${props.panelId}`} />;
  },
}));

function chatSurface(): ChatTreeSurface {
  if (probes.chat === null) throw new Error("no chat surface mounted");
  return probes.chat;
}

function artifactSurface(): ArtifactTreeSurface {
  if (probes.artifact === null) throw new Error("no artifact surface mounted");
  return probes.artifact;
}

beforeEach(() => {
  holder.coarse = true;
  holder.unavailable = false;
  holder.isPending = false;
  holder.start.mockReset();
  holder.addBot.mockReset();
  probes.chat = null;
  probes.artifact = null;
});

afterEach(cleanup);

describe("<TaskPanelAgentsTreeTab />", () => {
  it("mounts the chats panel under a chat surface that closes the drawer on a row's tap", () => {
    const close = vi.fn();
    render(
      <TaskPanelDrawerContext value={close}>
        <TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />
      </TaskPanelDrawerContext>,
    );

    expect(screen.getByTestId("section-chats")).toBeTruthy();
    expect(probes.artifact).toBeNull();
    chatSurface().onRowActivated();
    expect(close).toHaveBeenCalledOnce();
  });

  it("hands the panel's own search the query and a row's new child agent the switcher's create", () => {
    holder.unavailable = true;
    render(<TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />);

    const surface = chatSurface();
    expect(surface.searchQuery).toBeNull();
    expect(surface.newChatUnavailable).toBe(true);
    surface.startNewChat("parent");
    expect(holder.start).toHaveBeenCalledExactlyOnceWith("parent");
    expect(holder.addBot).not.toHaveBeenCalled();
  });

  it("makes the header's + the Bots tab's add path for this task", () => {
    render(<TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />);

    chatSurface().addBot?.();

    expect(holder.addBot).toHaveBeenCalledExactlyOnceWith("epic");
    expect(holder.start).not.toHaveBeenCalled();
  });

  it("closes the drawer once the new agent opens", () => {
    const close = vi.fn();
    render(
      <TaskPanelDrawerContext value={close}>
        <TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />
      </TaskPanelDrawerContext>,
    );

    act(() => holder.newChatOnOpened?.());

    expect(close).toHaveBeenCalledOnce();
  });

  it("reveals row controls on a coarse pointer only", () => {
    const touch = render(<TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />);
    expect(chatSurface().revealRowControls).toBe(true);
    touch.unmount();

    holder.coarse = false;
    render(<TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />);
    expect(chatSurface().revealRowControls).toBe(false);
  });

  it("does not throw on a row's tap without a drawer around it", () => {
    render(<TaskPanelAgentsTreeTab epicId="epic" tabId="tab" />);

    expect(() => chatSurface().onRowActivated()).not.toThrow();
  });
});

describe("<TaskPanelArtifactsTreeTab />", () => {
  it("mounts the artifacts panel under an artifact surface that closes the drawer on a row's tap", () => {
    const close = vi.fn();
    render(
      <TaskPanelDrawerContext value={close}>
        <TaskPanelArtifactsTreeTab epicId="epic" tabId="tab" />
      </TaskPanelDrawerContext>,
    );

    expect(screen.getByTestId("section-artifacts")).toBeTruthy();
    expect(probes.chat).toBeNull();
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
