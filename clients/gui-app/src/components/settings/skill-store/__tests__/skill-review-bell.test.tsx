import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { Toaster, toast } from "sonner";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import {
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillReviewItem } from "@/components/notifications/skill-review-item";
import { useSkillReviewReader } from "@/hooks/skill-store/use-skill-review-reader";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { useSkillSettle } from "@/hooks/skill-store/use-skill-store-writes";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import {
  __resetDocumentVisibilitySubscribersForTests,
  __setBrowserDocumentHiddenForTests,
} from "@/lib/dom/document-visibility";
import {
  skillName,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSkillChangeLinesStore } from "@/stores/notifications/skill-change-lines-store";
import {
  skillReviewFeedId,
  useSkillReviewRequests,
  useSkillReviewRequestsStore,
} from "@/stores/notifications/skill-review-requests-store";
import { HOTFIX_TASK, RELEASE_TASK } from "./skill-list-world";
import {
  byAgent,
  byBot,
  listedSkill,
  waitingChange,
  type ListedSkill as WireSkill,
  type Place,
  type WaitingChange as WireChange,
} from "./skill-store-test-support";

// The directory hook, the reader and the page list stay real. The cloud viewer
// id is the account the directory refuses to read without.
const viewer = vi.hoisted(() => ({ current: "" }));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => viewer.current,
}));

const USER_A = "user-a";
const USER_B = "user-b";
const PERSONAL = "env-personal";
const TEAM = "env-team";
const THREE_MINUTES = 3 * 60 * 1000;

interface DirectoryRow {
  readonly environmentId: string;
  readonly ownerKind: "user" | "organization";
  readonly ownerId: string;
  readonly roomId: string;
  readonly label: string;
}

type ListAnswer =
  | { readonly kind: "skills"; readonly skills: readonly ListedSkill[] }
  | { readonly kind: "forbidden" }
  | { readonly kind: "silent" };

interface ListCall {
  readonly environmentId: string;
  readonly userId: string;
  /** Captured when the call starts, so a late answer keeps what it asked for. */
  readonly generation: number;
}

interface HeldCall extends ListCall {
  release(): void;
}

const lists = new Map<string, ListAnswer>();
const listCalls: ListCall[] = [];
const heldCalls: HeldCall[] = [];
const writes: Record<string, unknown>[] = [];
const heldWrites: Array<() => void> = [];
let holdLists = false;
let holdWrites = false;
let readGeneration = 0;
let session = 0;
let hasFocus: MockInstance<typeof document.hasFocus>;

function proposal(
  name: string,
  version: string,
  at: number,
  reviewer: boolean,
): ListedSkill {
  return listedSkill({
    skillId: name.toLowerCase(),
    reviewer,
    shared: "v1",
    inUse: {
      version: "v1",
      name,
      description: null,
      places: [{ kind: "environment" }],
      changedAt: at,
    },
    waiting: [waitingChange({ version, name, at, by: byBot("Scribe") })],
  }) as ListedSkill;
}

function settled(skill: ListedSkill): ListAnswer {
  // A new skill that only waited has no row once its change is settled.
  if (skill.inUse === null) return { kind: "skills", skills: [] };
  return { kind: "skills", skills: [{ ...skill, waiting: [] }] };
}

function personalAndTeam(): DirectoryRow[] {
  return [
    {
      environmentId: PERSONAL,
      ownerKind: "user",
      ownerId: USER_A,
      roomId: "room-personal",
      label: "Personal",
    },
    {
      environmentId: TEAM,
      ownerKind: "organization",
      ownerId: "team-a",
      roomId: "room-team",
      label: "Acme",
    },
  ];
}

function manyTeams(count: number): DirectoryRow[] {
  return Array.from({ length: count }, (_, index) => ({
    environmentId: `env-${String(index)}`,
    ownerKind: "organization" as const,
    ownerId: `team-${String(index)}`,
    roomId: `room-${String(index)}`,
    label: `Team ${String(index)}`,
  }));
}

