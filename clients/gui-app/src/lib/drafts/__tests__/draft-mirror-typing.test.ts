import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  acquireDraftMirrorSession,
  flushDraftMirrorSessions,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  landingDocument,
  OWNER_HOST_ID,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { DEFAULT_DRAFT_MIRROR_TIMING } from "@/lib/drafts/draft-mirror-timing";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyLandingHostDocument,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const DRAFT_ID = "typed-draft";
const DRAFT = landingDocument(DRAFT_ID, 1, "h");
const { debounceMs, maxWaitMs } = DEFAULT_DRAFT_MIRROR_TIMING;

/** Main, which this window's blocking questions reach. */
function installMain(): {
  readonly questions: LandingSendsRequest[];
  /** Another window sent the draft; this one has not heard of it. */
  readonly sendDraftElsewhere: () => void;
} {
  const questions: LandingSendsRequest[] = [];
  let sent = false;
  installDesktopLandingSends({
    call: (request): LandingSendsResponse => {
      questions.push(request);
      switch (request.kind) {
        case "retirement-view":
          return {
            kind: "retirement-view",
            deliveries: null,
            snapshot: { revision: 1, retiredIds: [] },
          };
        case "check-drafts":
          return {
            kind: "drafts-checked",
            allowedIds: sent ? [] : request.draftIds,
          };
        case "check-draft":
          return { kind: "draft-checked", delivered: sent };
        default:
          return { kind: "unavailable", reason: "fixture" };
      }
    },
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
  return {
    questions,
    sendDraftElsewhere: () => {
      sent = true;
    },
  };
}

/** The draft open in this window, on a computer that keeps what reaches it. */
async function openDraft(): Promise<{
  readonly savedTexts: string[];
  readonly sentFrames: string[];
}> {
  const storeId = checkedLandingHost(OWNER_HOST_ID);
  const savedTexts: string[] = [];
  const stream = drivenDraftStreamClient(() => undefined);
  const session = acquireDraftMirrorSession({
    hostId: OWNER_HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string, params: { readonly draft: typeof DRAFT }) => {
        if (method === "drafts.list")
          return Promise.resolve({
            drafts: [DRAFT],
            tombstones: [],
            storeId,
            snapshotSeq: 1,
            scopeId: null,
          });
        if (method !== "drafts.upsert")
          return Promise.reject(new Error(`unexpected ${method}`));
        savedTexts.push(JSON.stringify(params.draft.portable.content));
        return Promise.resolve({ draft: { ...DRAFT, revision: 2 } });
      },
    }) as never,
    streamClient: stream.client,
    timing: DEFAULT_DRAFT_MIRROR_TIMING,
  });
  // The session's start ends with a save, which asks main.
  await session.refresh();
  applyLandingHostDocument(DRAFT, DRAFT.portable.content);
  return { savedTexts, sentFrames: stream.sentFrames };
}

/** Twenty letters, one every 20 ms: quicker than the save's delay. */
async function typeTwentyLetters(): Promise<string> {
  let text = "h";
  for (let letter = 0; letter < 20; letter++) {
    text += "a";
    useLandingDraftStore
      .getState()
      .setDraftContent(DRAFT_ID, typed(text), null);
    await vi.advanceTimersByTimeAsync(20);
  }
  return text;
}

beforeEach(() => {
  installFreshIndexedDb();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.setState({
    contextMetadata: { userId: "typist", username: "typist" },
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState({ contextMetadata: null });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
});

it("asks main nothing while a person types, then saves the text", async () => {
  const main = installMain();
  const { savedTexts } = await openDraft();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  main.questions.length = 0;

  const text = await typeTwentyLetters();

  expect(main.questions).toEqual([]);
  await vi.advanceTimersByTimeAsync(debounceMs);
  await vi.waitFor(() => {
    expect(savedTexts).toEqual([JSON.stringify(typed(text))]);
  });
});

it("saves and publishes nothing of a draft another window has sent", async () => {
  const main = installMain();
  const { savedTexts, sentFrames } = await openDraft();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  main.sendDraftElsewhere();

  await typeTwentyLetters();
  await flushDraftMirrorSessions(null);
  await typeTwentyLetters();
  await vi.advanceTimersByTimeAsync(maxWaitMs);
  await flushDraftMirrorSessions(null);

  expect(savedTexts).toEqual([]);
  expect(sentFrames).toEqual([]);
});
