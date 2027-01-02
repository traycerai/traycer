import {
  isOn,
  isHeld,
  shown,
  settle,
  press,
  signInSecondAccount,
  item,
  savedAt,
  openSavedProfiles,
} from "./environment-account-switch-saves-support";
import { viewerFollowsSignIn } from "./team-provider-profiles-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  openProfileEditor,
  openProfileMenu,
  profileTriggerName,
} from "./team-providers-test-support";

describe("a saved profile list's switches", () => {
  it("keeps a saved row until a list read begun after the answer arrives", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });

    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    expect(isOn(toggle())).toBe(false);

    page.list.items = [item("claude:work", "Work", 5, false)];
    await settle(() => read.resolve());
    expect(isOn(toggle())).toBe(false);
  });

  it("holds the editor's Save while the row saves and until the list is read again", async () => {
    const page = await openSavedProfiles();
    const editor = await openProfileEditor();
    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    const save = () =>
      within(editor).getByRole("button", { name: "Save changes" });
    const held = () => isHeld(save());
    expect(held()).toBe(false);

    fireEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => expect(page.writes).toHaveLength(1));
    expect(held()).toBe(true);

    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    expect(held()).toBe(true);

    await settle(() => read.resolve());
    await waitFor(() => expect(held()).toBe(false));
  });

  it("shows another account the list's value and saves its own press, while the first one's save is out", async () => {
    viewerFollowsSignIn();
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));

    await signInSecondAccount(page.harness);

    await waitFor(() => expect(isOn(toggle())).toBe(true));
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(false);
    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.sent()[1]).toEqual({
      key: "claude:work",
      enabled: false,
      revision: 4,
    });
    page.list.items = [item("claude:work", "Work", 5, false)];
    await page.answer(1, savedAt(5));
    await page.answer(0, savedAt(5));
    expect(isOn(toggle())).toBe(false);
    expect(page.writes).toHaveLength(2);
  });

  it("sends a press made during the re-read at the revision that read showed, after a lost answer", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));

    // The write landed, and only its answer was lost.
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await settle(() =>
      page.writes[0].answer.reject(new Error("The service did not answer.")),
    );
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    await waitFor(() => expect(isOn(toggle())).toBe(true));
    fireEvent.click(toggle());
    await settle(() => read.resolve());

    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.sent()[1]).toEqual({
      key: "claude:work",
      enabled: false,
      revision: 5,
    });
  });

  it("shows the accepted value when a press made during a failing re-read is refused", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(true);
    await settle(() => read.reject(new Error("The list did not answer.")));
    await waitFor(() => expect(page.writes).toHaveLength(2));
    await page.answer(1, {
      outcome: "conflict",
      current: { revision: 5, changedBy: "Grace", changedAt: 2 },
    });

    await waitFor(() => expect(isOn(toggle())).toBe(false));
  });

  it("saves the editor's new name over what the switch saved, when the re-read failed", async () => {
    const page = await openSavedProfiles();
    const editor = await openProfileEditor();
    const read = Promise.withResolvers<void>();
    page.list.held = read.promise;

    fireEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));
    await settle(() => read.reject(new Error("The list did not answer.")));

    fireEvent.change(within(editor).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    const save = () =>
      within(editor).getByRole("button", { name: "Save changes" });
    await waitFor(() => expect(isHeld(save())).toBe(false));
    fireEvent.click(save());

    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.writes[1].request).toMatchObject({
      key: "claude:work",
      revision: 5,
      value: { name: "Renamed", enabled: false },
    });
  });

  it("starts over at the list's revision once the list has taken over", async () => {
    const page = await openSavedProfiles();
    openProfileMenu(profileTriggerName("Work", false));
    const reread = () =>
      act(async () => {
        await page.harness.queryClient.refetchQueries({ type: "active" });
      });
    press("Home");
    await waitFor(() => expect(page.writes).toHaveLength(1));
    const work = item("claude:work", "Work", 4, true);
    page.list.items = [work, item("claude:home", "Home", 10, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(10));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    // Removed, and added again under the same key.
    page.list.items = [work];
    await reread();
    page.list.items = [work, item("claude:home", "Home", 1, true)];
    await reread();
    await waitFor(() => expect(shown("Home")).toBe(true));
    press("Home");

    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.sent()[1]).toEqual({
      key: "claude:home",
      enabled: false,
      revision: 1,
    });
  });
});
