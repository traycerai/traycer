import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { InviteDialog } from "@/components/settings/members/invite-dialog";
import type { MembersInviteOutcome } from "@/components/settings/members/types";

afterEach(cleanup);

async function sendInvite(outcome: MembersInviteOutcome): Promise<void> {
  const user = userEvent.setup();
  const onInvite = vi.fn(() => Promise.resolve(outcome));
  render(
    <InviteDialog
      open
      teamName="Acme"
      busy={false}
      seatLine={null}
      onOpenChange={() => undefined}
      onInvite={onInvite}
    />,
  );
  await user.type(screen.getByLabelText("Email"), "new@acme.test");
  await user.click(screen.getByTestId("members-invite-submit"));
}

const QUESTION = "Invite new@acme.test to Acme as an admin?";

async function askAdminInvite(
  onInvite: () => Promise<MembersInviteOutcome>,
): Promise<UserEvent> {
  const user = userEvent.setup();
  render(
    <InviteDialog
      open
      teamName="Acme"
      busy={false}
      seatLine={null}
      onOpenChange={() => undefined}
      onInvite={onInvite}
    />,
  );
  await user.type(screen.getByLabelText("Email"), "new@acme.test");
  await user.click(screen.getByRole("combobox", { name: "Settings role" }));
  await user.click(await screen.findByRole("option", { name: "Admin" }));
  await user.click(screen.getByTestId("members-invite-submit"));
  return user;
}

