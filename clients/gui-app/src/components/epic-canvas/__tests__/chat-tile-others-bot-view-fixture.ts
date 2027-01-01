/**
 * What the suites of another owner's bot chat share
 * (`chat-tile-others-bot-view*.test.tsx`). Import it first: it registers their
 * mocks before anything imports the tile.
 */
import "./chat-tile-queue-edit-stubs";
import { screen } from "@testing-library/react";
import { vi } from "vitest";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  CloudChatSummaryV17,
  ListCloudChatsResponseV17,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { listedComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { setDefaultDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  listNoChatRecord,
  renderChatTileForOwner,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

/** What the tile's calls to the skill store reach. */
const store = vi.hoisted(
  (): { shell: { readonly request: unknown } | null } => ({ shell: null }),
);

vi.mock("@/hooks/skill-store/use-skill-store-reads", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/skill-store/use-skill-store-reads")
  >()),
  useSkillStoreViewer: () => ({
    auth: { skillsRequest: store.shell?.request },
    userId: "owner-1",
  }),
}));

// jsdom measures the message box as tall as the pane, which leaves a list
// that mounts after it no room for a row.
const MESSAGE_BOX = vi.hoisted(() => ({
  setElement: () => undefined,
  setHeight: () => undefined,
  element: null,
  height: 120,
}));
vi.mock("@/hooks/ui/use-measured-element-height", () => ({
  useMeasuredElement: () => MESSAGE_BOX,
  useMeasuredElementHeight: () => MESSAGE_BOX,
  useMeasureElement: () => undefined,
}));

/** The chats a team's own list names, which says of none what it is. */
export const teamList: { chats: readonly unknown[] } = { chats: [] };
vi.mock("@/hooks/environment/use-environment-arms", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/environment/use-environment-arms")
  >()),
  useEnvironmentArmChats: () => teamList.chats,
}));

/** `env_team` is the one team environment the viewer is in. */
vi.mock(
  "@/hooks/environment/use-team-environment-ownership",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/hooks/environment/use-team-environment-ownership")
    >()),
    useTeamEnvironmentOwnership: (ownerUserId: string | null) =>
      ownerUserId === "env_team" ? "team" : "other",
    useChatOwnerCopyFacts: (ownerUserId: string | null) => ({
      ownedByViewer: ownerUserId === null || ownerUserId === "owner-1",
      environmentOwned: ownerUserId === "env_team",
    }),
  }),
);

let shell: SkillStoreShell;

export function resetOthersBotViewTest(): void {
  resetQueueEditTileTest();
  listNoChatRecord();
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  hostState.turnRunning = false;
  shell = new SkillStoreShell();
  store.shell = shell;
}

export function cleanUpOthersBotViewTest(): void {
  cleanUpQueueEditTileTest();
  liveCloneFixture.current?.spine.dispose();
  liveCloneFixture.current = null;
  teamList.chats = [];
  setDefaultDetailedView(false);
  // The view a case picked for the chat, as another window's clear drops it.
  window.localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
}

/** The person the harness signs in. */
export const VIEWER = "owner-1";
export const COLLEAGUE = "colleague-1";
export const TEAM = "env_team";

export type CloudChatList = Promise<ListCloudChatsResponseV17>;

/** The list with the chat in it, a new bot's of `ownerUserId` unless `fields` say otherwise. */
export function listed(
  ownerUserId: string,
  fields: Partial<CloudChatSummaryV17>,
): ListCloudChatsResponseV17 {
  return {
    chats: [
      {
        ...cloudRowOwnedBy({
          taskId: EPIC_ID,
          chatId: CHAT_ARTIFACT.id,
          ownerUserId,
          isOwnedByViewer: ownerUserId === VIEWER,
          ownerHostId: CHAT_ARTIFACT.hostId,
        }),
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
        publicId: null,
        ...fields,
      },
    ],
  };
}

/** How a list names a chat without saying what it is. */
export const NO_KIND = { chatKind: undefined, oldHistory: undefined } as const;

/** Has the computer `hostId` serve the task, which answers with `list`. */
export function serveTaskFrom(hostId: string, list: () => CloudChatList): void {
  liveCloneFixture.current = listedComputer(
    hostId,
    VIEWER,
    new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "cloud-chats",
      handlers: { "epic.listCloudChats": list },
    }),
  );
}

/**
 * Opens the chat of `ownerUserId` on that person's or team's computer, while
 * another computer serves the task. `tagged`: the tab names the owner itself.
 */
export function openChatOf(
  ownerUserId: string,
  options: { readonly tagged: boolean; readonly list: () => CloudChatList },
): { readonly rerender: () => void } {
  hostState.sessionOwnerUserId = ownerUserId;
  chatHarness.install(ownerUserId === COLLEAGUE ? "viewer" : "owner", []);
  serveTaskFrom("task-computer", options.list);
  return renderChatTileForOwner(options.tagged ? ownerUserId : undefined);
}

export const MESSAGE = "Host chat content";

/** What the tile draws: `transcript` is the full one of a chat not known to be a bot's. */
export function drawn():
  | "loading"
  | "conversation"
  | "detailed"
  | "transcript" {
  if (screen.queryByText(MESSAGE) === null) {
    screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`);
    return "loading";
  }
  if (eye() === null) return "transcript";
  return eye()?.getAttribute("aria-pressed") === "true"
    ? "detailed"
    : "conversation";
}

export function eye(): HTMLElement | null {
  return screen.queryByRole("button", { name: /detailed view$/i });
}

export function transcriptList(): Element {
  const list = document.querySelector("[data-chat-transcript]");
  if (list === null) throw new Error("no transcript is drawn");
  return list;
}

/** Whose workers' skill changes the tile asked for. */
export function askedForWorkersOf(): readonly unknown[] {
  return shell.callsTo("worker-changes").map(({ body }) => body);
}

export const THIS_CHAT = [{ taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id }];
