import { useEffect, useRef, useState, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SkillsRequestResult,
  SkillsRoute,
} from "@traycer-clients/shared/host-client/skills-request";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { ComposerPromptEditor } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { DraftDetail } from "@/components/composer/drafts/draft-detail";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useHostBinding } from "@/lib/host";
import { composerDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import type { PoolDraftRow } from "@/lib/drafts/pool-drafts";
import { skillReviewNode } from "@/lib/composer/skill-review";
import { ThemeProvider } from "@/providers/theme-provider";
import { TestRouterProvider } from "../with-test-router";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE LIST OF THE SKILLS ATTACHED TO A MESSAGE, in real Chrome.
 *
 * The real `ComposerShell` and `ComposerPromptEditor` at the foot of a chat,
 * twelve skills attached. Where the list opens, how wide and high, what moves
 * and where the keyboard is, are layout and focus, which jsdom does not do.
 * `?expanded` opens the box to full height, `?rail` gives it the Drafts pill,
 * `?preview` shows the draft in the Drafts dialog, which has no message box,
 * and `?hold` answers the skill list only on the `answer-list` event.
 *
 * SIGN-IN IS FAKED: the window's real `AuthService` is signed in with a token
 * the fixture's runner host accepts, and the runner host answers the store.
 */

const NOW = Date.now();
const HOUR = 3_600_000;
const SIGN_IN_TOKEN = "skill-review-list-token";
const VIEWER_ID = "user-viewer";
const ENVIRONMENT_ID = "env-skill-review-list";
const PLACES = [{ kind: "environment" }] as const;
const PARAMS = new URLSearchParams(window.location.search);

const NAMES = [
  "release-notes",
  "triage-bugs",
  "code-review",
  "store-screenshots",
  "changelog-voice",
  "api-style",
  "support-replies",
  "figma-handoff",
  "on-call-notes",
  "old-release-steps",
  "test-data",
  "weekly-summary",
];
/** This one has two changes waiting. */
const TWICE = "store-screenshots";

const OWNER = { kind: "team", name: "Acme" } as const;

function listed(name: string, index: number) {
  return {
    skillId: name,
    owner: OWNER,
    mode: "supervised",
    reviewer: true,
    shared: `${name}-v1`,
    inUse: {
      version: `${name}-v1`,
      name,
      description: `What ${name} is for.`,
      places: PLACES,
      changedAt: NOW - 900 * HOUR,
    },
    waiting: Array.from({ length: name === TWICE ? 2 : 1 }, (_, at) => ({
      version: `${name}-w${String(at + 1)}`,
      environment: OWNER,
      gone: false,
      name,
      by: { person: at === 0 ? "Maya Chen" : "Sam Ortiz", bot: null },
      reason: "It came up twice this week.",
      at: NOW - (index * 5 + at + 1) * HOUR,
    })),
  };
}

/** A long text, so that an opened change stands taller than the list's room. */
function textOf(version: string): string {
  const rules = Array.from(
    { length: 12 },
    (_, index) => `- Rule ${String(index + 1)}.`,
  ).join("\n");
  const added = version.endsWith("-v1") ? "" : `- Added by ${version}.\n`;
  return `# ${version.replace(/-[vw]\d+$/, "")}\n\n${rules}\n${added}`;
}

const listHeld = Promise.withResolvers<void>();
window.addEventListener("answer-list", () => listHeld.resolve());

async function answerTo(route: SkillsRoute, body: object): Promise<object> {
  if (route === "list") {
    if (PARAMS.has("hold")) await listHeld.promise;
    return {
      reviewer: true,
      newSkillsMode: "supervised",
      skills: NAMES.map(listed),
    };
  }
  if (route === "version" && "version" in body) {
    const version = String(body.version);
    return {
      version,
      name: version.replace(/-[vw]\d+$/, ""),
      gone: false,
      places: PLACES,
      files: [{ path: "SKILL.md", sha256: `sha-${version}` }],
    };
  }
  if (route === "files" && "sha256" in body && Array.isArray(body.sha256))
    return {
      files: body.sha256.map((sha) => ({
        sha256: String(sha),
        content: btoa(textOf(String(sha).replace(/^sha-/, ""))),
      })),
    };
  if (route === "deleted") return { skills: [] };
  if (route === "log") return { readAt: NOW, seenUpTo: NOW, entries: [] };
  if (route === "seen") return { seenUpTo: NOW };
  throw new Error(`The page does not ask for ${route}.`);
}

const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** A runner host that accepts the fixture's sign-in and serves the store. */
class StoreRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }

  override async skillsRequest(
    _bearerToken: string,
    route: SkillsRoute,
    body: object,
  ): Promise<SkillsRequestResult> {
    const answer = await answerTo(route, body);
    return { kind: "answered", status: 200, text: JSON.stringify(answer) };
  }
}