describe("InviteDialog", () => {
  it("names the remedy when no seats remain", async () => {
    await sendInvite({ outcome: "seat_limit" });
    expect(
      screen.getByRole("heading", { name: "Invite to Acme" }),
    ).toBeTruthy();
    const refusal = await screen.findByTestId("members-invite-refusal");
    expect(refusal.textContent).toBe(
      "The team has no remaining seats. Manage seats and allowances on the dashboard.",
    );
  });

  it("says what happens next once sent: the email and the role they join as", async () => {
    await sendInvite({ outcome: "sent", seatDelta: null });
    const body = await screen.findByTestId("members-invite-description");
    expect(body.textContent).toBe(
      "We emailed new@acme.test. They join Acme as an editor when they accept.",
    );
    expect(
      screen.getByRole("heading", { name: "Invitation sent" }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("members-invite-dialog").textContent.match(/Acme/g),
    ).toHaveLength(1);
  });

  it("does not call a refused invitation sent", async () => {
    await sendInvite({ outcome: "seat_limit" });
    await screen.findByTestId("members-invite-refusal");
    expect(screen.queryByText("Invitation sent")).toBeNull();
    expect(screen.getByTestId("members-invite-description").textContent).toBe(
      "",
    );
  });

  it("describes the picked role under the picker, which the picker names as its description", async () => {
    const user = userEvent.setup();
    render(
      <InviteDialog
        open
        teamName="Acme"
        busy={false}
        seatLine={null}
        onOpenChange={() => undefined}
        onInvite={() => Promise.resolve({ outcome: "sent", seatDelta: null })}
      />,
    );
    const line = screen.getByTestId("members-invite-role-line");
    const picker = screen.getByRole("combobox", { name: "Settings role" });
    expect(picker.getAttribute("aria-describedby")?.split(" ")).toContain(
      line.id,
    );
    expect(line.textContent).toBe(
      "Can change the team's settings; every change reaches every team sandbox.",
    );

    await user.click(screen.getByRole("combobox", { name: "Settings role" }));
    await user.click(await screen.findByRole("option", { name: "Viewer" }));
    expect(line.textContent).toBe(
      "Can see the team's settings but not change them.",
    );
    const description = picker
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(description).toContain(
      "All members can use team credits and connected services",
    );
    expect(description).toContain("permanently delete team sandboxes");

    await user.click(screen.getByRole("combobox", { name: "Settings role" }));
    await user.click(await screen.findByRole("option", { name: "Admin" }));
    expect(line.textContent).toBe(
      "Can change the team's settings, invite and remove people, and change roles.",
    );
  });

  it("keeps the address and role after a failed send and retries them", async () => {
    const user = userEvent.setup();
    const onInvite = vi
      .fn()
      .mockResolvedValueOnce({ outcome: "failed" })
      .mockResolvedValueOnce({ outcome: "sent", seatDelta: null });
    render(
      <InviteDialog
        open
        teamName="Acme"
        busy={false}
        seatLine={null}
        onOpenChange={() => undefined}
        onInvite={onInvite}
      />,
    );
    await user.type(screen.getByLabelText("Email"), "new@acme.test");
    await user.click(screen.getByRole("combobox", { name: "Settings role" }));
    await user.click(await screen.findByRole("option", { name: "Viewer" }));
    await user.click(screen.getByTestId("members-invite-submit"));
    expect(await screen.findByTestId("members-invite-refusal")).toBeTruthy();
    const email = screen.getByLabelText("Email");
    if (!(email instanceof HTMLInputElement))
      throw new Error("Email must be an input");
    expect(email.value).toBe("new@acme.test");
    expect(
      screen.getByRole("combobox", { name: "Settings role" }).textContent,
    ).toContain("Viewer");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("heading", { name: "Invitation sent" }),
    ).toBeTruthy();
    expect(onInvite.mock.calls).toEqual([
      [{ email: "new@acme.test", role: "viewer" }],
      [{ email: "new@acme.test", role: "viewer" }],
    ]);
  });

  it("keeps Invite disabled until the address looks valid", async () => {
    const user = userEvent.setup();
    render(
      <InviteDialog
        open
        teamName="Acme"
        busy={false}
        seatLine={null}
        onOpenChange={() => undefined}
        onInvite={() => Promise.resolve({ outcome: "sent", seatDelta: null })}
      />,
    );
    const submit = screen.getByTestId("members-invite-submit");
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Email"), "not-an-address");
    expect((submit as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks before inviting an admin, with Cancel focused, and sends only on the confirm", async () => {
    const onInvite = vi.fn(() =>
      Promise.resolve<MembersInviteOutcome>({
        outcome: "sent",
        seatDelta: null,
      }),
    );
    const user = await askAdminInvite(onInvite);

    expect(screen.getByRole("heading", { name: QUESTION })).toBeTruthy();
    expect(screen.getByTestId("members-role-change-effect").textContent).toBe(
      "When they accept, they will be able to invite and remove people and change everyone's role, including yours. They will also be able to change Acme's settings.",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" }),
    );
    await user.keyboard("{Enter}");

    expect(screen.queryByTestId("members-role-change")).toBeNull();
    expect(onInvite).not.toHaveBeenCalled();
    const email = screen.getByLabelText("Email");
    if (!(email instanceof HTMLInputElement))
      throw new Error("Email must be an input");
    expect(email.value).toBe("new@acme.test");
    expect(
      screen.getByRole("combobox", { name: "Settings role" }).textContent,
    ).toContain("Admin");

    await user.click(screen.getByTestId("members-invite-submit"));
    await user.click(screen.getByRole("button", { name: "Invite as admin" }));

    expect(
      await screen.findByRole("heading", { name: "Invitation sent" }),
    ).toBeTruthy();
    expect(onInvite.mock.calls).toEqual([
      [{ email: "new@acme.test", role: "admin" }],
    ]);
  });

  it("holds the question while the admin invite is sent, and asks again on Retry after a failure", async () => {
    let answer: (outcome: MembersInviteOutcome) => void = () => undefined;
    const pending = new Promise<MembersInviteOutcome>((resolve) => {
      answer = resolve;
    });
    const onInvite = vi.fn(() => pending);
    const user = await askAdminInvite(onInvite);
    const confirm = screen.getByTestId("members-role-change-confirm");

    await user.click(confirm);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" })
        .disabled,
    ).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("heading", { name: QUESTION })).toBeTruthy();
    await user.click(confirm);
    expect(onInvite).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer({ outcome: "failed" });
      await pending;
    });
    expect(screen.queryByTestId("members-role-change")).toBeNull();
    expect(screen.getByTestId("members-invite-refusal")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("heading", { name: QUESTION })).toBeTruthy();
    expect(onInvite).toHaveBeenCalledTimes(1);
  });

  it("sends nothing on a late press once the question was cancelled", async () => {
    const computed = window.getComputedStyle.bind(window);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    // Gives the question an exit animation, so it stays drawn once closed.
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const real = computed(element, pseudo);
        if (element.getAttribute("data-testid") !== "members-role-change")
          return real;
        return new Proxy(real, {
          get: (target, property) => {
            if (property === "animationName")
              return element.getAttribute("data-state") === "closed"
                ? "exit"
                : "enter";
            const value: unknown = Reflect.get(target, property);
            if (typeof value !== "function") return value;
            return (...args: ReadonlyArray<unknown>): unknown =>
              Reflect.apply(value, target, args);
          },
        });
      },
    );
    const onInvite = vi.fn(() =>
      Promise.resolve<MembersInviteOutcome>({
        outcome: "sent",
        seatDelta: null,
      }),
    );
    await askAdminInvite(onInvite);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByTestId("members-role-change-confirm"));

    expect(onInvite).not.toHaveBeenCalled();
  });
});