function signIn(userId: string): void {
  viewer.current = userId;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

function signOut(): void {
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
}

function setAttended(attended: boolean): void {
  act(() => {
    hasFocus.mockReturnValue(attended);
    __setBrowserDocumentHiddenForTests(!attended);
    window.dispatchEvent(new Event(attended ? "focus" : "blur"));
  });
}

function environmentOf(body: object): string {
  if (!("caller" in body)) return "";
  const caller = body.caller;
  if (
    typeof caller !== "object" ||
    caller === null ||
    !("environmentId" in caller)
  )
    return "";
  const { environmentId } = caller;
  return typeof environmentId === "string" ? environmentId : "";
}

function operationOf(body: object): Record<string, unknown> {
  if (!("operation" in body)) return {};
  const { operation } = body;
  if (typeof operation !== "object" || operation === null) return {};
  return Object.fromEntries(Object.entries(operation));
}

function listResult(answer: ListAnswer): SkillsRequestResult {
  if (answer.kind === "silent") return { kind: "no_response" };
  if (answer.kind === "forbidden") {
    return {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    };
  }
  return {
    kind: "answered",
    status: 200,
    text: JSON.stringify({
      newSkillsMode: "self_evolving",
      skills: answer.skills,
    }),
  };
}

function answerFor(environmentId: string): ListAnswer {
  return lists.get(environmentId) ?? { kind: "skills", skills: [] };
}

function installSkills(harness: TeamPageHarness): void {
  const mine = session;
  const skillsRequest = vi.spyOn(harness.auth, "skillsRequest");
  skillsRequest.mockImplementation(async (route, body, userId) => {
    // A round left running by the previous test must not count as this one.
    if (mine !== session) return { kind: "no_response" };
    if (route === "write") {
      const operation = operationOf(body);
      writes.push(operation);
      if (holdWrites) {
        await new Promise<void>((resolve) => {
          heldWrites.push(resolve);
        });
      }
      return {
        kind: "answered",
        status: 200,
        text: JSON.stringify({ outcome: "live", skillId: operation.skillId }),
      };
    }
    if (route !== "list") return { kind: "answered", status: 404, text: null };
    const environmentId = environmentOf(body);
    const answer = answerFor(environmentId);
    const call: ListCall = {
      environmentId,
      userId,
      generation: readGeneration,
    };
    listCalls.push(call);
    if (holdLists) {
      await new Promise<void>((resolve) => {
        heldCalls.push({ ...call, release: resolve });
      });
    }
    return listResult(answer);
  });
}

interface BellExtras {
  readonly page: boolean;
  readonly accept: ListedSkill | null;
  readonly readDirectory?: () => Promise<EnvironmentDirectoryResult>;
}

const LIST_ONLY: BellExtras = { page: false, accept: null };

function mountBell(
  environments: readonly DirectoryRow[],
  extras: BellExtras,
): TeamPageHarness {
  const harness = mountTeamPage(poolSource("admin"), {});
  harness.auth.listEnvironments =
    extras.readDirectory ??
    (() =>
      Promise.resolve({
        kind: "ok",
        list: { environments: [...environments] },
      }));
  installSkills(harness);
  render(
    <harness.Wrapper>
      <ReviewBell page={extras.page} accept={extras.accept} />
      <Toaster />
    </harness.Wrapper>,
  );
  return harness;
}

/** The bell's items, apart from the toasts a decision shows. */
function needsYouItems(): HTMLElement[] {
  return within(screen.getByRole("list", { name: "Needs you" })).queryAllByRole(
    "listitem",
  );
}

/** Hide, age the last read, and come back: the eligible read after a refusal or outage. */
async function returnAfterThreeMinutes(
  harness: TeamPageHarness,
): Promise<void> {
  const before = listCalls.length;
  setAttended(false);
  await vi.advanceTimersByTimeAsync(THREE_MINUTES + 1000);
  expect(listCalls).toHaveLength(before);
  setAttended(true);
  await waitFor(() => expect(listCalls.length).toBeGreaterThan(before));
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
}

/** Advance the fake clock only while waiting for the stated result. */
function waitFor<T>(assertion: () => T): Promise<T> {
  return vi.waitFor(async () => {
    await act(async () => {});
    return assertion();
  });
}

function ReviewBell(props: {
  readonly page: boolean;
  readonly accept: ListedSkill | null;
}): ReactNode {
  useSkillReviewReader();
  const requests = useSkillReviewRequests();
  const [open, setOpen] = useState(false);
  const [reviewing, setReviewing] = useState(true);
  return (
    <>
      <ul aria-label="Needs you">
        {requests.map((request) => (
          <li
            key={skillReviewFeedId(request)}
            aria-label={`${skillName(request.skill)} ${request.change.version} ${request.configurationId}`}
          >
            <SkillReviewItem
              request={request}
              read={false}
              isMarkingRead={false}
              onMarkRead={() => undefined}
              onReview={() => undefined}
            />
          </li>
        ))}
      </ul>
      {props.page ? (
        <button type="button" onClick={() => setOpen(true)}>
          Open skills
        </button>
      ) : null}
      {props.page && open ? <OpenedSkills environmentId={TEAM} /> : null}
      {props.accept === null || !reviewing ? null : (
        <>
          <AcceptChange environmentId={TEAM} skill={props.accept} />
          <button type="button" onClick={() => setReviewing(false)}>
            Close review
          </button>
        </>
      )}
    </>
  );
}

function OpenedSkills(props: { readonly environmentId: string }): ReactNode {
  const list = useSkillListQuery(props.environmentId);
  const first = list.data?.skills[0];
  return (
    <p aria-label="Opened skills">
      {first === undefined ? "unread" : skillName(first)}{" "}
      {list.isFetching ? "fetching" : "settled"}
    </p>
  );
}

function AcceptChange(props: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
}): ReactNode {
  const settle = useSkillSettle(props.environmentId, props.skill, {
    showFailure: toastFromAuthError,
    showDone: toast.success,
  });
  return (
    <button
      type="button"
      onClick={() => {
        const change = props.skill.waiting[0];
        settle.mutate({ choice: "accept", change, mode: null, moved: null });
      }}
    >
      Approve
    </button>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  __setBrowserDocumentHiddenForTests(false);
  lists.clear();
  listCalls.splice(0);
  writes.splice(0);
  readGeneration = 0;
});

