import "./team-provider-profiles-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import {
  drawnFromNow,
  RecordCommits,
} from "@/hooks/environment/__tests__/drawn-from-now";
import {
  deferTeamProfileItemWrite,
  deferTeamProfileRecordAnswer,
  mountVerifiedTeamProvidersPage,
  poolSource,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordReadCount,
  teamProfileRecordsBody,
} from "./team-configuration-test-support";
import { storedProfileRow } from "./team-one-account-record-test-support";
import {
  handlers,
  openProfileEditor,
  profileTriggerName,
} from "./team-providers-test-support";

const WORK_ID = "9e2b6c14-3f8a-4d75-a0e3-7c1d5b9f2a68";
const HOME_ID = "4c7d1e92-8a35-4f06-9b2d-6e1a0c5f3b47";
const COLOR = "#3b82f6";

interface Account {
  readonly profileId: string;
  readonly name: string;
  readonly color: string | null;
}

const WORK: Account = { profileId: WORK_ID, name: "Work", color: null };
const HOME: Account = { profileId: HOME_ID, name: "Home", color: null };

/** Both of the service's reads of its accounts: the record list and the items. */
function serve(accounts: readonly Account[], revision: number): void {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody(
      accounts.map((account) => ({
        ...teamProfileRecord({
          profileId: account.profileId,
          harnessId: "claude",
          name: account.name,
          readerLabel: "live",
          kind: "oauth_code",
        }),
        color: account.color,
        recordRevision: String(revision),
      })),
    ),
  };
  teamProfileRecordHttpBoundary.items = {
    status: 200,
    body: {
      items: accounts.map((account) => {
        const row = storedProfileRow({
          profileId: account.profileId,
          name: account.name,
          mergedInto: null,
          revision,
          harnessId: "claude",
          needsLink: false,
        });
        return { ...row, value: { ...row.value, color: account.color } };
      }),
    },
  };
}

/** "dialog" while one is open, else each picker's name and swatch. */
function read(): string {
  if (document.querySelector('[role="dialog"]') !== null) return "dialog";
  return Array.from(
    document.querySelectorAll('[aria-label^="Claude Code profile:"]'),
    (trigger) =>
      `${trigger.getAttribute("aria-label")} [${
        trigger
          .querySelector('[aria-hidden="true"][style]')
          ?.getAttribute("style") ?? "no swatch"
      }]`,
  ).join();
}

async function open() {
  serve([WORK, HOME], 3);
  teamProfileRecordHttpBoundary.itemWriteStatus = 204;
  const harness = mountVerifiedTeamProvidersPage(
    poolSource("editor"),
    {
      ...handlers(() => []),
      "environment.readNow": () => ({ applied: true }),
    },
    null,
  );
  render(
    <RecordCommits>
      <harness.Wrapper>
        <EnvironmentProviderSource />
      </harness.Wrapper>
    </RecordCommits>,
  );
  await screen.findByRole("button", {
    name: profileTriggerName("Work", false),
  });
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  return harness;
}

/** Waits until the save has ended, the list was read after it, and the page shows `last`. */
async function settledOn(
  last: string,
  queries: QueryClient,
  readsBefore: number,
): Promise<void> {
  await waitFor(() => {
    expect(read()).toContain(last);
    expect(teamProfileRecordReadCount()).toBeGreaterThan(readsBefore);
    expect(queries.isMutating()).toBe(0);
    expect(queries.isFetching()).toBe(0);
  });
}

describe("every value a team account draws from its save on", () => {
  it("renamed through its sign-in record", async () => {
    const { queryClient } = await open();
    const dialog = await openProfileEditor();
    fireEvent.change(within(dialog).getByLabelText("Profile name"), {
      target: { value: "Renamed" },
    });
    const answer = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextActionAnswer = answer;
    const reads = teamProfileRecordReadCount();
    const drawn = drawnFromNow(read);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.nextActionAnswer).toBeNull(),
    );
    serve([{ ...WORK, name: "Renamed" }, HOME], 4);
    answer.resolve({
      status: 200,
      body: {
        profileId: WORK_ID,
        harnessId: "claude",
        recordRevision: "4",
        name: "Renamed",
      },
    });
    await settledOn("Renamed", queryClient, reads);

    expect(drawn).toEqual(["dialog", read()]);
  });

  it("recoloured through its sign-in record", async () => {
    const { queryClient } = await open();
    const dialog = await openProfileEditor();
    await userEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${COLOR}` }),
    );
    const write = deferTeamProfileItemWrite();
    teamProfileRecordHttpBoundary.deferredItemWrite = write;
    const reads = teamProfileRecordReadCount();
    const drawn = drawnFromNow(read);

    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.deferredItemWrite).toBeNull(),
    );
    serve([{ ...WORK, color: COLOR }, HOME], 4);
    write.resolve(204);
    await settledOn(COLOR, queryClient, reads);

    expect(drawn).toEqual(["dialog", read()]);
  });

  it("removed through its sign-in record", async () => {
    const { queryClient } = await open();
    const editor = await openProfileEditor();
    await userEvent.click(
      within(editor).getByRole("button", { name: "Remove profile" }),
    );
    const confirm = await screen.findByRole("dialog", { name: "Remove Work?" });
    const answer = deferTeamProfileRecordAnswer();
    teamProfileRecordHttpBoundary.nextActionAnswer = answer;
    const reads = teamProfileRecordReadCount();
    const drawn = drawnFromNow(read);

    await userEvent.click(
      within(confirm).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(teamProfileRecordHttpBoundary.nextActionAnswer).toBeNull(),
    );
    serve([HOME], 4);
    answer.resolve({
      status: 200,
      body: { profileId: WORK_ID, harnessId: "claude", recordRevision: "4" },
    });
    await settledOn(profileTriggerName("Home", false), queryClient, reads);

    expect(drawn).toEqual(["dialog", read()]);
  });
});
