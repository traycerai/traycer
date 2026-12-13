import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  CourierRowEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import { ChatDockWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE VIEW EYE, in real Chrome.
 *
 * The real eye in the real composer footer row (`ComposerWorkspaceRow` with
 * `ChatDockWorkspaceControls`), beside a context ring stand-in. `?w=320`: the
 * row in a box that wide, as in a narrow tile. `?detailed=1`: the chat is in
 * Detailed view. `?header=bot` is the phone's form of the tile, which draws the
 * eye all the same.
 */
const EPIC_ID = "eye-epic";
const HOST_ID = "eye-host";
const OWNER_ID = "eye-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-detailed-view-eye",
  extra: {},
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

const BOT_ID = "eye-bot";
const CHATS = [
  chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});

const PARAMS = new URLSearchParams(window.location.search);
const WIDTH = PARAMS.get("w") === null ? null : Number(PARAMS.get("w"));
setCourierDetailedView(BOT_ID, PARAMS.get("detailed") === "1");

export function EyeFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <div
          className="flex h-safe-dvh w-full flex-col justify-end bg-background p-4 text-foreground"
          data-testid="eye-chat"
        >
          <div
            data-testid="eye-row-box"
            style={WIDTH === null ? undefined : { width: `${WIDTH}px` }}
          >
            <CourierViewEyeScope chatId={BOT_ID} loaded hasMessages>
              <ComposerWorkspaceRow
                workspaceControls={
                  <ChatDockWorkspaceControls
                    hostWorkspaceSelector={
                      <>
                        <span className="truncate rounded border px-2 py-0.5 text-ui-sm">
                          This computer
                        </span>
                        <span className="truncate rounded border px-2 py-0.5 text-ui-sm">
                          a-long-workspace-folder-name / main
                        </span>
                      </>
                    }
                    usageChip={
                      <span
                        data-testid="eye-ring"
                        className="block size-5 rounded-full border-2"
                      />
                    }
                  />
                }
              />
            </CourierViewEyeScope>
          </div>
        </div>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <EyeFixture />);