afterEach(() => {
  session += 1;
  holdLists = false;
  holdWrites = false;
  for (const release of heldWrites.splice(0)) release();
  for (const call of heldCalls.splice(0)) call.release();
  cleanup();
  resetTeamPageHarness();
  vi.useRealTimers();
  hasFocus.mockRestore();
  __setBrowserDocumentHiddenForTests(false);
  __resetDocumentVisibilitySubscribersForTests();
  viewer.current = "";
  useSkillReviewRequestsStore.setState(
    useSkillReviewRequestsStore.getInitialState(),
    true,
  );
  useSkillChangeLinesStore.setState({ userId: null, lines: [] });
  signOut();
});

describe("the bell's skill requests", () => {
  it("reads when the window is attended and the last read is three minutes old", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    lists.set(PERSONAL, { kind: "skills", skills: [] });
    lists.set(TEAM, { kind: "skills", skills: [notes] });
    signIn(USER_A);
    hasFocus.mockReturnValue(false);
    __setBrowserDocumentHiddenForTests(true);
    mountBell(personalAndTeam(), LIST_ONLY);
    await act(async () => {
      await Promise.resolve();
    });

    expect(listCalls).toHaveLength(0);
    expect(screen.queryByRole("listitem")).toBeNull();

    setAttended(true);
    expect(
      await waitFor(() =>
        screen.getByRole("listitem", { name: "Notes w1 env-team" }),
      ),
    ).toBeTruthy();
    expect(listCalls).toHaveLength(2);

    setAttended(false);
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    expect(listCalls).toHaveLength(2);
    setAttended(true);
    await act(async () => {
      await Promise.resolve();
    });
    expect(listCalls).toHaveLength(2);

    setAttended(false);
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    expect(listCalls).toHaveLength(2);
    setAttended(true);
    await waitFor(() => expect(listCalls).toHaveLength(4));

    await vi.advanceTimersByTimeAsync(THREE_MINUTES);
    await waitFor(() => expect(listCalls).toHaveLength(6));
  });

  it("reads again when the same person signs back in, and not while they are signed out", async () => {
    lists.set(PERSONAL, { kind: "skills", skills: [] });
    lists.set(TEAM, {
      kind: "skills",
      skills: [proposal("Notes", "w1", 1_000, true)],
    });
    signIn(USER_A);
    const harness = mountBell(personalAndTeam(), LIST_ONLY);
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const read = listCalls.length;

    act(() => signOut());
    expect(screen.queryByRole("listitem")).toBeNull();
    act(() => signIn(USER_A));
    await waitFor(() => expect(listCalls.length).toBeGreaterThan(read));
    expect(
      await waitFor(() =>
        screen.getByRole("listitem", { name: "Notes w1 env-team" }),
      ),
    ).toBeTruthy();
    expect(listCalls.every((call) => call.userId === USER_A)).toBe(true);

    await waitFor(() => expect(listCalls).toHaveLength(read + 2));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    act(() => signOut());
    await vi.advanceTimersByTimeAsync(THREE_MINUTES);
    expect(listCalls).toHaveLength(read + 2);
  });

  it("retries a failed directory on the bell interval while the window stays attended", async () => {
    lists.set(TEAM, {
      kind: "skills",
      skills: [proposal("Notes", "w1", 1_000, true)],
    });
    const environments = personalAndTeam();
    const readDirectory = vi
      .fn<() => Promise<EnvironmentDirectoryResult>>()
      .mockResolvedValueOnce({ kind: "no_response" })
      .mockResolvedValue({ kind: "ok", list: { environments } });
    signIn(USER_A);
    const harness = mountBell(environments, { ...LIST_ONLY, readDirectory });
    await waitFor(() => {
      expect(readDirectory).toHaveBeenCalledTimes(1);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(listCalls).toHaveLength(0);

    await act(() => vi.advanceTimersByTimeAsync(THREE_MINUTES));
    expect(
      await waitFor(() =>
        screen.getByRole("listitem", { name: "Notes w1 env-team" }),
      ),
    ).toBeTruthy();
    expect(readDirectory).toHaveBeenCalledTimes(2);

    await act(() => vi.advanceTimersByTimeAsync(THREE_MINUTES));
    expect(readDirectory).toHaveBeenCalledTimes(2);
  });

  it("hides the previous person's requests before the next person's lists return", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    lists.set(PERSONAL, { kind: "skills", skills: [notes] });
    lists.set(TEAM, { kind: "skills", skills: [notes] });
    signIn(USER_A);
    mountBell(personalAndTeam(), LIST_ONLY);
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    holdLists = true;
    await vi.advanceTimersByTimeAsync(THREE_MINUTES);
    await waitFor(() =>
      expect(heldCalls.some((call) => call.userId === USER_A)).toBe(true),
    );

    act(() => signIn(USER_B));
    expect(screen.queryByRole("listitem")).toBeNull();
    await waitFor(() =>
      expect(heldCalls.some((call) => call.userId === USER_B)).toBe(true),
    );
    const lateForA = heldCalls.filter((call) => call.userId === USER_A);
    await act(async () => {
      for (const call of lateForA) {
        heldCalls.splice(heldCalls.indexOf(call), 1);
        call.release();
      }
      await Promise.resolve();
    });

    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("does not dispatch a queued list after the window hides", async () => {
    await expectQueuedConfigurationsStayPut(() => setAttended(false));
  });

  it("does not dispatch a queued list after the person signs out", async () => {
    await expectQueuedConfigurationsStayPut(() => {
      act(() => signOut());
    });
  });

  it("shows a shared proposal once, on the team, and two versions as two items", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    const draft = listedSkill({
      skillId: "draft",
      shared: "v1",
      inUse: {
        version: "v1",
        name: "Draft",
        description: null,
        places: [{ kind: "environment" }],
        changedAt: 2_000,
      },
      waiting: [
        waitingChange({
          version: "w-old",
          name: "Draft",
          at: 2_000,
          by: byBot("Scribe"),
        }),
        waitingChange({
          version: "w-new",
          name: "Draft",
          at: 3_000,
          by: byBot("Scribe"),
        }),
      ],
    }) as ListedSkill;
    lists.set(PERSONAL, { kind: "skills", skills: [notes] });
    lists.set(TEAM, {
      kind: "skills",
      skills: [notes, draft, proposal("Quiet", "w-quiet", 500, false)],
    });
    signIn(USER_A);
    mountBell(personalAndTeam(), LIST_ONLY);

    await waitFor(() => expect(needsYouItems()).toHaveLength(3));
    expect(
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("listitem", { name: "Notes w1 personal" }),
    ).toBeNull();
    expect(
      screen.getByRole("listitem", { name: "Draft w-new env-team" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("listitem", { name: "Draft w-old env-team" }),
    ).toBeTruthy();
    expect(screen.queryByText("Quiet")).toBeNull();
    // Each row's one button is named by its title: no Review button beside it.
    expect(
      screen.getAllByRole("button", { name: /^(Notes|Draft)$/ }),
    ).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
  });

  it("shows the bell's list on the Skills page while that page's own read is still out", async () => {
    lists.set(PERSONAL, { kind: "skills", skills: [] });
    lists.set(TEAM, {
      kind: "skills",
      skills: [proposal("Notes", "w1", 1_000, true)],
    });
    signIn(USER_A);
    mountBell(personalAndTeam(), { page: true, accept: null });
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    holdLists = true;

    fireEvent.click(screen.getByRole("button", { name: "Open skills" }));

    expect(
      (await waitFor(() => screen.getByLabelText("Opened skills"))).textContent,
    ).toBe("Notes fetching");
  });

  it("keeps the last list when a background read cannot reach Traycer", async () => {
    lists.set(PERSONAL, { kind: "skills", skills: [] });
    lists.set(TEAM, {
      kind: "skills",
      skills: [proposal("Notes", "w1", 1_000, true)],
    });
    signIn(USER_A);
    const harness = mountBell(personalAndTeam(), LIST_ONLY);
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    lists.set(TEAM, { kind: "silent" });

    await returnAfterThreeMinutes(harness);

    expect(
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    ).toBeTruthy();
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });

  it("drops a refused configuration, and a later outage does not bring it back", async () => {
    lists.set(PERSONAL, { kind: "skills", skills: [] });
    lists.set(TEAM, {
      kind: "skills",
      skills: [proposal("Notes", "w1", 1_000, true)],
    });
    signIn(USER_A);
    const harness = mountBell(personalAndTeam(), LIST_ONLY);
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    lists.set(TEAM, { kind: "forbidden" });

    await returnAfterThreeMinutes(harness);
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());

    lists.set(TEAM, { kind: "silent" });
    await returnAfterThreeMinutes(harness);
    expect(screen.queryByRole("listitem")).toBeNull();

    lists.set(TEAM, {
      kind: "skills",
      skills: [proposal("Fresh", "w2", 4_000, true)],
    });
    await returnAfterThreeMinutes(harness);
    expect(
      await waitFor(() =>
        screen.getByRole("listitem", { name: "Fresh w2 env-team" }),
      ),
    ).toBeTruthy();
  });

  it("drops the request after a decision even when an earlier read returns the old lists", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    lists.set(PERSONAL, { kind: "skills", skills: [notes] });
    lists.set(TEAM, { kind: "skills", skills: [notes] });
    signIn(USER_A);
    const harness = mountBell(personalAndTeam(), {
      page: false,
      accept: notes,
    });
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    holdLists = true;
    await vi.advanceTimersByTimeAsync(THREE_MINUTES);
    await waitFor(() => expect(heldCalls).toHaveLength(2));
    const beforeWrite = heldCalls.splice(0);
    lists.set(PERSONAL, settled(notes));
    lists.set(TEAM, settled(notes));
    readGeneration += 1;

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await waitFor(() => screen.getByText("Approved"))).toBeTruthy();
    // The reads sent after the write answer first; the two from before it
    // answer last.
    await waitFor(() => expect(heldCalls).toHaveLength(2));
    for (const call of heldCalls.splice(0)) call.release();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    for (const call of beforeWrite) call.release();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(writes).toHaveLength(1);
    expect(needsYouItems()).toEqual([]);
  });

  it("drops a decided request when Review closes before the write answers, and a later Personal outage keeps it gone", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    lists.set(PERSONAL, { kind: "skills", skills: [notes] });
    lists.set(TEAM, { kind: "skills", skills: [notes] });
    signIn(USER_A);
    const harness = mountBell(personalAndTeam(), {
      page: false,
      accept: notes,
    });
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    holdWrites = true;

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(heldWrites).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Close review" }));
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    lists.set(TEAM, settled(notes));
    lists.set(PERSONAL, { kind: "silent" });
    await act(async () => {
      heldWrites.shift()?.();
      await Promise.resolve();
    });

    await waitFor(() => expect(needsYouItems()).toEqual([]));
    await returnAfterThreeMinutes(harness);
    expect(needsYouItems()).toEqual([]);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.replaced).toEqual(["w1"]);
  });

  it("does not take a list answer held from before the same person signed out and back in", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    lists.set(PERSONAL, { kind: "skills", skills: [] });
    lists.set(TEAM, { kind: "skills", skills: [notes] });
    signIn(USER_A);
    mountBell(personalAndTeam(), LIST_ONLY);
    await waitFor(() =>
      screen.getByRole("listitem", { name: "Notes w1 env-team" }),
    );
    holdLists = true;
    await vi.advanceTimersByTimeAsync(THREE_MINUTES);
    await waitFor(() => expect(heldCalls).toHaveLength(2));
    const beforeSignOut = heldCalls.splice(0);

    act(() => signOut());
    lists.set(TEAM, settled(notes));
    act(() => signIn(USER_A));
    // Fresh reads of their own, not the two still out from before. They
    // answer first; the two from before sign-out answer last.
    await waitFor(() => expect(heldCalls).toHaveLength(2));
    for (const call of heldCalls.splice(0)) call.release();
    await waitFor(() => expect(needsYouItems()).toEqual([]));
    for (const call of beforeSignOut) call.release();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(needsYouItems()).toEqual([]);
    expect(listCalls.every((call) => call.userId === USER_A)).toBe(true);
  });

  it("reads a list again after a write drops its read in the bell's first round", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    lists.set(PERSONAL, { kind: "skills", skills: [notes] });
    lists.set(TEAM, { kind: "skills", skills: [notes] });
    holdLists = true;
    signIn(USER_A);
    mountBell(personalAndTeam(), { page: false, accept: notes });
    await waitFor(() => expect(heldCalls).toHaveLength(2));
    const beforeWrite = heldCalls.splice(0);
    // What the store holds once the write has landed: Personal has gained a
    // change of its own.
    lists.set(PERSONAL, {
      kind: "skills",
      skills: [proposal("Fresh", "w2", 2_000, true)],
    });
    lists.set(TEAM, settled(notes));
    readGeneration += 1;

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() =>
      expect(heldCalls.map((call) => call.environmentId)).toContain(PERSONAL),
    );
    for (const call of heldCalls.splice(0)) call.release();
    for (const call of beforeWrite) call.release();
    expect(
      await waitFor(() =>
        screen.getByRole("listitem", { name: "Fresh w2 personal" }),
      ),
    ).toBeTruthy();
  });

  it("reads a list again after a write drops its read in a later sign-in's first round, over a list it already holds", async () => {
    const notes = proposal("Notes", "w1", 1_000, true);
    signIn(USER_A);
    const harness = mountBell(manyTeams(5), { page: false, accept: notes });
    await waitFor(() => expect(listCalls).toHaveLength(5));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    act(() => signOut());
    holdLists = true;
    // A new sign-in's first round, over the lists the last one read: four
    // are out and the fifth waits its turn when the write drops them.
    act(() => signIn(USER_A));
    await waitFor(() => expect(heldCalls).toHaveLength(4));
    const beforeWrite = heldCalls.splice(0);
    lists.set("env-0", {
      kind: "skills",
      skills: [proposal("Fresh", "w2", 2_000, true)],
    });
    readGeneration += 1;

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() =>
      expect(
        heldCalls.some(
          (call) => call.environmentId === "env-0" && call.generation === 1,
        ),
      ).toBe(true),
    );
    holdLists = false;
    for (const call of heldCalls.splice(0)) call.release();
    for (const call of beforeWrite) call.release();
    expect(
      await waitFor(() =>
        screen.getByRole("listitem", { name: "Fresh w2 env-0" }),
      ),
    ).toBeTruthy();
  });

  it("reads a list it skipped while the person was away when they come back after the round ended", async () => {
    await expectSkippedListReadOnReturn(4);
  });

  it("reads a list it skipped while the person was away when they come back before the round ends", async () => {
    await expectSkippedListReadOnReturn(1);
  });

  it("does not try a failed list again while the window is open but not focused", async () => {
    lists.set(TEAM, { kind: "silent" });
    signIn(USER_A);
    const harness = mountBell(personalAndTeam(), LIST_ONLY);
    // The app's client tries a failed read once more; the harness's tries none.
    harness.queryClient.setDefaultOptions({
      queries: {
        ...harness.queryClient.getDefaultOptions().queries,
        retry: 1,
      },
    });
    await waitFor(() =>
      expect(
        listCalls.filter((call) => call.environmentId === TEAM),
      ).toHaveLength(1),
    );
    // Still visible: TanStack pauses a retry only for a hidden page.
    act(() => {
      hasFocus.mockReturnValue(false);
      window.dispatchEvent(new Event("blur"));
    });

    await vi.advanceTimersByTimeAsync(30_000);

    expect(
      listCalls.filter((call) => call.environmentId === TEAM),
    ).toHaveLength(1);
  });
});

