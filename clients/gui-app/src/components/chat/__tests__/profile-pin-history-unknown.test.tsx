import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSessionAnchor } from "@traycer/protocol/persistence/epic/schemas";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { TombstonedProfileProvider } from "@/components/chat/tombstoned-profile-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  pinProfile,
  providerState,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type { RemovedProviderProfile } from "@/components/providers/provider-profile-model";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifact: () => null,
  useOpenEpicId: () => "epic-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

const HOST_ID = "desk-1";

function managed(input: {
  readonly profileId: string;
  readonly label: string;
  readonly aliases: readonly string[];
}): ProviderProfile {
  return pinProfile({
    profileId: input.profileId,
    label: input.label,
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
    aliases: input.aliases,
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });
}

function message(profileId: string): ChatMessageModel {
  const anchor: ChatSessionAnchor = {
    harnessId: "codex",
    hostId: HOST_ID,
    sessionId: "session-1",
    sessionWorkspaceSnapshot: {
      workspaceKind: "session-snapshot",
      primaryWorkspace: "desk-folder",
      secondaryWorkspaces: [],
    },
    codexTurnId: "turn-1",
    codexUserMessageId: "user-1",
    createdAt: 100,
    coveredUntilMessageId: null,
    profileId,
    labelSnapshot: "Old",
    accountUuid: null,
    accentColor: null,
  };
  return {
    id: "message-1",
    role: "user",
    content: "hello",
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: 1,
    completedAt: null,
    stopped: null,
    persistentMessageId: "message-1",
    senderLabel: "You",
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: anchor,
    steerBadge: null,
  };
}

function renderFooter(input: {
  readonly profiles: readonly ProviderProfile[];
  readonly removed: readonly RemovedProviderProfile[];
  readonly profileId: string;
}): void {
  render(
    <TombstonedProfileProvider
      providers={[
        providerState({
          providerId: "codex",
          authStatus: "authenticated",
          profiles: input.profiles,
        }),
      ]}
      removedProfiles={input.removed}
      hostId={HOST_ID}
    >
      <ChatExpansionTestProviders tileInstanceId="pin-footer-tile">
        <TooltipProvider>
          <UserMessageBody actions={null} message={message(input.profileId)} />
        </TooltipProvider>
      </ChatExpansionTestProviders>
    </TombstonedProfileProvider>,
  );
}

const live = managed({
  profileId: "loc-new",
  label: "Work",
  aliases: ["rec-old"],
});
const other = managed({ profileId: "other-row", label: "Side", aliases: [] });

describe("transcript footer for a pin minted on this host", () => {
  afterEach(() => cleanup());

  it("a live row that lists the pin as an alias draws no footer", () => {
    renderFooter({
      profiles: [other, live],
      removed: [],
      profileId: "rec-old",
    });
    expect(screen.queryByText(/Ran on/)).toBeNull();
  });

  it("a removal entry for the pin reads removed", () => {
    renderFooter({
      profiles: [other],
      removed: [
        removedEntry({
          providerId: "codex",
          profileId: "rec-old",
          aliases: [],
        }),
      ],
      profileId: "rec-old",
    });
    expect(screen.getByText("Ran on Old (removed)")).toBeDefined();
  });

  it("an unresolved pin is not called removed", () => {
    renderFooter({
      profiles: [other],
      removed: [],
      profileId: "rec-old",
    });
    expect(screen.getByText("Ran on Old")).toBeDefined();
    expect(screen.queryByText(/\(removed\)/)).toBeNull();
  });
});
