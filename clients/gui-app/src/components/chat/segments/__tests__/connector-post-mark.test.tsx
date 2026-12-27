import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ChatConnectorPostRequest,
  ChatConnectorPostResponse,
} from "@traycer/protocol/host/chat/connector-post";
import type { ConnectorPostStamp } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  ConnectorPostFiles,
  ConnectorPostMark,
} from "@/components/chat/segments/connector-post-mark";
import { ActivityTabContentContext } from "@/components/courier/outside-activity-context";
import { ProposalEditContext } from "@/components/chat/segments/trigger-proposal-context";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { HostRpcRegistry } from "@/lib/host";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import {
  OUTSIDE_BOT_ID,
  OUTSIDE_EPIC_ID,
  renderInBotChat,
} from "./outside-bot-test-support";

const openLink = vi.hoisted(() => vi.fn());
const host = vi.hoisted<{ binding: { hostClient: unknown } | null }>(() => ({
  binding: null,
}));

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => host.binding,
}));

afterEach(() => {
  cleanup();
  coolAllEpics();
  resetNegotiatedManifests();
  openLink.mockReset();
  host.binding = null;
  vi.restoreAllMocks();
});

const POSTED: ConnectorPostStamp = {
  sendId: "send-1",
  provider: "slack",
  place: { id: "C-eng", name: "#eng", kind: "public" },
  thread: null,
  status: "posted",
  cause: null,
  reason: null,
  text: "The build passed.",
  files: [],
  url: "https://acme.slack.com/archives/C-eng/p1",
  dismissed: false,
};

const FAILED: ConnectorPostStamp = {
  ...POSTED,
  status: "failed",
  cause: "no_answer",
  url: null,
};

