import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  mentionAttachmentFromAttrs,
  type MentionAttachment,
} from "@traycer/protocol/common/composer-mention-attrs";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import * as Y from "yjs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { lookupAnswer } from "@/components/chat/__tests__/agent-reference-chip-support";
import { Analytics } from "@/lib/analytics";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A SENT MESSAGE'S MENTION CHIPS, in real Chrome.
 *
 * Plain-text and structured sent messages that mention a task, laid out as
 * `[data-item]` rows: the chip that opens the task, the same chip where
 * mentions do not open (`-closed`), a file mention that never opens, and the
 * structured message under the preview profile. A click on an opening chip is
 * recorded as a `task_opened` event in `window.__sentMention`, which is what
 * the open path reports before it navigates.
 */

declare global {
  interface Window {
    __sentMention?: {
      readonly opened: string[];
      /** The tasks the host has been asked about, one entry per answered lookup. */
      readonly answered: string[];
    };
  }
}

const EPIC_ID = "sent-mention-open-epic";
const HOST_ID = "sent-mention-open-host";
const VIEW_TAB_ID = "sent-mention-open-tab";
const TASK_ID = "task-2";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

const META: SnapshotMetaEpic = {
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

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: META,
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

// What the open path reports before it navigates: a source per opened task.
const opened: string[] = [];
const answered: string[] = [];
window.__sentMention = { opened, answered };
Object.assign(Analytics.getInstance(), {
  track: (event: string, properties: { readonly source?: string } | null) => {
    opened.push(`${event}:${properties?.source ?? ""}`);
  },
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const VIEWER_ID = "sent-mention-viewer";
const SIGN_IN_TOKEN = "sent-mention-token";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** A signed-in window: its host requests carry a bearer the runner accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }
}

const runnerHost = new SignedInRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "2.0.0",
    pid: 4343,
    systemHostName: "sent-mention-open-fixture",
    displayName: "sent-mention-open-fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "sent-mention-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);
recordNegotiatedHostMethods(HOST_ID, ["epic.getTaskContexts"]);
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "sent-mention-open",
  extra: {
    // The host's answer to a chip's lookup of the task it names.
    "epic.getTaskContexts": (params: {
      readonly taskIds: readonly string[];
    }) => {
      answered.push(...params.taskIds);
      return lookupAnswer({ [TASK_ID]: "Real title" }, params);
    },
  },
});
useAuthStore
  .getState()
  .setSignedIn(
    { userId: VIEWER_ID, userName: "Viewer", email: "viewer@example.com" },
    { userId: VIEWER_ID, username: "Viewer" },
    [],
  );

const TASK_MENTION: Record<string, unknown> = {
  contextType: "epic",
  epicId: TASK_ID,
  id: TASK_ID,
  label: TASK_ID,
  description: TASK_ID,
};
/** A file whose name is the task chip's label: the same words in a chip that never opens. */
const FILE_MENTION: Record<string, unknown> = {
  contextType: "file",
  path: TASK_ID,
  relPath: TASK_ID,
  pathKind: "file",
};

/** The attachment the person's send carries for the task mention. */
const TASK_ATTACHMENT = ((): MentionAttachment => {
  const mention = mentionAttachmentFromAttrs(TASK_MENTION);
  if (mention === null) throw new Error("not a mention");
  return mention;
})();

function structuredMessage(attrs: Record<string, unknown>): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Before " },
          { type: "mention", attrs },
          { type: "text", text: " after text" },
        ],
      },
    ],
  };
}

function Item(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <p data-item={props.name} className="text-ui-sm">
      {props.children}
    </p>
  );
}

useSettingsStore.getState().setTheme("dark");

export function SentMentionOpenFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <ChatExpansionTestProviders tileInstanceId="sent-mention-open-tile">
              <div className="min-h-safe-dvh w-full bg-canvas p-4 text-canvas-foreground">
                <div className="flex w-full max-w-[720px] flex-col gap-3">
                  <Item name="plain-task">
                    <ChatUserMessageContent
                      content={`Before @epic:${TASK_ID} after text`}
                      attachments={[TASK_ATTACHMENT]}
                      openMentions
                    />
                  </Item>
                  <Item name="plain-task-closed">
                    <ChatUserMessageContent
                      content={`Before @epic:${TASK_ID} after text`}
                      attachments={[TASK_ATTACHMENT]}
                      openMentions={false}
                    />
                  </Item>
                  <Item name="plain-file">
                    <ChatUserMessageContent
                      content="Before @src/app.tsx after text"
                      attachments={[]}
                      openMentions
                    />
                  </Item>
                  <Item name="structured-task">
                    <ComposerContentRenderer
                      content={structuredMessage(TASK_MENTION)}
                      variant="message"
                      className={undefined}
                      testId={undefined}
                    />
                  </Item>
                  <Item name="structured-file-same-label">
                    <ComposerContentRenderer
                      content={structuredMessage(FILE_MENTION)}
                      variant="message"
                      className={undefined}
                      testId={undefined}
                    />
                  </Item>
                  <Item name="structured-task-preview">
                    <ComposerContentRenderer
                      content={structuredMessage(TASK_MENTION)}
                      variant="preview"
                      className={undefined}
                      testId={undefined}
                    />
                  </Item>
                </div>
              </div>
            </ChatExpansionTestProviders>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <SentMentionOpenFixture />);
