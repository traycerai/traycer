import {
  UNCONFIRMED,
  shown,
  settle,
  press,
  WORK,
  HOME,
  AWAY,
  TWO,
  listOf,
  recordList,
  recordWrites,
  WORK_OFF,
  WORK_ON,
  HOME_OFF,
  holdNextRecordWrite,
  openTeamAccounts,
  openTeamAccountsOnComputer,
  nextListRead,
} from "./environment-account-switch-saves-support";
import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { teamProfileRecordHttpBoundary } from "./team-configuration-test-support";
import { profileRowSwitch } from "./team-providers-test-support";

describe("a team's account switches", () => {
  it("moves the pressed row at once and saves another row while it is out", async () => {
    await openTeamAccounts();
    const work = holdNextRecordWrite();

    press("Work");
    expect(shown("Work")).toBe(false);
    expect(profileRowSwitch("Home").getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    expect(profileRowSwitch("Home")).toHaveProperty("disabled", false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Home");
    expect(shown("Home")).toBe(false);
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF]));

    teamProfileRecordHttpBoundary.list = recordList(false, false);
    const reread = nextListRead();
    await settle(() => work.resolve(204));
    await reread();

    expect(shown("Work")).toBe(false);
    expect(shown("Home")).toBe(false);
    expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends a row pressed off then on as two writes, one at a time, and ends on", async () => {
    await openTeamAccounts();
    const first = holdNextRecordWrite();

    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    expect(shown("Work")).toBe(true);
    // Home's later write going out shows a second Work write had its chance.
    press("Home");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF]));

    const second = holdNextRecordWrite();
    await settle(() => first.resolve(204));
    await waitFor(() =>
      expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF, WORK_ON]),
    );
    teamProfileRecordHttpBoundary.list = recordList(true, false);
    const reread = nextListRead();
    await settle(() => second.resolve(204));
    await reread();

    expect(shown("Work")).toBe(true);
    expect(recordWrites()).toEqual([WORK_OFF, HOME_OFF, WORK_ON]);
  });

  it("keeps the last press when the first save's read is answered after the second's", async () => {
    const { harness, reads } = await openTeamAccountsOnComputer(TWO);
    const first = holdNextRecordWrite();

    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    const second = holdNextRecordWrite();
    await settle(() => first.resolve(204));
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF, WORK_ON]));
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    const firstReads = reads.length;
    teamProfileRecordHttpBoundary.list = recordList(true, true);
    const reread = nextListRead();
    await settle(() => second.resolve(204));
    await reread();
    await waitFor(() => expect(reads.length).toBeGreaterThan(firstReads));
    for (const read of [...reads].reverse())
      await settle(() => read.resolve({ applied: true }));

    expect(shown("Work")).toBe(true);
    expect(recordWrites()).toEqual([WORK_OFF, WORK_ON]);
    await act(async () => {
      await harness.queryClient.refetchQueries({ type: "active" });
    });
    expect(shown("Work")).toBe(true);
  });

  it("saves three rows pressed one after another, none locked while the computers read", async () => {
    const accounts = [WORK, HOME, AWAY];
    const { reads } = await openTeamAccountsOnComputer(accounts);

    for (const [index, { name }] of accounts.entries()) {
      // The service's list follows the writes it has been sent.
      teamProfileRecordHttpBoundary.list = listOf(
        accounts,
        (account) => accounts.indexOf(account) > index,
      );
      press(name);
      expect(shown(name)).toBe(false);
      await waitFor(() => expect(recordWrites()).toHaveLength(index + 1));
    }

    expect(recordWrites()).toEqual(
      accounts.map(({ profileId }) => ({
        key: `claude:${profileId}`,
        enabled: false,
      })),
    );
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    for (const { name } of accounts) {
      expect(shown(name)).toBe(false);
      expect(profileRowSwitch(name)).toHaveProperty("disabled", false);
      expect(profileRowSwitch(name).getAttribute("aria-disabled")).not.toBe(
        "true",
      );
    }
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends no second write for a row pressed off, on and off during the save", async () => {
    await openTeamAccounts();
    const write = holdNextRecordWrite();

    press("Work");
    await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
    press("Work");
    expect(shown("Work")).toBe(true);
    press("Work");
    expect(shown("Work")).toBe(false);

    teamProfileRecordHttpBoundary.list = recordList(false, true);
    const reread = nextListRead();
    await settle(() => write.resolve(204));
    await reread();

    expect(shown("Work")).toBe(false);
    expect(recordWrites()).toEqual([WORK_OFF]);
  });

  it.each([
    {
      outcome: "refused",
      status: 409,
      line: "This connection changed. Refresh and try again.",
    },
    { outcome: "not answered", status: 500, line: UNCONFIRMED },
  ])(
    "returns the row and drops the remembered press when the save is $outcome",
    async ({ status, line }) => {
      await openTeamAccounts();
      const write = holdNextRecordWrite();

      press("Work");
      await waitFor(() => expect(recordWrites()).toEqual([WORK_OFF]));
      press("Work");
      press("Work");
      expect(shown("Work")).toBe(false);

      const reread = nextListRead();
      await settle(() => write.resolve(status));
      await reread();

      await waitFor(() => expect(shown("Work")).toBe(true));
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(line);
      expect(recordWrites()).toEqual([WORK_OFF]);
    },
  );
});