describe("ConnectorPostMark", () => {
  it("opens a sent post in the app's link opener", () => {
    render(<ConnectorPostMark blockId="block-1" post={POSTED} />);
    const button = screen.getByRole("button");
    expect(button.textContent).toBe("Sent to #eng");
    expect(button.dataset.chatFindUnit).toBe("segment:block-1:delivery");
    expect(button.dataset.findInclude).toBe("true");

    fireEvent.click(button);

    expect(openLink.mock.calls).toEqual([
      [POSTED.url, "app", expect.anything()],
    ]);
  });

  const PULL_POST: Partial<ConnectorPostStamp> = {
    provider: "github",
    place: { id: "repo:1001", name: "acme/web", kind: "project" },
    thread: "#42",
  };

  it.each<{
    readonly what: string;
    readonly post: Partial<ConnectorPostStamp>;
    readonly words: string;
  }>([
    {
      what: "a GitHub conversation",
      post: PULL_POST,
      words: "Sent to acme/web #42",
    },
    {
      what: "an answer under one line of a review",
      post: { ...PULL_POST, thread: "#42/discussion_r987" },
      words: "Sent to acme/web #42",
    },
    {
      what: "a GitHub conversation not yet confirmed",
      post: { ...PULL_POST, status: "checking" },
      words: "Checking that acme/web #42 got this",
    },
    {
      what: "a Slack direct message with only a saved account id",
      post: { place: { id: "D1", name: "U023ABCDE45", kind: "direct" } },
      words: "Sent to Slack",
    },
    {
      what: "a Slack thread, without its id",
      post: { thread: "1700000000.000100" },
      words: "Sent to #eng",
    },
  ])("names $what", ({ post, words }) => {
    const { container } = render(
      <ConnectorPostMark
        blockId="block-1"
        post={{ ...POSTED, url: null, ...post }}
      />,
    );

    // A post being checked has its spinner before the words.
    expect(container.textContent).toMatch(new RegExp(`${words}$`));
  });
  it.each([
    { thread: "!42", number: " !42" },
    { thread: "#7", number: " #7" },
    // An answer goes under the comment it answers.
    { thread: "!42#note_1007", number: " !42" },
    { thread: null, number: "" },
  ])(
    "names the merge request or issue of a post to GitLab: $thread",
    ({ thread, number }) => {
      const post: ConnectorPostStamp = {
        ...POSTED,
        provider: "gitlab",
        place: { id: "42", name: "acme/web", kind: "project" },
        thread,
      };
      const { rerender } = render(
        <ConnectorPostMark blockId="block-1" post={post} />,
      );
      expect(screen.getByRole("button").textContent).toBe(
        `Sent to acme/web${number}`,
      );

      rerender(
        <ConnectorPostMark
          blockId="block-1"
          post={{ ...post, status: "checking" }}
        />,
      );
      expect(screen.getByRole("status").textContent).toContain(
        `Checking that acme/web${number} got this`,
      );
    },
  );

  it("is no button for a sent post with nothing to open", () => {
    const { container } = render(
      <ConnectorPostMark blockId="block-1" post={{ ...POSTED, url: null }} />,
    );

    expect(container.textContent).toBe("Sent to #eng");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the issue a post went to, not its team", () => {
    const { container } = render(
      <ConnectorPostMark
        blockId="block-1"
        post={{
          ...POSTED,
          place: {
            id: "team:1",
            name: "Engineering",
            kind: "team",
            threadKey: "ENG-42",
          },
        }}
      />,
    );

    expect(container.textContent).toBe("Sent to ENG-42");
  });

  it.each<{
    readonly stamp: ConnectorPostStamp;
    readonly line: string;
  }>([
    { stamp: POSTED, line: "Sent to KAN-9" },
    {
      stamp: { ...POSTED, status: "checking", url: null },
      line: "Checking that KAN-9 got this",
    },
    { stamp: FAILED, line: "Couldn’t send to KAN-9" },
    {
      stamp: { ...FAILED, cause: "refused", reason: "Comments are closed" },
      line: "Comments are closed",
    },
  ])("names the thread by its short name: $line", ({ stamp, line }) => {
    const { container } = render(
      <ConnectorPostMark
        blockId="block-1"
        post={{
          ...stamp,
          provider: "jira",
          place: { id: "10000", name: "KAN project", kind: "project" },
          threadReference: "KAN-9",
        }}
      />,
    );

    // The checking line leads with a spinner, which has text of its own.
    expect(container.textContent).toContain(line);
  });

  it("says a post the service has not confirmed is being checked", () => {
    render(
      <ConnectorPostMark
        blockId="block-1"
        post={{ ...POSTED, status: "checking", url: null }}
      />,
    );

    expect(screen.getByText("Checking that #eng got this")).toBeTruthy();
  });

  it.each<{
    readonly cause: NonNullable<ConnectorPostStamp["cause"]>;
    readonly reason: string | null;
    readonly line: string;
    /** Set where the place is not `#eng`. */
    readonly place?: ConnectorPostStamp["place"];
    /** Set for a post that was not for Slack. */
    readonly post?: Partial<ConnectorPostStamp>;
  }>([
    {
      cause: "not_in_place" as const,
      reason: null,
      line: "Not in a direct message. Add Reviewer there in Slack.",
      place: { ...POSTED.place, name: "UAB12345CD", kind: "direct" },
    },
    {
      cause: "not_in_place" as const,
      reason: null,
      line: "Not in #eng. Add Reviewer there in Slack.",
    },
    {
      cause: "place_archived" as const,
      reason: null,
      line: "#eng is archived",
    },
    {
      cause: "refused" as const,
      reason: "Messages here need approval",
      line: "Messages here need approval",
    },
    {
      cause: "refused" as const,
      reason: "Its conversation is locked",
      line: "Not sent to acme/docs #7. Its conversation is locked",
      post: {
        ...PULL_POST,
        place: { id: "repo:1002", name: "acme/docs", kind: "project" },
        thread: "#7",
      },
    },
    { cause: "no_answer" as const, reason: null, line: "Slack didn’t answer" },
    {
      cause: "no_answer" as const,
      reason: "The comment wasn’t sent",
      line: "The comment wasn’t sent",
      post: PULL_POST,
    },
    {
      cause: "no_answer" as const,
      reason: "It wasn’t sent to GitHub",
      line: "It wasn’t sent to GitHub",
      post: { ...PULL_POST, text: null },
    },
    {
      cause: "no_answer" as const,
      reason: "Unexpected detail",
      line: "GitHub didn’t answer",
      post: PULL_POST,
    },
    {
      cause: "no_answer" as const,
      reason: null,
      line: "GitHub didn’t answer",
      post: PULL_POST,
    },
    {
      cause: "no_answer" as const,
      reason: "The comment wasn’t sent",
      line: "Slack didn’t answer",
    },
    {
      cause: "place_archived" as const,
      reason: null,
      line: "A channel is archived",
      place: { ...POSTED.place, name: "" },
    },
    {
      cause: "place_archived" as const,
      reason: null,
      line: "A private channel is archived",
      place: { ...POSTED.place, name: "", kind: "private" },
    },
    {
      cause: "not_in_place" as const,
      reason: null,
      line: "Not in a private channel. Add Reviewer there in Slack.",
      place: { ...POSTED.place, name: "", kind: "private" },
    },
  ])(
    "says why a post failed: $line",
    ({ cause, reason, line, place, post }) => {
      renderInBotChat(
        <ConnectorPostMark
          blockId="block-1"
          post={{
            ...FAILED,
            cause,
            reason,
            place: place ?? FAILED.place,
            ...post,
          }}
        />,
      );

      expect(screen.getByRole("alert").textContent).toBe(line);
    },
  );

  it.each(["The comment wasn’t sent", "It wasn’t sent to GitHub"])(
    "shows only Not sent in activity when GitHub delivery failed with %s",
    (reason) => {
      renderInBotChat(
        <ActivityTabContentContext value>
          <ConnectorPostMark
            blockId="block-1"
            post={{ ...FAILED, ...PULL_POST, reason }}
          />
        </ActivityTabContentContext>,
      );

      expect(screen.getByRole("alert").textContent).toBe("Not sent");
    },
  );

  it.each<{
    readonly provider: string;
    readonly kind: ConnectorPostStamp["place"]["kind"];
    readonly line: string;
  }>([
    {
      provider: "discord",
      kind: "public",
      line: "Couldn’t find that channel in Discord. If it’s private, add Reviewer there.",
    },
    {
      provider: "teams",
      kind: "team",
      line: "Couldn’t find that team in Teams. If it’s private, add Reviewer there.",
    },
    {
      provider: "slack",
      kind: "group",
      line: "Couldn’t find that group message in Slack.",
    },
    {
      provider: "jira",
      kind: "issue",
      line: "Couldn’t find that issue in Jira.",
    },
    {
      provider: "gitlab",
      kind: "project",
      line: "Couldn’t find that project in GitLab.",
    },
    {
      provider: "github",
      kind: "project",
      line: "Couldn’t find that repository in GitHub.",
    },
    {
      provider: "github",
      kind: "public",
      line: "Couldn’t find that repository in GitHub.",
    },
    {
      provider: "github",
      kind: "team",
      line: "Couldn’t find that repository in GitHub.",
    },
    {
      provider: "gitlab",
      kind: "public",
      line: "Couldn’t find that project in GitLab.",
    },
    {
      provider: "jira",
      kind: "team",
      line: "Couldn’t find that project in Jira.",
    },
    {
      provider: "telegram",
      kind: "public",
      line: "Couldn’t find that chat in Telegram.",
    },
    {
      provider: "telegram",
      kind: "group",
      line: "Couldn’t find that chat in Telegram.",
    },
    {
      provider: "slack",
      kind: "direct",
      line: "Not in a direct message. Add Reviewer there in Slack.",
    },
  ])(
    "reports a failed post to an unnamed place ($provider, $kind)",
    ({ provider, kind, line }) => {
      renderInBotChat(
        <ConnectorPostMark
          blockId="block-1"
          post={{
            ...FAILED,
            provider,
            cause: "not_in_place",
            place: { id: "404", name: "", kind },
          }}
        />,
      );

      expect(screen.getByRole("alert").textContent).toBe(line);
    },
  );

  it.each<{
    readonly line: string;
    readonly place: ConnectorPostStamp["place"];
  }>([
    {
      line: "Reviewer can’t post in Platform.",
      place: { id: "team:1", name: "Platform", kind: "team" },
    },
    {
      line: "Reviewer can’t post in this team.",
      place: { id: "team:1", name: "team:1", kind: "team" },
    },
    {
      line: "Reviewer can’t post in this team.",
      place: { id: "team:1", name: "", kind: "team" },
    },
    {
      line: "Reviewer can’t post in this issue.",
      place: { id: "issue:1", name: "issue:1", kind: "issue" },
    },
  ])("says in Linear that the bot may not post: $line", ({ line, place }) => {
    renderInBotChat(
      <ConnectorPostMark
        blockId="block-1"
        post={{ ...FAILED, provider: "linear", cause: "not_in_place", place }}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe(line);
  });

  it.each([
    { status: "posted" as const, words: "Sent to Slack" },
    { status: "checking" as const, words: "Checking that Slack got this" },
  ])(
    "names the service where the place has no name: $words",
    ({ status, words }) => {
      const { container } = render(
        <ConnectorPostMark
          blockId="block-1"
          post={{
            ...POSTED,
            status,
            url: null,
            place: { ...POSTED.place, name: "" },
          }}
        />,
      );

      expect(container.textContent).toContain(words);
    },
  );

  it.each([
    { provider: "telegram", words: "Sent to Telegram" },
    { provider: "slack", words: "Sent to Priya Shah" },
  ])(
    "names a private chat in $provider as its people know it: $words",
    ({ provider, words }) => {
      const { container } = render(
        <ConnectorPostMark
          blockId="block-1"
          post={{
            ...POSTED,
            provider,
            url: null,
            place: { id: "D-1", name: "Priya Shah", kind: "direct" },
          }}
        />,
      );

      expect(container.textContent).toBe(words);
    },
  );

  it("draws nothing for a failed post a person closed", () => {
    const { container } = render(
      <ConnectorPostMark
        blockId="block-1"
        post={{ ...FAILED, dismissed: true }}
      />,
    );

    expect(container.innerHTML).toBe("");
  });
});

describe("ConnectorPostFiles", () => {
  it("names the files a post carried", () => {
    const { container } = render(
      <ConnectorPostFiles
        blockId="upload"
        files={["report.pdf", "trace.log"]}
      />,
    );

    expect(
      container.querySelector('[data-chat-find-unit="segment:upload:files"]')
        ?.textContent,
    ).toBe("report.pdf, trace.log");
  });
});

describe("ConnectorPostMark, on a post that did not go out", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
  });

  afterEach(() => {
    queryClient.clear();
  });

  function computer(handlers: MockHandlerMap<HostRpcRegistry>) {
    const built = buildEnvironmentClient({ hostId: "host-a", handlers });
    host.binding = { hostClient: built.spine };
    return built.messenger;
  }

  function mark(
    cause: NonNullable<ConnectorPostStamp["cause"]>,
    canEdit: boolean,
  ): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <ProposalEditContext value={canEdit}>
          <ConnectorPostMark blockId="block-1" post={{ ...FAILED, cause }} />
        </ProposalEditContext>
      </QueryClientProvider>
    );
  }

  function buttonNames(): ReadonlyArray<string | null> {
    return screen
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
  }

  function takesPresses(): void {
    recordNegotiatedHostMethods("host-a", ["chat.connectorPost"]);
  }

  it.each([
    { cause: "no_answer" as const, buttons: ["Try again", "Dismiss"] },
    { cause: "not_in_place" as const, buttons: ["Try again", "Dismiss"] },
    { cause: "place_archived" as const, buttons: ["Dismiss"] },
    { cause: "refused" as const, buttons: ["Dismiss"] },
  ])("offers $buttons for $cause", ({ cause, buttons }) => {
    computer({});
    takesPresses();

    renderInBotChat(mark(cause, true));

    expect(buttonNames()).toEqual(buttons);
  });

  it("uses the activity failure wording and keeps retry available in a tab", () => {
    computer({});
    takesPresses();

    renderInBotChat(
      <ActivityTabContentContext value>
        {mark("no_answer", true)}
      </ActivityTabContentContext>,
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "Not sent · Slack didn’t respond",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("does not add a reason for an unclassified failed post in a tab", () => {
    renderInBotChat(
      <ActivityTabContentContext value>
        <ConnectorPostMark
          blockId="block-1"
          post={{ ...FAILED, cause: null, reason: null }}
        />
      </ActivityTabContentContext>,
    );

    expect(screen.getByRole("alert").textContent).toBe("Not sent");
  });

  it.each([
    { where: "outside a chat tile", tile: false, canEdit: true, takes: true },
    {
      where: "for someone who can't edit",
      tile: true,
      canEdit: false,
      takes: true,
    },
    {
      where: "on a computer without the method",
      tile: true,
      canEdit: true,
      takes: false,
    },
  ])("offers nothing $where", ({ tile, canEdit, takes }) => {
    computer({});
    if (takes) takesPresses();

    if (tile) renderInBotChat(mark("no_answer", canEdit));
    else render(mark("no_answer", canEdit));

    expect(buttonNames()).toEqual([]);
  });

  /** A computer whose answers to the presses are held until given. */
  function heldAnswers() {
    const held: PromiseWithResolvers<ChatConnectorPostResponse>[] = [];
    const messenger = computer({
      "chat.connectorPost": () => {
        const answer = Promise.withResolvers<ChatConnectorPostResponse>();
        held.push(answer);
        return answer.promise;
      },
    });
    takesPresses();
    return { messenger, held };
  }

  const buttonsDisabled = () =>
    screen.getAllByRole("button").map((each) => each.hasAttribute("disabled"));

  async function answerWith(
    answer: PromiseWithResolvers<ChatConnectorPostResponse>,
    response: ChatConnectorPostResponse,
  ): Promise<void> {
    await act(async () => {
      answer.resolve(response);
      await answer.promise;
    });
  }

  it("makes one call for two presses before a redraw", async () => {
    const { messenger } = heldAnswers();
    renderInBotChat(mark("no_answer", true));
    const retry = screen.getByRole("button", { name: "Try again" });

    act(() => {
      retry.click();
      retry.click();
    });

    await waitFor(() => {
      expect(buttonsDisabled()).toEqual([true, true]);
    });
    expect(messenger.calls).toHaveLength(1);
  });

  it("holds both buttons after an answer the chat does not show yet, until the post changes", async () => {
    const { messenger, held } = heldAnswers();
    const view = renderInBotChat(mark("no_answer", true));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    await answerWith(held[0], {
      kind: "post",
      post: { ...FAILED, status: "checking", cause: null },
    });
    await waitFor(() => {
      expect(queryClient.isMutating()).toBe(0);
    });
    expect(buttonsDisabled()).toEqual([true, true]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(messenger.calls).toHaveLength(1);

    view.rerender(view.again(mark("not_in_place", true)));
    await waitFor(() => {
      expect(buttonsDisabled()).toEqual([false, false]);
    });
  });

  it.each<{
    readonly after: string;
    readonly response: ChatConnectorPostResponse;
  }>([
    {
      after: "an error answer",
      response: { kind: "error", code: "not-allowed" },
    },
    {
      after: "an answer with the post shown",
      response: { kind: "post", post: FAILED },
    },
  ])("takes a press again after $after", async ({ response }) => {
    const { messenger, held } = heldAnswers();
    renderInBotChat(mark("no_answer", true));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    await answerWith(held[0], response);
    await waitFor(() => {
      expect(buttonsDisabled()).toEqual([false, false]);
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(messenger.calls).toHaveLength(2);
    });
  });

  it("takes a press again after a failed call", async () => {
    const { messenger, held } = heldAnswers();
    renderInBotChat(mark("no_answer", true));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(held).toHaveLength(1);
    });

    await act(async () => {
      held[0].reject(new Error("the computer is gone"));
      await expect(held[0].promise).rejects.toThrow();
    });
    await waitFor(() => {
      expect(buttonsDisabled()).toEqual([false, false]);
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => {
      expect(messenger.calls).toHaveLength(2);
    });
  });

  it.each([
    { button: "Try again", action: "retry" },
    { button: "Dismiss", action: "dismiss" },
  ])(
    "sends $action once and holds both buttons until it answers",
    async ({ button, action }) => {
      let answer: (response: ChatConnectorPostResponse) => void = () =>
        undefined;
      const messenger = computer({
        "chat.connectorPost": () =>
          new Promise<ChatConnectorPostResponse>((resolve) => {
            answer = resolve;
          }),
      });
      takesPresses();
      renderInBotChat(mark("no_answer", true));
      const pressed = screen.getByRole("button", { name: button });
      const held = () =>
        screen
          .getAllByRole("button")
          .map((each) => each.hasAttribute("disabled"));

      fireEvent.click(pressed);
      await waitFor(() => {
        expect(held()).toEqual([true, true]);
      });
      fireEvent.click(pressed);

      expect(messenger.calls.map((call) => call.params)).toEqual([
        {
          epicId: OUTSIDE_EPIC_ID,
          chatId: OUTSIDE_BOT_ID,
          blockId: "block-1",
          action,
        },
      ]);

      await act(() => {
        answer({ kind: "post", post: FAILED });
        return Promise.resolve();
      });
      await waitFor(() => {
        expect(held()).toEqual([false, false]);
      });
    },
  );

  it.each<{
    readonly button: string;
    readonly action: ChatConnectorPostRequest["action"];
    readonly said: string;
  }>([
    {
      button: "Try again",
      action: "retry",
      said: "Couldn’t send it again.",
    },
    { button: "Dismiss", action: "dismiss", said: "Couldn’t dismiss it." },
  ])("says so when the computer refuses $action", async ({ button, said }) => {
    const error = vi.spyOn(toast, "error");
    computer({
      "chat.connectorPost": () => ({ kind: "error", code: "not-allowed" }),
    });
    takesPresses();
    renderInBotChat(mark("no_answer", true));

    fireEvent.click(screen.getByRole("button", { name: button }));

    await waitFor(() => {
      expect(error.mock.calls).toEqual([[said]]);
    });
  });
});
