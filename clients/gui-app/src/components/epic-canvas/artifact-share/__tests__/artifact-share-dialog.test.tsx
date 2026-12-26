import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  GetArtifactShareResponse,
  UpdateArtifactShareRequest,
  UpdateArtifactShareResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { ArtifactShareDialog } from "@/components/epic-canvas/artifact-share/artifact-share-dialog";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  personalShare,
  serveArtifactShare,
  SHARE_METHODS,
  type ShareHost,
} from "./artifact-share-rig";

const toasts = vi.hoisted(() => ({
  errors: [] as unknown[],
  successes: [] as unknown[],
}));
vi.mock("sonner", () => ({
  toast: Object.assign(() => "toast", {
    error: (message: unknown) => {
      toasts.errors.push(message);
      return "toast";
    },
    success: (message: unknown) => {
      toasts.successes.push(message);
      return "toast";
    },
    dismiss: () => undefined,
  }),
}));

const EPIC_ID = "epic-share-dialog";
const ARTIFACT_ID = "artifact-1";
const WARNING = /Anyone you share with can read all available versions/;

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
  toasts.successes.length = 0;
});

function openDialog(input: {
  readonly read: () => GetArtifactShareResponse;
  readonly update: (
    request: UpdateArtifactShareRequest,
  ) => UpdateArtifactShareResponse | Promise<UpdateArtifactShareResponse>;
}): ShareHost {
  const host = serveArtifactShare({
    handle,
    methods: SHARE_METHODS,
    ...input,
  });
  render(
    <ArtifactShareDialog
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      title="Launch plan"
      open
      onOpenChange={() => undefined}
      returnFocusTo={null}
    />,
    { wrapper: host.Wrapper },
  );
  return host;
}

/** A host that keeps the sharing, starting from `initial`. */
function openKeptDialog(
  initial: Parameters<typeof personalShare>[0],
): ShareHost {
  let share = personalShare(initial);
  let minted = 0;
  return openDialog({
    read: () => share,
    update: (request) => {
      let publicUrl = share.publicUrl;
      if (request.publicLink === "off") publicUrl = null;
      else if (request.publicLink !== null) {
        publicUrl = `https://example.com/s/${String(++minted)}`;
      }
      share = {
        ...share,
        publicUrl,
        invites: [
          ...share.invites.filter(
            (invite) => !request.removeInvites.includes(invite.email),
          ),
          ...request.addInvites.map((email) => ({ email, invitedAt: 1 })),
        ],
      };
      return share;
    },
  });
}

const publicLink = (): Promise<HTMLElement> =>
  screen.findByRole("switch", { name: "Public link" });
const button = (name: string): HTMLElement =>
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

async function copiedUrl(): Promise<void> {
  fireEvent.click(button("Copy link"));
  await screen.findByRole("button", { name: "Copied" });
}