const runnerHost = new StoreRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "skill-review-list-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);

const CONTENT = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Go through these skill changes with me, and tell me what you would do with each.",
        },
      ],
    },
    skillReviewNode({
      environmentId: ENVIRONMENT_ID,
      environmentName: "Acme",
      skills: NAMES.map((name) => ({
        skillId: name,
        name,
        what: name === TWICE ? "2 changes" : "change",
        kind: name === TWICE ? "2 changes" : "Change",
        changes: name === TWICE ? 2 : 1,
        included: true,
      })),
    }),
  ],
};

function none(): void {
  // Nothing on this page sends or drops anything.
}

function MessageBox(): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [expanded, setExpanded] = useState(PARAMS.has("expanded"));
  return (
    <ComposerShell
      expansion={{ expanded, onExpandedChange: setExpanded }}
      pickerStore={pickerStore}
      onDragOver={none}
      onDragEnter={none}
      onDragLeave={none}
      onDrop={none}
      dragOverlayVariant={null}
      utilityRail={
        PARAMS.has("rail") ? (
          <Button type="button" variant="outline" size="xs">
            Drafts 3
          </Button>
        ) : null
      }
      attachmentsStrip={null}
      editor={
        <ComposerPromptEditor
          initialContent={CONTENT}
          initialSelection={null}
          pickerStore={pickerStore}
          placeholder="Message"
          editorClassName={undefined}
          isActive
          disabled={false}
          slashProviderId="claude"
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={none}
          onSelectionChange={none}
          onSubmit={none}
          onPaste={none}
          onDragOver={none}
          onDrop={none}
          onKeyDown={undefined}
          onFocus={none}
          onBlur={none}
          onEditorReady={null}
        />
      }
      toolbar={
        <div className="flex justify-end px-3 pb-2.5">
          <Button type="button" size="xs">
            Send
          </Button>
        </div>
      }
    />
  );
}

function previewRow(): PoolDraftRow {
  const draft = composerDocument("pool-1", 1, {
    epicId: "epic-1",
    chatId: "chat-1",
  });
  if (draft.kind !== "chat-composer") throw new Error("fixture kind");
  return {
    kind: "chat",
    id: "pool-1",
    preview: "Go through these skill changes",
    content: CONTENT,
    lastTouchedAt: NOW,
    open: false,
    foreign: true,
    chatId: "chat-1",
    epicId: "epic-1",
    ownerHostId: "host-offline",
    chatTitle: "Release notes",
    epicTitle: "Mobile launch",
    poolDraft: draft,
  };
}

function SignedInPage(): ReactNode {
  const auth = useHostBinding()?.auth ?? null;
  const started = useRef(false);
  useEffect(() => {
    if (auth === null || started.current) return;
    started.current = true;
    void auth.ingestProjectedSessionSnapshot({
      status: "signed-in",
      token: SIGN_IN_TOKEN,
      profile: {
        userId: VIEWER_ID,
        userName: "List Viewer",
        email: "list@example.invalid",
        avatarUrl: null,
      },
      contextMetadata: { userId: VIEWER_ID, username: "List Viewer" },
      signedOutCause: null,
    });
  }, [auth]);
  if (PARAMS.has("preview"))
    return (
      <Dialog open>
        <DialogContent
          className="flex max-h-[80dvh] flex-col overflow-hidden sm:max-w-2xl"
          aria-describedby={undefined}
        >
          <DraftDetail
            row={previewRow()}
            sourceChip={null}
            onBack={none}
            onCopy={none}
          />
        </DialogContent>
      </Dialog>
    );
  return (
    // The box opened to full height is fixed against the surface it sits on,
    // which a transform makes of this one.
    <main className="relative h-safe-dvh [transform:translateZ(0)] overflow-hidden bg-background text-foreground">
      <div className="mx-auto max-w-3xl p-4 text-ui text-muted-foreground">
        {Array.from({ length: 24 }, (_, index) => (
          <p key={index}>Line {index + 1} of the chat above.</p>
        ))}
      </div>
      <div className="absolute inset-x-0 bottom-0 bg-background">
        <div className="mx-auto w-full max-w-3xl px-4 pt-2 pb-4">
          <MessageBox />
        </div>
      </div>
    </main>
  );
}

const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "skill-review-list",
  extra: {},
});

export function Page(): ReactNode {
  return (
    <TestRouterProvider>
      <FixtureProviders
        queryClient={queryClient}
        runnerHost={runnerHost}
        messengerFactory={messengerFactory}
      >
        <ThemeProvider>
          <SignedInPage />
        </ThemeProvider>
      </FixtureProviders>
    </TestRouterProvider>
  );
}

mountFixturePage(Page);
