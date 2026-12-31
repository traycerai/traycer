import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  GetArtifactShareResponse,
  UpdateArtifactShareRequest,
  UpdateArtifactShareResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { ArtifactShareDialog } from "@/components/epic-canvas/artifact-share/artifact-share-dialog";
import {
  addSeededArtifacts,
  addSeededFileOfType,
  openSeededArtifactStore,
  seededFile,
  seededSpec,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { serveArtifactShare, SHARE_METHODS } from "./artifact-share-rig";
import { createArtifactShareServer } from "../test-support/artifact-share-server";

const toasts = vi.hoisted(() => ({
  errors: [] as unknown[],
  errorDescriptions: [] as unknown[],
  successes: [] as unknown[],
}));
vi.mock("sonner", () => ({
  toast: Object.assign(() => "toast", {
    error: (
      message: unknown,
      options: { readonly description: unknown } | undefined,
    ) => {
      toasts.errors.push(message);
      toasts.errorDescriptions.push(options?.description);
      return "toast";
    },
    success: (message: unknown) => {
      toasts.successes.push(message);
      return "toast";
    },
    warning: () => "toast",
    dismiss: () => undefined,
  }),
}));

const EPIC_ID = "epic-share-dialog";
const ARTIFACT_ID = "artifact-1";
const WARNING = /People you share with can see every version/;

/** The request that changes only what `fields` names. */
function change(
  fields: Partial<UpdateArtifactShareRequest>,
): UpdateArtifactShareRequest {
  return {
    epicId: EPIC_ID,
    artifactId: ARTIFACT_ID,
    publicLink: null,
    commentingEnabled: null,
    addInvites: [],
    removeInvites: [],
    ...fields,
  };
}

let handle: OpenedStoreForTest;
const writeText = vi.fn((_value: string) => Promise.resolve());

beforeEach(() => {
  handle = openSeededArtifactStore(EPIC_ID, [], null);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  handle.store.getState().dispose();
  resetNegotiatedManifests();
  Reflect.deleteProperty(navigator, "clipboard");
  writeText.mockClear();
  toasts.errors.length = 0;
  toasts.errorDescriptions.length = 0;
  toasts.successes.length = 0;
});

function openDialog(input: {
  readonly read: () =>
    | GetArtifactShareResponse
    | Promise<GetArtifactShareResponse>;
  readonly update: (
    request: UpdateArtifactShareRequest,
  ) => UpdateArtifactShareResponse | Promise<UpdateArtifactShareResponse>;
}) {
  const host = serveArtifactShare({
    handle,
    methods: SHARE_METHODS,
    ...input,
  });
  const dialog = (open: boolean) => (
    <ArtifactShareDialog
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      title="Launch plan"
      open={open}
      onOpenChange={() => undefined}
      returnFocusTo={null}
    />
  );
  const view = render(dialog(true), { wrapper: host.Wrapper });
  return {
    ...host,
    close: () => view.rerender(dialog(false)),
    reopen: () => view.rerender(dialog(true)),
  };
}

/** The dialog over a server that keeps the sharing, starting from `initial`. */
function openServedDialog(
  initial: Parameters<typeof createArtifactShareServer>[0],
) {
  const server = createArtifactShareServer(initial);
  return {
    server,
    ...openDialog({ read: server.read, update: server.update }),
  };
}

/** A change the host itself answered with `code`. */
function answeredRefusal(
  code: "ARTIFACT_SHARE_INVITE_LIMIT" | "TASK_CHANGED",
): HostRpcError {
  const refusal = new HostRpcError({
    code,
    message: code,
    requestId: "r",
    method: "epic.updateArtifactShare",
    fatalDetails: null,
  });
  markTargetAnswer(refusal);
  return refusal;
}

const publicLink = (): Promise<HTMLElement> =>
  screen.findByRole("switch", { name: "Public link" });
const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole("button", { name });
const absentButton = (name: string): HTMLElement | null =>
  screen.queryByRole("button", { name });
const emailInput = (): HTMLElement =>
  screen.getByRole("textbox", { name: "Email address" });

function queueInvite(email: string): void {
  fireEvent.change(emailInput(), { target: { value: email } });
  fireEvent.click(button("Add"));
}

function listed(name: string): ReadonlyArray<string> {
  return within(screen.getByRole("list", { name }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

async function copiedUrl(name: string): Promise<void> {
  fireEvent.click(button(name));
  await screen.findByRole("button", { name: "Copied" });
}

describe("a personal task's public link", () => {
  it("is switched on by one change, and Copy public link copies the URL the host answered", async () => {
    const host = openServedDialog({});
    const toggle = await publicLink();
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(absentButton("Copy public link")).toBeNull();

    fireEvent.click(toggle);

    await screen.findByRole("button", { name: "Copy public link" });
    expect(host.updates).toEqual([change({ publicLink: "on" })]);
    await copiedUrl("Copy public link");
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/s/1",
    );
  });

  it("is switched off, taking Copy public link and Replace link with it", async () => {
    const host = openServedDialog({ publicUrl: "https://example.com/s/old" });
    const toggle = await publicLink();
    expect(button("Replace link")).toBeTruthy();

    fireEvent.click(toggle);

    await waitFor(() => expect(absentButton("Copy public link")).toBeNull());
    expect(absentButton("Replace link")).toBeNull();
    expect(host.updates).toEqual([change({ publicLink: "off" })]);
  });

  it("is replaced only once confirmed, and Copy public link then copies the new URL", async () => {
    const host = openServedDialog({ publicUrl: "https://example.com/s/old" });
    await publicLink();

    fireEvent.click(button("Replace link"));
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(host.queryClient.isMutating()).toBe(0);
    expect(host.updates).toEqual([]);

    await copiedUrl("Copy public link");
    fireEvent.click(button("Replace link"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    // The new link's button is a fresh one, not the old one's "Copied".
    await screen.findByRole("button", { name: "Copy public link" });
    expect(host.updates).toEqual([change({ publicLink: "rotate" })]);
    await copiedUrl("Copy public link");
    expect(writeText).toHaveBeenLastCalledWith("https://example.com/s/1");
  });

  it("closes Replace confirmation when a refreshed public URL changes", async () => {
    const host = openServedDialog({ publicUrl: "https://example.com/s/old" });
    await publicLink();
    fireEvent.click(button("Replace link"));
    expect(screen.getByTestId("confirm-action")).toBeTruthy();

    host.server.changeElsewhere({ publicLink: "rotate" });
    await host.queryClient.invalidateQueries();

    await waitFor(() =>
      expect(screen.queryByTestId("confirm-action")).toBeNull(),
    );
    expect(host.updates).toEqual([]);
    fireEvent.click(button("Replace link"));
    expect(screen.getByTestId("confirm-action")).toBeTruthy();
  });

  it("has no link switch where the cloud cannot make links, and still invites", async () => {
    const host = openServedDialog({ publicLinkAvailable: false });
    await screen.findByRole("textbox", { name: "Email address" });
    expect(screen.queryByRole("switch", { name: "Public link" })).toBeNull();

    queueInvite("ada@example.com");
    fireEvent.click(button("Invite 1 person"));

    await screen.findByRole("button", { name: "Remove ada@example.com" });
    expect(host.updates).toEqual([change({ addInvites: ["ada@example.com"] })]);
  });
});

const commentsSwitch = (): HTMLElement =>
  screen.getByRole("switch", { name: "Comments" });

describe("what the dialog warns a reader will see", () => {
  const usual = `People you share with can see every version and comment, including text you've removed.`;

  it.each([
    {
      what: "a canvas",
      artifacts: [
        { ...seededSpec(ARTIFACT_ID, 1, null), kind: "canvas" as const },
      ],
      warning: "People you share with can see every page and comment.",
    },
    {
      what: "another kind",
      artifacts: [seededSpec(ARTIFACT_ID, 1, null)],
      warning: usual,
    },
    {
      what: "an artifact the task doesn't list yet",
      artifacts: [seededSpec("another", 1, null)],
      warning: usual,
    },
  ])("fits $what", async ({ artifacts, warning }) => {
    addSeededArtifacts(handle, artifacts);
    openServedDialog({});

    await publicLink();

    expect(screen.getByText(/^People you share with/).textContent).toBe(
      warning,
    );
  });
});

describe("a personal task's Comments switch", () => {
  it("shows the stored setting, and turning it off and on sends only that", async () => {
    addSeededArtifacts(handle, [seededSpec(ARTIFACT_ID, 1, null)]);
    const host = openServedDialog({ commentingEnabled: true });
    await publicLink();
    expect(commentsSwitch().getAttribute("aria-checked")).toBe("true");

    fireEvent.click(commentsSwitch());
    await waitFor(() =>
      expect(commentsSwitch().getAttribute("aria-checked")).toBe("false"),
    );
    await waitFor(() =>
      expect(commentsSwitch()).toHaveProperty("disabled", false),
    );
    fireEvent.click(commentsSwitch());

    await waitFor(() =>
      expect(commentsSwitch().getAttribute("aria-checked")).toBe("true"),
    );
    expect(host.updates).toEqual([
      change({ commentingEnabled: false }),
      change({ commentingEnabled: true }),
    ]);
  });

  it("is locked while the change is pending, and stays off when it fails", async () => {
    addSeededArtifacts(handle, [seededSpec(ARTIFACT_ID, 1, null)]);
    const host = openServedDialog({});
    await publicLink();
    host.server.hold("update");
    host.server.refuseNext("update", {
      kind: "throw",
      error: answeredRefusal("TASK_CHANGED"),
    });

    fireEvent.click(commentsSwitch());

    await screen.findByTestId("artifact-share-comments-pending");
    expect(commentsSwitch()).toHaveProperty("disabled", true);
    act(() => host.server.release("update"));
    await waitFor(() =>
      expect(commentsSwitch()).toHaveProperty("disabled", false),
    );
    expect(commentsSwitch().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByTestId("artifact-share-comments-pending")).toBeNull();
    expect(toasts.errors).toEqual([
      "This task changed. Sharing wasn't updated.",
    ]);
  });

  it.each([
    { name: "report.pdf", offered: true },
    { name: "REPORT.PDF", offered: true },
    { name: "slides.pptx", offered: true },
    { name: "Slides.PPTX", offered: true },
    { name: "figures.xlsx", offered: false },
  ])("is offered for the file $name: $offered", async ({ name, offered }) => {
    addSeededArtifacts(handle, [seededFile(ARTIFACT_ID, name, 1, null)]);
    openServedDialog({});

    await publicLink();

    expect(screen.queryByRole("switch", { name: "Comments" }) !== null).toBe(
      offered,
    );
  });

  it.each([
    {
      what: "a Markdown artifact",
      artifact: seededSpec(ARTIFACT_ID, 1, null),
    },
    {
      what: "a PDF",
      artifact: seededFile(ARTIFACT_ID, "report.pdf", 1, null),
    },
    {
      what: "a page",
      artifact: { ...seededSpec(ARTIFACT_ID, 1, null), kind: "html" as const },
    },
    {
      what: "a canvas",
      artifact: {
        ...seededSpec(ARTIFACT_ID, 1, null),
        kind: "canvas" as const,
      },
    },
  ])("says who a comment on $what reaches", async ({ artifact }) => {
    addSeededArtifacts(handle, [artifact]);
    openServedDialog({});

    await publicLink();

    const describedBy = commentsSwitch().getAttribute("aria-describedby");
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      "Anyone signed in can comment. Your agents see the comments.",
    );
  });

  it("is not offered while the artifact is unknown", async () => {
    openServedDialog({});

    await publicLink();

    expect(screen.queryByRole("switch", { name: "Comments" })).toBeNull();
  });

  it.each([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ])(
    "is not offered for a file known as %s by its media type alone",
    async (mediaType) => {
      addSeededFileOfType(
        handle,
        seededFile(ARTIFACT_ID, "upload.bin", 1, null),
        mediaType,
      );
      openServedDialog({});

      await publicLink();

      expect(screen.queryByRole("switch", { name: "Comments" })).toBeNull();
    },
  );
});

describe("invitations by email", () => {
  it("sends the queued addresses in one change, empties the queue and lists them", async () => {
    const host = openServedDialog({});
    await publicLink();

    queueInvite("ada@example.com");
    queueInvite("grace@example.com");
    fireEvent.click(button("Invite 2 people"));

    await waitFor(() =>
      expect(
        screen.queryByRole("list", { name: "Pending invites" }),
      ).toBeNull(),
    );
    expect(listed("Invited people")).toEqual([
      "ada@example.com",
      "grace@example.com",
    ]);
    expect(host.updates).toEqual([
      change({ addInvites: ["ada@example.com", "grace@example.com"] }),
    ]);
    expect(toasts.successes).toEqual(["Invited 2 people"]);
  });

  it("takes neither a handle nor an address already invited", async () => {
    openServedDialog({
      invites: [{ email: "ada@example.com", invitedAt: 1 }],
    });
    await publicLink();

    fireEvent.change(emailInput(), { target: { value: "@octocat" } });
    expect(button("Add")).toHaveProperty("disabled", true);
    fireEvent.keyDown(emailInput(), { key: "Enter" });

    fireEvent.change(emailInput(), { target: { value: "ADA@example.com" } });
    expect(screen.getByText("Already invited.")).toBeTruthy();
    expect(button("Add")).toHaveProperty("disabled", true);
    fireEvent.keyDown(emailInput(), { key: "Enter" });

    expect(screen.queryByRole("list", { name: "Pending invites" })).toBeNull();
  });

  it("keeps the queue and says why when the host refuses the send", async () => {
    const host = openServedDialog({});
    host.server.refuseNext("update", {
      kind: "throw",
      error: answeredRefusal("ARTIFACT_SHARE_INVITE_LIMIT"),
    });
    await publicLink();

    queueInvite("ada@example.com");
    fireEvent.click(button("Invite 1 person"));

    await waitFor(() =>
      expect(toasts.errors).toEqual([
        "The limit is 50 invitations. Nobody was invited.",
      ]),
    );
    // The sharing is read again after a refusal.
    await waitFor(() => expect(host.reads).toHaveLength(2));
    await waitFor(() =>
      expect(button("Invite 1 person")).toHaveProperty("disabled", false),
    );
    expect(listed("Pending invites")).toEqual(["ada@example.com"]);
    expect(toasts.successes).toEqual([]);
  });

  it("removes an invitation by one change, and its row goes", async () => {
    const host = openServedDialog({
      invites: [
        { email: "ada@example.com", invitedAt: 1 },
        { email: "grace@example.com", invitedAt: 2 },
      ],
    });
    await publicLink();

    fireEvent.click(button("Remove ada@example.com"));

    await waitFor(() =>
      expect(listed("Invited people")).toEqual(["grace@example.com"]),
    );
    expect(host.updates).toEqual([
      change({ removeInvites: ["ada@example.com"] }),
    ]);
  });
});

describe("the link for invited people", () => {
  const NAME = "Copy invite link";
  const NOTE = "Only invited people can open this link.";

  it.each([null, "https://example.com/s/old"])(
    "appears once somebody is invited and copies the viewer address, the public URL being %s",
    async (publicUrl) => {
      openServedDialog({ publicUrl });
      await publicLink();
      expect(absentButton(NAME)).toBeNull();
      expect(screen.queryByText(NOTE)).toBeNull();

      queueInvite("ada@example.com");
      fireEvent.click(button("Invite 1 person"));
      await screen.findByRole("button", { name: NAME });
      expect(screen.getByText(NOTE)).toBeTruthy();
      await waitFor(() =>
        expect(button(NAME)).toHaveProperty("disabled", false),
      );
      await copiedUrl(NAME);

      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        "https://example.com/shared/task/artifact",
      );
    },
  );

  it("is not offered when the answer has no viewer address", async () => {
    openServedDialog({
      url: undefined,
      invites: [{ email: "ada@example.com", invitedAt: 1 }],
    });
    await publicLink();

    expect(listed("Invited people")).toEqual(["ada@example.com"]);
    expect(absentButton(NAME)).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe("a team task", () => {
  it("offers only a link for the team to copy", async () => {
    openDialog({
      read: () => ({ audience: "team", url: "https://example.com/team/1" }),
      update: () => ({ audience: "none", reason: "team-task" }),
    });

    await screen.findByText("Only this team can open it.");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
    await copiedUrl("Copy link");
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/team/1",
    );
  });
});

describe("an invitation that is not plainly confirmed", () => {
  it("is not counted as sent when the task can no longer invite, and says why", async () => {
    const host = openServedDialog({});
    await publicLink();
    host.server.refuseNext("update", { kind: "none", reason: "team-task" });

    queueInvite("ada@example.com");
    fireEvent.click(button("Invite 1 person"));

    await waitFor(() =>
      expect(toasts.errors).toEqual(["Sharing wasn't changed."]),
    );
    expect(toasts.errorDescriptions).toEqual([
      "Only this task's team can open it.",
    ]);
    await waitFor(() =>
      expect(button("Invite 1 person")).toHaveProperty("disabled", false),
    );
    expect(listed("Pending invites")).toEqual(["ada@example.com"]);
    expect(toasts.successes).toEqual([]);
  });

  it("leaves the queue once the sharing lists it, though no reply said it was stored", async () => {
    const host = openServedDialog({});
    await publicLink();
    queueInvite("ada@example.com");
    queueInvite("grace@example.com");
    // Only the first address was stored before the reply was lost.
    host.server.changeElsewhere({ addInvites: ["ada@example.com"] });
    host.server.refuseNext("update", {
      kind: "throw",
      error: new HostRpcError({
        code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN",
        message: "unknown",
        requestId: "r",
        method: "epic.updateArtifactShare",
        fatalDetails: null,
      }),
    });

    fireEvent.click(button("Invite 2 people"));

    await screen.findByRole("list", { name: "Invited people" });
    expect(listed("Invited people")).toEqual(["ada@example.com"]);
    expect(listed("Pending invites")).toEqual(["grace@example.com"]);
    expect(button("Invite 1 person")).toBeTruthy();
    expect(toasts.successes).toEqual([]);
  });
});

describe("invitations the daily email limit leaves unsent", () => {
  it.each([
    { invited: 3, notEmailed: null, said: "Invited 3 people" },
    { invited: 3, notEmailed: 0, said: "Invited 3 people" },
    {
      invited: 3,
      notEmailed: 2,
      said: "Invited 3 people. 2 weren't emailed: daily limit reached.",
    },
    {
      invited: 3,
      notEmailed: 1,
      said: "Invited 3 people. 1 wasn't emailed: daily limit reached.",
    },
    {
      invited: 1,
      notEmailed: 1,
      said: "Invited 1 person. They weren't emailed: daily limit reached.",
    },
  ])(
    "says $said for $invited invited, $notEmailed not emailed",
    async ({ invited, notEmailed, said }) => {
      const host = openServedDialog({});
      await publicLink();
      if (notEmailed !== null) host.server.leaveUnemailed(notEmailed);
      for (let index = 0; index < invited; index += 1) {
        queueInvite(`person-${String(index)}@example.com`);
      }

      fireEvent.click(button(/^Invite \d/));

      await waitFor(() => expect(toasts.successes).toEqual([said]));
    },
  );
});

describe("a change a computer that never reached the cloud refuses", () => {
  it("says it failed, keeps the queue, and keeps it through a failed read", async () => {
    const host = openServedDialog({});
    await publicLink();
    queueInvite("ada@example.com");
    const refusal = new HostRpcError({
      code: "RPC_ERROR",
      message: "offline",
      requestId: "r",
      method: "epic.updateArtifactShare",
      fatalDetails: null,
    });
    markTargetAnswer(refusal);
    host.server.refuseNext("update", { kind: "throw", error: refusal });
    host.server.refuseNext("read", {
      kind: "throw",
      error: new Error("offline"),
    });

    fireEvent.click(button("Invite 1 person"));

    await screen.findByRole("button", { name: "Try again" });
    expect(toasts.errors).toEqual(["Couldn't update sharing."]);
    fireEvent.click(button("Try again"));
    await publicLink();
    expect(listed("Pending invites")).toEqual(["ada@example.com"]);
    expect(toasts.successes).toEqual([]);
  });
});

describe("a reply that arrives late", () => {
  it("leaves the reopened dialog waiting, and cannot undo what is done after it", async () => {
    const host = openServedDialog({});
    await publicLink();
    host.server.hold("update");
    queueInvite("ada@example.com");
    fireEvent.click(button("Invite 1 person"));
    await waitFor(() => expect(host.updates).toHaveLength(1));

    host.close();
    host.reopen();
    await waitFor(() => expect(host.queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId("artifact-share-loading")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();

    host.server.release("update");
    fireEvent.click(await publicLink());

    await screen.findByRole("button", { name: "Copy public link" });
    await waitFor(() =>
      expect(button("Copy public link")).toHaveProperty("disabled", false),
    );
    expect(await publicLink()).toHaveProperty("ariaChecked", "true");
    await copiedUrl("Copy public link");
    expect(writeText).toHaveBeenLastCalledWith(host.server.current().publicUrl);
  });

  it("is never shown: the sharing is what the server holds once it arrives", async () => {
    const host = openServedDialog({});
    const toggle = await publicLink();
    host.server.hold("update");
    fireEvent.click(toggle);
    await waitFor(() => expect(host.updates).toHaveLength(1));
    host.server.changeElsewhere({ publicLink: "rotate" });

    host.server.release("update");

    await screen.findByRole("button", { name: "Copy public link" });
    await waitFor(() =>
      expect(button("Copy public link")).toHaveProperty("disabled", false),
    );
    await copiedUrl("Copy public link");
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/s/2",
    );
  });
});

describe("a dialog opened on sharing already read", () => {
  async function openedOnce() {
    const host = openServedDialog({ publicUrl: "https://example.com/s/old" });
    await publicLink();
    host.close();
    return host;
  }

  it("shows none of it until it has been read again", async () => {
    const host = await openedOnce();
    host.server.changeElsewhere({ publicLink: "off" });
    host.server.hold("read");

    host.reopen();

    expect(screen.getByTestId("artifact-share-loading")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(absentButton("Copy public link")).toBeNull();
    host.server.release("read");
    expect(await publicLink()).toHaveProperty("ariaChecked", "false");
    expect(absentButton("Copy public link")).toBeNull();
  });

  it("offers only Try again when reading it again fails", async () => {
    const host = await openedOnce();
    host.server.refuseNext("read", {
      kind: "throw",
      error: new Error("boom"),
    });

    host.reopen();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load sharing.",
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(absentButton("Copy public link")).toBeNull();
    fireEvent.click(button("Try again"));
    expect(await publicLink()).toBeTruthy();
  });
});

describe("while the sharing is being read or changed", () => {
  it("says a failed read failed, and Try again recovers", async () => {
    const server = createArtifactShareServer({});
    server.refuseNext("read", { kind: "throw", error: new Error("boom") });
    openDialog({ read: server.read, update: server.update });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load sharing.",
    );

    fireEvent.click(button("Try again"));

    expect(await publicLink()).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["off", "rotate"] as const)(
    "disables every control, Copy with them, until %s is answered",
    async (changeSent) => {
      const host = openServedDialog({
        publicUrl: "https://example.com/s/old",
        invites: [{ email: "ada@example.com", invitedAt: 1 }],
      });
      const toggle = await publicLink();
      fireEvent.change(emailInput(), {
        target: { value: "grace@example.com" },
      });
      await copiedUrl("Copy public link");
      // The change can end with no link, and with it no Copy or Replace.
      const disabled = (): ReadonlyArray<boolean> =>
        [
          screen.getByRole("switch", { name: "Public link" }),
          screen.queryByRole("button", { name: "Copy public link" }),
          screen.queryByRole("button", { name: "Replace link" }),
          button("Copy invite link"),
          button("Remove ada@example.com"),
          button("Add"),
        ].flatMap((control) =>
          control === null ? [] : [control.hasAttribute("disabled")],
        );
      host.server.hold("update");

      if (changeSent === "off") fireEvent.click(toggle);
      else {
        fireEvent.click(button("Replace link"));
        fireEvent.click(screen.getByTestId("confirm-action"));
      }

      await waitFor(() =>
        expect(disabled()).toEqual([true, true, true, true, true, true]),
      );
      expect(absentButton("Copied")).toBeNull();
      host.server.release("update");
      await waitFor(() => expect(disabled()).not.toContain(true));
      expect(host.updates).toEqual([change({ publicLink: changeSent })]);
    },
  );

  it("keeps what was typed while the host cannot share, and reads again once it can", async () => {
    const host = openServedDialog({});
    await publicLink();
    queueInvite("ada@example.com");
    fireEvent.change(emailInput(), { target: { value: "grace@exam" } });

    act(() => {
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
        "epic.getArtifactShare",
      ]);
    });
    expect(screen.getByText("Sharing isn't available right now.")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();

    host.server.hold("read");
    act(() => {
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, SHARE_METHODS);
    });
    await waitFor(() => expect(host.reads).toHaveLength(2));
    expect(screen.queryByRole("switch")).toBeNull();
    host.server.release("read");

    await publicLink();
    expect(emailInput()).toHaveProperty("value", "grace@exam");
    expect(listed("Pending invites")).toEqual(["ada@example.com"]);
  });

  it("says why when sharing ends with the dialog open", async () => {
    const host = openServedDialog({});
    const toggle = await publicLink();
    host.server.refuseNext("update", {
      kind: "none",
      reason: "artifact-missing",
    });
    host.server.refuseNext("read", {
      kind: "none",
      reason: "artifact-missing",
    });

    fireEvent.click(toggle);

    await screen.findByText("This artifact was deleted.");
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
