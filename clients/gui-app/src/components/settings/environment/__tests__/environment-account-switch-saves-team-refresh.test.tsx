import {
  isHeld,
  shown,
  settle,
  press,
  recordList,
  recordWrites,
  WORK_OFF,
  holdNextRecordWrite,
  openTeamAccounts,
  signInSecondAccount,
  nextListRead,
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
  deferTeamProfileRecordAnswer,
  teamProfileRecordHttpBoundary,
} from "./team-configuration-test-support";
import {
  openProfileEditor,
  openProfileMenu,
  profileTriggerName,
} from "./team-providers-test-support";

describe("a team's account switches", () => {
  it("does not send a waiting press once its sign-in has ended", async () => {
    const { signIn } = await openTeamAccounts();
    const write = holdNextRecordWrite();

    press("Work");
    expect(shown("Work")).toBe(false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    expect(shown("Work")).toBe(true);
    signIn.reenter();
    teamProfileRecordHttpBoundary.list = recordList(false, true);
    const reread = nextListRead();
    await settle(() => write.resolve(204));
    await reread();

    await waitFor(() => expect(shown("Work")).toBe(false));
    expect(recordWrites()).toEqual([WORK_OFF]);
  });

  it("shows another account the list's value and saves its own press, while the first one's save is out", async () => {
    viewerFollowsSignIn();
    const { harness } = await openTeamAccounts();
    const first = holdNextRecordWrite();
    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await signInSecondAccount(harness);

    await screen.findByRole("button", {
      name: profileTriggerName("Work", false),
    });
    openProfileMenu(profileTriggerName("Work", false));
    await waitFor(() => expect(shown("Work")).toBe(true));
    // The list the service answers once it has this person's write.
    teamProfileRecordHttpBoundary.list = recordList(false, true);
    const reread = nextListRead();
    press("Work");
    expect(shown("Work")).toBe(false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, WORK_OFF]));
    await reread();
    await settle(() => first.resolve(204));
    expect(shown("Work")).toBe(false);
    expect(recordWrites()).toEqual([WORK_OFF, WORK_OFF]);
  });

  it("holds the editor's color save while this account's switch is being saved", async () => {
    await openTeamAccounts();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const editor = await openProfileEditor();
    fireEvent.click(
      within(editor).getByRole("button", { name: "Use color #3b82f6" }),
    );
    const save = () =>
      within(editor).getByRole("button", { name: "Save changes" });
    expect(isHeld(save())).toBe(false);
    const write = holdNextRecordWrite();

    fireEvent.click(
      within(editor).getByRole("switch", { name: "Allow agents to use Work" }),
    );
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    expect(isHeld(save())).toBe(true);
    fireEvent.click(save());
    expect(recordWrites()).toHaveLength(1);

    teamProfileRecordHttpBoundary.list = recordList(false, true);
    await settle(() => write.resolve(204));
    await waitFor(() => expect(isHeld(save())).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(recordWrites()).toHaveLength(2));
  });

  it("keeps a saved row until a list read begun after the answer arrives", async () => {
    const { harness } = await openTeamAccounts();
    const older = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = older;
    act(() => {
      void harness.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull(),
    );
    const write = holdNextRecordWrite();
    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));

    const fresh = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextListAnswer = fresh;
    await settle(() => write.resolve(204));
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.nextListAnswer).toBeNull(),
    );
    await settle(() => older.resolve(recordList(true, true)));
    expect(shown("Work")).toBe(false);

    await settle(() => fresh.resolve(recordList(false, true)));
    expect(shown("Work")).toBe(false);
    // The list has taken over: a later change made elsewhere shows.
    teamProfileRecordHttpBoundary.list = recordList(true, true);
    await act(async () => {
      await harness.queryClient.refetchQueries({ type: "active" });
    });
    await waitFor(() => expect(shown("Work")).toBe(true));
  });
});