describe("the bell row's line for a waiting change", () => {
  /** What a plain edit changes of the shared version, as the server says it. */
  const CHANGES_ITS_TEXT = { text: true, places: false };

  /** A skill in use on the team's whole environment, with one change waiting on it from the bot Scribe. */
  function waitingFromScribe(
    name: string,
    change: Partial<WireChange>,
    skill: Partial<WireSkill>,
  ): ListedSkill {
    return listedSkill({
      skillId: name,
      shared: "v1",
      inUse: {
        version: "v1",
        name,
        description: null,
        places: [{ kind: "environment" }],
        changedAt: 1_000,
      },
      waiting: [
        waitingChange({
          version: `w-${name}`,
          name,
          at: 2_000,
          by: byBot("Scribe"),
          ...change,
        }),
      ],
      ...skill,
    }) as ListedSkill;
  }

  /** The bell's rows once the real reader has read the team's list. */
  async function rowsFor(
    skills: readonly ListedSkill[],
  ): Promise<readonly HTMLElement[]> {
    lists.set(TEAM, { kind: "skills", skills });
    signIn(USER_A);
    mountBell(personalAndTeam(), LIST_ONLY);
    await waitFor(() => expect(needsYouItems()).toHaveLength(skills.length));
    return needsYouItems();
  }

  it.each([
    {
      what: "a change of its text",
      change: { changes: { text: true, places: false } },
      skill: {},
      line: "Change · Scribe",
    },
    {
      what: "a change of who gets it alone",
      change: { changes: { text: false, places: true } },
      skill: {},
      line: "Who gets it · Scribe",
    },
    {
      what: "a change of its text and who gets it",
      change: { changes: { text: true, places: true } },
      skill: {},
      line: "Change · Scribe",
    },
    {
      what: "a worker's change, named by its bot",
      change: {
        by: byAgent({}),
        changes: { text: true, places: false },
      },
      skill: {},
      line: "Change · Scribe",
    },
    {
      what: "a change of neither",
      change: { changes: { text: false, places: false } },
      skill: {},
      line: "Change · Scribe",
    },
    {
      what: "a skill nobody has shared",
      change: { changes: { text: true, places: true } },
      skill: { shared: null, inUse: null },
      line: "New skill · Scribe",
    },
    {
      what: "a restore of a removed skill",
      change: { changes: { text: true, places: true } },
      skill: { shared: "v-removed", inUse: null },
      line: "Restore · Scribe",
    },
    {
      what: "a change of a skill that is not in use here, though not removed",
      change: { changes: { text: true, places: false } },
      skill: { inUse: null },
      line: "Change · Scribe",
    },
    {
      what: "a deletion already in use here",
      change: { gone: true, changes: { text: true, places: true } },
      skill: { inUse: null },
      line: "Deletion · Scribe",
    },
    {
      what: "a deletion that reads as a change of who gets it",
      change: { gone: true, changes: { text: false, places: true } },
      skill: {},
      line: "Deletion · Scribe",
    },
    {
      what: "an update from the repository it was imported from",
      change: {
        by: { person: null, bot: null, source: "acme/skills" },
        changes: { text: true, places: false },
      },
      skill: {},
      line: "Update · acme/skills",
    },
  ])("says $line for $what", async ({ change, skill, line }) => {
    const [row] = await rowsFor([waitingFromScribe("notes", change, skill)]);

    expect(within(row).getByText(line)).toBeTruthy();
  });

  it("says Change · Scribe for an answer that does not say what the change changes", async () => {
    const [row] = await rowsFor([waitingFromScribe("notes", {}, {})]);

    expect(within(row).getByText("Change · Scribe")).toBeTruthy();
  });

  it.each([
    {
      what: "named task",
      place: { kind: "factory", taskId: "task-1", name: "Release 2.1" },
      line: "Change · Scribe · in Release 2.1",
    },
    {
      what: "task its name is not given for",
      place: { kind: "factory", taskId: "task-1", name: null },
      line: "Change · Scribe · in a task",
    },
    {
      what: "named bot",
      place: {
        kind: "bot",
        chatId: "chat-1",
        taskId: "task-1",
        name: "Docs bot",
      },
      line: "Change · Scribe · for Docs bot",
    },
    {
      what: "bot its name is not given for",
      place: { kind: "bot", chatId: "chat-1", taskId: "task-1", name: null },
      line: "Change · Scribe · for a bot",
    },
  ] satisfies readonly {
    readonly what: string;
    readonly place: Place;
    readonly line: string;
  }[])(
    "says $line when the change applies only to one $what",
    async ({ place, line }) => {
      const [row] = await rowsFor([
        waitingFromScribe(
          "notes",
          { places: [place], changes: CHANGES_ITS_TEXT },
          {},
        ),
      ]);

      expect(within(row).getByText(line)).toBeTruthy();
    },
  );

  it("adds no place when the change applies to the environment, to everyone or to several places", async () => {
    const rows = await rowsFor([
      waitingFromScribe(
        "environment-wide",
        { places: [{ kind: "environment" }], changes: CHANGES_ITS_TEXT },
        {},
      ),
      waitingFromScribe(
        "everywhere",
        { places: [{ kind: "all_users" }], changes: CHANGES_ITS_TEXT },
        {},
      ),
      waitingFromScribe(
        "several",
        { places: [RELEASE_TASK, HOTFIX_TASK], changes: CHANGES_ITS_TEXT },
        {},
      ),
    ]);

    for (const row of rows) {
      expect(within(row).getByText("Change · Scribe")).toBeTruthy();
    }
  });
});

