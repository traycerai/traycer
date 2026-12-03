import {
  channelState,
  cleanupChannelFixture,
  resetChannelFixture,
  mocks,
  activityStore,
  BOT_ID,
  HOST_ID,
  CHANNEL_ID,
  THREAD_ID,
  POST_ID,
  POST_REQUEST,
  POST_TEXT,
  TEAMMATE_USER_ID,
  BOUND_HOST_ID,
  textDoc,
  memberPost,
  postThread,
  sessionOn,
  failedOn,
  trunkFailedOn,
  createChannelStore,
  mountChannel,
  mountChannelWith,
  channelBox,
} from "@/components/bots/__tests__/bot-channel-failed-answer-fixture";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { botReply } from "@/components/bots/__tests__/bot-turn-test-support";
import {
  negotiateBotSend,
  resetBotFailedRequestSupport,
  signInViewer,
  VIEWER_USER_ID,
} from "@/components/bots/__tests__/bot-failed-request-test-support";
import type {
  BotActivity,
  BotSessionActivity,
} from "@/hooks/bots/use-bot-activity";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { sandboxRefusalCopyFor } from "@/components/chat/segments/sandbox-refusal-copy";
import {
  installHostDirectoryRows,
  plainHostEntry,
  sandboxHostEntry,
  sandboxHostEntryWithoutOwner,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

import { textOf } from "@/components/bots/__tests__/bot-box-test-support";

beforeEach(resetChannelFixture);
afterEach(cleanupChannelFixture);

describe("<BotChannelView tiles={null} /> Retry on a post the bot failed to answer", () => {
  it("re-delivers the post as it is, as a channel post", async () => {
    const user = userEvent.setup();
    activityStore.setState({ activity: trunkFailedOn(POST_REQUEST) });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    await user.click(
      within(screen.getByTestId("bot-member-row")).getByTestId(
        "bot-message-retry",
      ),
    );

    expect(channelState.sent).toEqual([
      {
        botId: BOT_ID,
        conversationId: CHANNEL_ID,
        text: POST_TEXT,
        threadId: null,
        announcementId: null,
        redeliver: { requestId: POST_REQUEST },
        supersedes: null,
        answer: null,
      },
    ]);
  });

  it("offers it, still as a channel post, when the thread the post opened is the session that failed", async () => {
    const user = userEvent.setup();
    mocks.threads = [postThread(VIEWER_USER_ID)];
    activityStore.setState({
      activity: {
        trunk: null,
        threads: { [THREAD_ID]: failedOn(POST_REQUEST) },
      },
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    await user.click(
      within(screen.getByTestId("bot-member-row")).getByTestId(
        "bot-message-retry",
      ),
    );

    expect(channelState.sent).toHaveLength(1);
    expect(channelState.sent[0].threadId).toBeNull();
    expect(channelState.sent[0].redeliver).toEqual({ requestId: POST_REQUEST });
  });

  it("is not offered while the session failed on a different request", () => {
    activityStore.setState({ activity: trunkFailedOn("req-other") });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expect(screen.getByText(POST_TEXT)).toBeTruthy();
    expect(screen.queryByTestId("bot-message-retry")).toBeNull();
    expect(screen.queryByTestId("bot-message-edit")).toBeNull();
  });
});

describe("<BotChannelView tiles={null} /> a host that cannot retry or replace", () => {
  /** The trunk failed on the post with a sign-out, the fix the person can still make. */
  function signedOut(): BotActivity {
    return {
      trunk: {
        ...failedOn(POST_REQUEST),
        reason: {
          summary: "Claude is signed out.",
          code: null,
          harnessId: "claude",
          action: "sign-in",
        },
      },
      threads: {},
    };
  }

  /** The post's line says why and offers Sign in, with no Retry or Edit anywhere. */
  function expectFailureWithoutSends(): void {
    const line = within(screen.getByTestId("bot-member-row")).getByTestId(
      "bot-message-unanswered",
    );
    expect(line.textContent).toBe(
      "Not answered: Claude is signed out. · Sign in",
    );
    expect(screen.queryByTestId("bot-message-retry")).toBeNull();
    expect(screen.queryByTestId("bot-message-edit")).toBeNull();
    expect(screen.queryByTestId("bot-message-unanswered-retry")).toBeNull();
    expect(screen.queryByTestId("bot-message-unanswered-edit")).toBeNull();
  }

  it("says why the post was not answered, and offers Sign in but neither Retry nor Edit, on a host that negotiated bot.conversation.send 1.0", () => {
    negotiateBotSend(HOST_ID, { major: 1, minor: 0 });
    activityStore.setState({ activity: signedOut() });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expectFailureWithoutSends();
  });

  it("says why, and offers neither Retry nor Edit, while no handshake with the host is known", () => {
    resetBotFailedRequestSupport();
    signInViewer(VIEWER_USER_ID);
    activityStore.setState({ activity: signedOut() });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expectFailureWithoutSends();
  });

  it("offers both once the host's handshake reaches 1.1, without remounting", () => {
    negotiateBotSend(HOST_ID, { major: 1, minor: 0 });
    activityStore.setState({ activity: trunkFailedOn(POST_REQUEST) });
    mountChannel(null, memberPost(VIEWER_USER_ID));
    expect(screen.queryByTestId("bot-message-retry")).toBeNull();

    act(() => {
      negotiateBotSend(HOST_ID, { major: 1, minor: 1 });
    });

    expect(screen.getByTestId("bot-message-retry")).toBeTruthy();
    expect(screen.getByTestId("bot-message-edit")).toBeTruthy();
  });
});

describe("<BotChannelView tiles={null} /> a post the bot parked on", () => {
  it("offers Retry, re-delivered as it is, on the post the trunk's parked queue holds", async () => {
    const user = userEvent.setup();
    activityStore.setState({
      activity: { trunk: sessionOn("parked", POST_REQUEST), threads: {} },
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    await user.click(
      within(screen.getByTestId("bot-member-row")).getByTestId(
        "bot-message-retry",
      ),
    );

    expect(channelState.sent).toHaveLength(1);
    expect(channelState.sent[0].redeliver).toEqual({ requestId: POST_REQUEST });
    expect(channelState.sent[0].threadId).toBeNull();
  });

  it("offers Retry on the post when the thread it opened is the session that parked", () => {
    mocks.threads = [postThread(VIEWER_USER_ID)];
    activityStore.setState({
      activity: {
        trunk: null,
        threads: { [THREAD_ID]: sessionOn("parked", POST_REQUEST) },
      },
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expect(screen.getByTestId("bot-message-retry")).toBeTruthy();
  });

  it("offers Retry on a post parked on its first delivery, before any turn took it", () => {
    // As the host reports a delivery it could not start: no turn ever began,
    // and the parked entry names the request the queue is held on.
    const summary =
      "Queue paused because a conversation message could not be delivered: the chat has no workspace to run in.";
    activityStore.setState({
      activity: {
        trunk: {
          state: "parked",
          startedAt: null,
          step: null,
          requestId: POST_REQUEST,
          reason: { summary, code: null, harnessId: "claude", action: "none" },
        },
        threads: {},
      },
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expect(
      within(screen.getByTestId("bot-member-row")).getByTestId(
        "bot-message-retry",
      ),
    ).toBeTruthy();
    expect(screen.getByText(new RegExp(summary.slice(0, 40)))).toBeTruthy();
  });

  it("offers nothing when the parked session carries no request", () => {
    activityStore.setState({
      activity: { trunk: sessionOn("parked", null), threads: {} },
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expect(screen.getByText(POST_TEXT)).toBeTruthy();
    expect(screen.queryByTestId("bot-message-retry")).toBeNull();
    expect(screen.queryByTestId("bot-message-edit")).toBeNull();
  });
});

describe("<BotChannelView tiles={null} /> a post the bot failed to answer, seen by someone other than its sender", () => {
  /** Every member sees that the post failed; only its sender is offered an action. */
  function lineOnPost(): HTMLElement {
    return within(screen.getByTestId("bot-member-row")).getByTestId(
      "bot-message-unanswered",
    );
  }

  it("says the post was not answered to a teammate, with no Retry and no Edit, and sends nothing", () => {
    activityStore.setState({ activity: trunkFailedOn(POST_REQUEST) });
    mountChannel(null, memberPost(TEAMMATE_USER_ID));
    const row = screen.getByTestId("bot-member-row");

    expect(lineOnPost().getAttribute("data-state")).toBe("failed");
    expect(lineOnPost().textContent).toMatch(/^Not answered/);
    expect(within(row).queryByTestId("bot-message-retry")).toBeNull();
    expect(
      within(row).queryByTestId("bot-message-unanswered-retry"),
    ).toBeNull();
    expect(within(row).queryByTestId("bot-message-edit")).toBeNull();
    expect(within(row).queryAllByRole("button", { name: "Retry" })).toEqual([]);
    expect(channelState.sent).toEqual([]);
  });

  it("offers a teammate no Retry on a post held, not yet started, either", () => {
    activityStore.setState({
      activity: { trunk: sessionOn("parked", POST_REQUEST), threads: {} },
    });
    mountChannel(null, memberPost(TEAMMATE_USER_ID));
    const row = screen.getByTestId("bot-member-row");

    expect(lineOnPost().getAttribute("data-state")).toBe("parked");
    expect(within(row).queryAllByRole("button", { name: "Retry" })).toEqual([]);
  });

  it("offers a teammate no Retry on the thread anchor, in the thread the post opened, and says it failed", () => {
    mocks.threads = [postThread(TEAMMATE_USER_ID)];
    activityStore.setState({
      activity: {
        trunk: null,
        threads: { [THREAD_ID]: failedOn(POST_REQUEST) },
      },
    });
    mountChannel(
      {
        anchorMessageId: POST_ID,
        announcement: false,
        anchorKind: null,
        sent: null,
      },
      memberPost(TEAMMATE_USER_ID),
    );

    const anchor = screen.getByTestId("bot-thread-anchor");
    expect(within(anchor).getByTestId("bot-message-unanswered")).toBeTruthy();
    expect(
      within(anchor).queryByTestId("bot-message-unanswered-retry"),
    ).toBeNull();
    expect(
      within(anchor).queryByTestId("bot-message-unanswered-edit"),
    ).toBeNull();
  });

  it("offers a viewer who is not signed in no Retry and no Edit, and still says the post failed", () => {
    useAuthStore.setState({ profile: null });
    activityStore.setState({ activity: trunkFailedOn(POST_REQUEST) });
    mountChannel(null, memberPost(VIEWER_USER_ID));
    const row = screen.getByTestId("bot-member-row");

    expect(lineOnPost().getAttribute("data-state")).toBe("failed");
    expect(within(row).queryAllByRole("button", { name: "Retry" })).toEqual([]);
    expect(screen.queryByTestId("bot-message-edit")).toBeNull();
  });
});

describe("<BotChannelView tiles={null} /> a post the bot has since moved on from", () => {
  it("loses Retry and Edit when the session's activity moves on", () => {
    activityStore.setState({ activity: trunkFailedOn(POST_REQUEST) });
    mountChannel(null, memberPost(VIEWER_USER_ID));
    expect(screen.getByTestId("bot-message-retry")).toBeTruthy();
    expect(screen.getByTestId("bot-message-edit")).toBeTruthy();

    act(() => {
      activityStore.setState({
        activity: {
          trunk: {
            state: "replying",
            startedAt: 3_000,
            step: null,
            requestId: POST_REQUEST,
            reason: null,
          },
          threads: {},
        },
      });
    });

    expect(screen.queryByTestId("bot-message-retry")).toBeNull();
    expect(screen.queryByTestId("bot-message-edit")).toBeNull();
    expect(screen.queryByTestId("bot-message-unanswered")).toBeNull();
    expect(screen.getByText(POST_TEXT)).toBeTruthy();
  });
});

describe("<BotChannelView tiles={null} /> the line under a post the bot did not answer", () => {
  const GROK_OUTDATED =
    "Your Grok CLI version (1.0.5) is outdated. Update to 1.0.13 or later.";

  /** The trunk failed or parked answering the post, saying why. */
  function trunkWithReason(
    state: "failed" | "parked",
    reason: NonNullable<BotSessionActivity["reason"]>,
  ): BotActivity {
    return {
      trunk: { ...sessionOn(state, POST_REQUEST), reason },
      threads: {},
    };
  }

  function lineOf(scope: HTMLElement): HTMLElement {
    return within(scope).getByTestId("bot-message-unanswered");
  }

  it("says it under the post in the host's words, with Retry and Edit, and nothing above the box", async () => {
    const user = userEvent.setup();
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: GROK_OUTDATED,
        code: null,
        harnessId: "grok",
        action: "none",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    const row = screen.getByTestId("bot-member-row");
    const line = lineOf(row);
    expect(line.textContent).toBe(
      `Not answered: ${GROK_OUTDATED} · Retry · Edit`,
    );
    expect(line.getAttribute("data-state")).toBe("failed");
    expect(line.className).toContain("text-destructive");
    expect(screen.queryByTestId("bot-channel-unanswered")).toBeNull();
    expect(screen.queryByTestId("bot-thread-unanswered")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(line).queryByText("Under the hood")).toBeNull();

    await user.click(within(line).getByRole("button", { name: "Retry" }));
    expect(channelState.sent).toHaveLength(1);
    expect(channelState.sent[0].redeliver).toEqual({ requestId: POST_REQUEST });
    expect(channelState.sent[0].threadId).toBeNull();

    await user.click(within(line).getByRole("button", { name: "Edit" }));
    expect(textOf(channelBox())).toBe(POST_TEXT);
    expect(screen.getByTestId("bot-channel-composer-editing")).toBeTruthy();
  });

  it("says a sandbox's refusal in the words the transcript's error row gives it, and keeps the host's summary for any other code", () => {
    const raw = "SANDBOX_FROZEN: sandbox host 'sbx-1': the sandbox is paused";
    const copy = sandboxRefusalCopyFor("SANDBOX_FROZEN", raw);
    if (copy === null) throw new Error("SANDBOX_FROZEN has a refusal row");
    installHostDirectoryRows([sandboxHostEntry(BOUND_HOST_ID, null)]);
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: raw,
        code: "SANDBOX_FROZEN",
        harnessId: "claude",
        action: "none",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    const line = lineOf(screen.getByTestId("bot-member-row"));
    expect(line.textContent).toBe(
      `Not answered: ${copy.description} · Retry · Edit`,
    );
    expect(line.textContent).not.toContain(raw);

    act(() => {
      activityStore.setState({
        activity: trunkWithReason("failed", {
          summary: GROK_OUTDATED,
          code: "PROVIDER_UNAUTHENTICATED",
          harnessId: "claude",
          action: "none",
        }),
      });
    });
    expect(lineOf(screen.getByTestId("bot-member-row")).textContent).toBe(
      `Not answered: ${GROK_OUTDATED} · Retry · Edit`,
    );
  });

  describe("a turn the bot's sandbox ran out of credits on", () => {
    const FROZEN_RAW =
      "SANDBOX_FROZEN: sandbox host 'sbx-1': the sandbox is paused";
    const ENDED_TURN = "This sandbox ran out of credits, which ended the turn.";
    const ACME = { id: "team-acme", name: "Acme" };

    function frozenLine(rows: ReadonlyArray<HostDirectoryEntry>): HTMLElement {
      installHostDirectoryRows(rows);
      activityStore.setState({
        activity: trunkWithReason("failed", {
          summary: FROZEN_RAW,
          code: "SANDBOX_FROZEN",
          harnessId: "claude",
          action: "none",
        }),
      });
      mountChannel(null, memberPost(VIEWER_USER_ID));
      return lineOf(screen.getByTestId("bot-member-row"));
    }

    it("tells a team's member to wait for the team's credits, not to add any", () => {
      const line = frozenLine([sandboxHostEntry(BOUND_HOST_ID, ACME)]);

      expect(line.textContent).toBe(
        `Not answered: ${ENDED_TURN} Once Acme has credits again, send a message to pick up where it stopped. · Retry · Edit`,
      );
      expect(line.textContent).not.toContain("Add credits");
    });

    it("tells the team's billing Admin to add credits", () => {
      mocks.billingAdmin = true;
      const line = frozenLine([sandboxHostEntry(BOUND_HOST_ID, ACME)]);

      expect(line.textContent).toBe(
        `Not answered: ${ENDED_TURN} Add credits, then send a message to pick up where it stopped. · Retry · Edit`,
      );
    });

    it("tells no remedy for a sandbox whose row names no owner", () => {
      const line = frozenLine([sandboxHostEntryWithoutOwner(BOUND_HOST_ID)]);

      expect(line.textContent).toBe(
        `Not answered: ${ENDED_TURN} · Retry · Edit`,
      );
      expect(line.textContent).not.toContain("Add credits");
    });

    it("tells no remedy while no host runs the bot", () => {
      channelState.boundHostId = null;
      const line = frozenLine([sandboxHostEntry(BOUND_HOST_ID, null)]);

      expect(line.textContent).toBe(
        `Not answered: ${ENDED_TURN} · Retry · Edit`,
      );
    });

    it("tells no remedy when the bot runs on a computer that is not a sandbox", () => {
      const line = frozenLine([plainHostEntry(BOUND_HOST_ID)]);

      expect(line.textContent).toBe(
        `Not answered: ${ENDED_TURN} · Retry · Edit`,
      );
    });
  });

  it("adds Sign in for a sign-out, which opens Settings ▸ Providers at that provider on the host that runs the bot, not the one serving the tab", async () => {
    const user = userEvent.setup();
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: "Claude is signed out.",
        code: null,
        harnessId: "claude",
        action: "sign-in",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    const line = lineOf(screen.getByTestId("bot-member-row"));
    expect(line.textContent).toBe(
      "Not answered: Claude is signed out. · Retry · Edit · Sign in",
    );
    await user.click(within(line).getByRole("button", { name: "Sign in" }));

    const focus = useProvidersFocusStore.getState();
    expect(focus.focusHarnessId).toBe("claude");
    expect(focus.focusHostId).toBe(BOUND_HOST_ID);
    expect(focus.focusTargetHostId).toBe(BOUND_HOST_ID);
    expect(mocks.openSettings).toHaveBeenCalledTimes(1);
    expect(mocks.openSettings.mock.calls[0][0].section).toBe("providers");
    expect(mocks.openSettings.mock.calls[0][0].hostId).toBe(BOUND_HOST_ID);
    expect(channelState.sent).toEqual([]);
  });

  it("adds Update for an out-of-date command-line tool, which updates the provider on the host that runs the bot", async () => {
    const user = userEvent.setup();
    recordNegotiatedHostManifest(BOUND_HOST_ID, {
      "providers.ensurePack": { major: 1, minor: 0 },
    });
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: "Grok's command-line tool is out of date.",
        code: "provider_outdated",
        harnessId: "grok",
        action: "update-provider",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    const line = lineOf(screen.getByTestId("bot-member-row"));
    expect(line.textContent).toBe(
      "Not answered: Grok's command-line tool is out of date. · Retry · Edit · Update",
    );
    await user.click(within(line).getByRole("button", { name: "Update" }));

    await waitFor(() => expect(channelState.ensured).toEqual(["grok"]));
    expect(channelState.sent).toEqual([]);
  });

  it("offers no Update where the bot's host cannot update the tool, and says who does", () => {
    const owner =
      "Grok's command-line tool is out of date. The host's owner can update it.";
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: owner,
        code: "provider_outdated_host_owner",
        harnessId: "grok",
        action: "none",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expect(lineOf(screen.getByTestId("bot-member-row")).textContent).toBe(
      `Not answered: ${owner} · Retry · Edit`,
    );
  });

  it("offers no Sign in while no host runs the bot, and still says why", () => {
    channelState.boundHostId = null;
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: "Claude is signed out.",
        code: null,
        harnessId: "claude",
        action: "sign-in",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    expect(lineOf(screen.getByTestId("bot-member-row")).textContent).toBe(
      "Not answered: Claude is signed out. · Retry · Edit",
    );
  });

  it("opens Settings on the bot's host with no earlier focus left armed when the harness is not one this client knows", async () => {
    const user = userEvent.setup();
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-other",
      profileId: "profile-other",
      startSignIn: true,
    });
    activityStore.setState({
      activity: trunkWithReason("failed", {
        summary: "Signed out.",
        code: null,
        harnessId: "not-a-harness",
        action: "sign-in",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    await user.click(
      within(lineOf(screen.getByTestId("bot-member-row"))).getByRole("button", {
        name: "Sign in",
      }),
    );

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: null,
      focusHostId: null,
      focusTargetHostId: null,
      focusProfileId: null,
      startSignIn: false,
    });
    expect(mocks.openSettings).toHaveBeenCalledTimes(1);
    expect(mocks.openSettings.mock.calls[0][0].hostId).toBe(BOUND_HOST_ID);
  });

  it("says a parked post in the warning colour with the parked summary, and offers Retry alone", () => {
    const summary =
      "Queue paused because a conversation message could not be delivered.";
    activityStore.setState({
      activity: trunkWithReason("parked", {
        summary,
        code: null,
        harnessId: "claude",
        action: "sign-in",
      }),
    });
    mountChannel(null, memberPost(VIEWER_USER_ID));

    const row = screen.getByTestId("bot-member-row");
    const line = lineOf(row);
    expect(line.getAttribute("data-state")).toBe("parked");
    expect(line.className).toContain("text-warning-foreground");
    expect(line.textContent).toBe(`Not answered: ${summary} · Retry`);
    // The viewer's own post, yet no Edit on hover either: a held answer
    // offers Retry alone.
    expect(within(row).getByTestId("bot-message-retry")).toBeTruthy();
    expect(within(row).queryByTestId("bot-message-edit")).toBeNull();
  });

  it("says it under the post a thread opens on, inside the thread, and not above the thread's box", () => {
    mocks.threads = [postThread(VIEWER_USER_ID)];
    activityStore.setState({
      activity: {
        trunk: null,
        threads: {
          [THREAD_ID]: {
            ...sessionOn("failed", POST_REQUEST),
            reason: {
              summary: GROK_OUTDATED,
              code: null,
              harnessId: "grok",
              action: "none",
            },
          },
        },
      },
    });
    mountChannel(
      {
        anchorMessageId: POST_ID,
        announcement: false,
        anchorKind: null,
        sent: null,
      },
      memberPost(VIEWER_USER_ID),
    );

    const anchor = screen.getByTestId("bot-thread-anchor");
    expect(lineOf(anchor).textContent).toBe(
      `Not answered: ${GROK_OUTDATED} · Retry · Edit`,
    );
    expect(screen.queryByTestId("bot-thread-unanswered")).toBeNull();
    expect(screen.queryByTestId("bot-channel-unanswered")).toBeNull();
  });
});

describe("a frozen turn in a bot's channel or thread draws no error row, and the summary says it", () => {
  const FROZEN_RAW =
    "SANDBOX_FROZEN: sandbox host 'sbx-1': the sandbox is paused";
  const FROZEN_REASON = {
    summary: FROZEN_RAW,
    code: "SANDBOX_FROZEN",
    harnessId: "claude",
    action: "none",
  } as const;
  const TWO_SENTENCES =
    "This sandbox ran out of credits, which ended the turn. Add credits, then send a message to pick up where it stopped.";

  function frozenTurn(): Message {
    const turn = botReply({
      messageId: "turn-frozen",
      text: "",
      timestamp: 2_000,
    });
    return {
      ...turn,
      blocks: [
        {
          type: "error",
          blockId: "turn-frozen:error",
          status: "completed",
          timestamp: 2_000,
          parentBlockId: null,
          message: FROZEN_RAW,
          recoverable: false,
          code: "SANDBOX_FROZEN",
          failure: null,
        },
      ],
    };
  }

  function expectNoErrorRow(): void {
    expect(document.querySelector("[data-failure-presentation]")).toBeNull();
    expect(screen.queryByText(/^Paused:/)).toBeNull();
    expect(screen.queryByText(FROZEN_RAW)).toBeNull();
  }

  it("in the channel", () => {
    installHostDirectoryRows([sandboxHostEntry(BOUND_HOST_ID, null)]);
    activityStore.setState({
      activity: {
        trunk: { ...sessionOn("failed", POST_REQUEST), reason: FROZEN_REASON },
        threads: {},
      },
    });
    mountChannelWith(null, [memberPost(VIEWER_USER_ID), frozenTurn()]);

    expect(screen.getByTestId("bot-reply-row")).toBeTruthy();
    expectNoErrorRow();
    expect(
      within(screen.getByTestId("bot-member-row")).getByTestId(
        "bot-message-unanswered",
      ).textContent,
    ).toBe(`Not answered: ${TWO_SENTENCES} · Retry · Edit`);
  });

  it("in a thread's panel", () => {
    const requestId = "req-thread-reply";
    const threadReply: Message = {
      role: "user",
      messageId: "thread-reply",
      sender: { type: "user", userId: VIEWER_USER_ID },
      sessionAnchor: null,
      message: {
        kind: "user",
        content: textDoc("thread-reply"),
        browserAnnotations: [],
      },
      timestamp: 3_000,
      conversationRequest: {
        requestId,
        resolvedAt: null,
        resolvedByMessageId: null,
      },
    };
    installHostDirectoryRows([sandboxHostEntry(BOUND_HOST_ID, null)]);
    mocks.threads = [postThread(VIEWER_USER_ID)];
    mocks.threadHandle = {
      store: createChannelStore([threadReply, frozenTurn()]),
    } as ChatSessionStoreHandle;
    activityStore.setState({
      activity: {
        trunk: null,
        threads: {
          [THREAD_ID]: {
            ...failedOn(requestId),
            reason: FROZEN_REASON,
          },
        },
      },
    });
    mountChannelWith(
      {
        anchorMessageId: POST_ID,
        announcement: false,
        anchorKind: null,
        sent: null,
      },
      [memberPost(VIEWER_USER_ID)],
    );

    const panel = screen.getByTestId("bot-thread-panel");
    expect(within(panel).getByTestId("bot-reply-row")).toBeTruthy();
    expectNoErrorRow();
    expect(
      within(panel).getByTestId("bot-message-unanswered").textContent,
    ).toBe(`Not answered: ${TWO_SENTENCES} · Retry · Edit`);
  });
});