describe("a personal task's public link", () => {
  it("is switched on by one change, and Copy link copies the URL the host answered", async () => {
    const host = openKeptDialog({});
    const toggle = await publicLink();
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(absentButton("Copy link")).toBeNull();

    fireEvent.click(toggle);

    await screen.findByRole("button", { name: "Copy link" });
    expect(host.updates).toEqual([change({ publicLink: "on" })]);
    await copiedUrl();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/s/1",
    );
  });

  it("is switched off, taking Copy link and Replace link with it", async () => {
    const host = openKeptDialog({ publicUrl: "https://example.com/s/old" });
    const toggle = await publicLink();
    expect(button("Replace link")).toBeTruthy();

    fireEvent.click(toggle);

    await waitFor(() => expect(absentButton("Copy link")).toBeNull());
    expect(absentButton("Replace link")).toBeNull();
    expect(host.updates).toEqual([change({ publicLink: "off" })]);
  });

  it("is replaced only once confirmed, and Copy link then copies the new URL", async () => {
    const host = openKeptDialog({ publicUrl: "https://example.com/s/old" });
    await publicLink();

    fireEvent.click(button("Replace link"));
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    expect(host.queryClient.isMutating()).toBe(0);
    expect(host.updates).toEqual([]);

    await copiedUrl();
    fireEvent.click(button("Replace link"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    // The new link's button is a fresh one, not the old one's "Copied".
    await screen.findByRole("button", { name: "Copy link" });
    expect(host.updates).toEqual([change({ publicLink: "rotate" })]);
    await copiedUrl();
    expect(writeText).toHaveBeenLastCalledWith("https://example.com/s/1");
  });

  it("has no switch where the cloud cannot make links, and still invites", async () => {
    const host = openKeptDialog({ publicLinkAvailable: false });
    await screen.findByRole("textbox", { name: "Email address" });
    expect(screen.queryByRole("switch")).toBeNull();

    queueInvite("ada@example.com");
    fireEvent.click(button("Invite 1 person"));

    await screen.findByRole("button", { name: "Remove ada@example.com" });
    expect(host.updates).toEqual([change({ addInvites: ["ada@example.com"] })]);
  });
});

describe("invitations by email", () => {
  it("sends the queued addresses in one change, empties the queue and lists them", async () => {
    const host = openKeptDialog({});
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
    openKeptDialog({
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
    const host = openDialog({
      read: () => personalShare({}),
      update: () => {
        const refusal = new HostRpcError({
          code: "ARTIFACT_SHARE_INVITE_LIMIT",
          message: "limit",
          requestId: "r",
          method: "epic.updateArtifactShare",
          fatalDetails: null,
        });
        markTargetAnswer(refusal);
        throw refusal;
      },
    });
    await publicLink();

    queueInvite("ada@example.com");
    fireEvent.click(button("Invite 1 person"));

    await waitFor(() =>
      expect(toasts.errors).toEqual([
        "An artifact can have up to 50 invitations. Nobody was invited.",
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
    const host = openKeptDialog({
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

describe("a team task", () => {
  it("offers only a link for the team to copy", async () => {
    openDialog({
      read: () => ({ audience: "team", url: "https://example.com/team/1" }),
      update: () => ({ audience: "none", reason: "team-task" }),
    });

    await screen.findByText("Only members of this team can open it.");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
    await copiedUrl();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/team/1",
    );
  });
});

describe("while the sharing is being read or changed", () => {
  it("says a failed read failed, and Try again recovers", async () => {
    let failing = true;
    openDialog({
      read: () => {
        if (failing) throw new Error("boom");
        return personalShare({});
      },
      update: () => personalShare({}),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load how this artifact is shared.",
    );

    failing = false;
    fireEvent.click(button("Try again"));

    expect(await publicLink()).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("disables the controls until the change is answered", async () => {
    const share = personalShare({
      publicUrl: "https://example.com/s/old",
      invites: [{ email: "ada@example.com", invitedAt: 1 }],
    });
    let answer: () => void = () => undefined;
    openDialog({
      read: () => share,
      update: () =>
        new Promise((resolve) => {
          answer = () => resolve(share);
        }),
    });
    const toggle = await publicLink();
    fireEvent.change(emailInput(), { target: { value: "grace@example.com" } });
    const controls = (): ReadonlyArray<HTMLElement> => [
      toggle,
      button("Replace link"),
      button("Remove ada@example.com"),
      button("Add"),
    ];
    const disabled = (): ReadonlyArray<boolean> =>
      controls().map((control) => control.hasAttribute("disabled"));

    fireEvent.click(toggle);

    await waitFor(() => expect(disabled()).toEqual([true, true, true, true]));
    answer();
    await waitFor(() =>
      expect(disabled()).toEqual([false, false, false, false]),
    );
  });

  it("says why when sharing ends with the dialog open", async () => {
    let gone = false;
    openDialog({
      read: () =>
        gone
          ? { audience: "none", reason: "artifact-missing" }
          : personalShare({}),
      update: () => {
        gone = true;
        return { audience: "none", reason: "artifact-missing" };
      },
    });

    fireEvent.click(await publicLink());

    await screen.findByText("This artifact was deleted.");
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