/**
 * Four lists are already in flight. Finishing one must not start a fifth once
 * the window is no longer a place the bell reads.
 */
async function expectQueuedConfigurationsStayPut(
  leave: () => void,
): Promise<void> {
  holdLists = true;
  signIn(USER_A);
  mountBell(manyTeams(6), LIST_ONLY);
  await waitFor(() => expect(listCalls).toHaveLength(4));
  const dispatched = listCalls.map((call) => call.environmentId);

  leave();
  const first = heldCalls.shift();
  if (first === undefined) throw new Error("no list was in flight");
  first.release();
  await vi.advanceTimersByTimeAsync(1_000);

  expect(listCalls.map((call) => call.environmentId)).toEqual(dispatched);
}

/**
 * Five configurations, four read at once. The person leaves while all four
 * are out and `answeredWhileAway` of them answer, so the fifth is skipped;
 * they come back, then the rest answer. The fifth is read without waiting
 * for the three-minute timer, whether the round ended before they came back
 * or their return joined it.
 */
async function expectSkippedListReadOnReturn(
  answeredWhileAway: number,
): Promise<void> {
  holdLists = true;
  signIn(USER_A);
  mountBell(manyTeams(5), LIST_ONLY);
  await waitFor(() => expect(listCalls).toHaveLength(4));

  setAttended(false);
  for (const call of heldCalls.splice(0, answeredWhileAway)) call.release();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(listCalls.map((call) => call.environmentId)).not.toContain("env-4");

  holdLists = false;
  setAttended(true);
  for (const call of heldCalls.splice(0)) call.release();

  await waitFor(() =>
    expect(listCalls.map((call) => call.environmentId)).toContain("env-4"),
  );
}
