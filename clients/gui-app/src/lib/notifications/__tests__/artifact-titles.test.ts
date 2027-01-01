import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET_ARTIFACT_TITLES_MAX,
  type ArtifactRef,
  type GetArtifactTitlesResponse,
} from "@traycer/protocol/host/epic/artifact-titles";
import { appLogger } from "@/lib/logger";
import {
  ARTIFACT_TITLE_REREAD_MS,
  ARTIFACT_TITLE_RETRY_MS,
  ARTIFACT_TITLE_SHOWN_MS,
  ArtifactTitles,
  type RequestArtifactTitles,
} from "@/lib/notifications/artifact-titles";

const FIRST = { epicId: "epic-1", artifactId: "shared-id" };
const SECOND = { epicId: "epic-2", artifactId: "shared-id" };

function nameOf({ epicId, artifactId }: ArtifactRef): string {
  return `${epicId}/${artifactId}`;
}

/** Answers every artifact asked, in the reverse of the order asked. */
function answerInReverse(
  artifacts: readonly ArtifactRef[],
): Promise<GetArtifactTitlesResponse> {
  return Promise.resolve({
    titles: artifacts
      .map((artifact) => ({ ...artifact, title: nameOf(artifact) }))
      .reverse(),
  });
}

function titled(artifact: ArtifactRef, title: string) {
  return { titles: [{ ...artifact, title }] };
}

function connected(request: RequestArtifactTitles): ArtifactTitles {
  const titles = new ArtifactTitles();
  titles.connect("viewer-1", request);
  return titles;
}

function draw(titles: ArtifactTitles, artifact: ArtifactRef): void {
  titles.draw(artifact, () => undefined);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ArtifactTitles", () => {
  it("reads titles drawn together in one call and gives each its own", async () => {
    const request = vi.fn(answerInReverse);
    const titles = connected(request);
    const drawn = [FIRST, SECOND, { epicId: "epic-1", artifactId: "other" }];

    for (const artifact of drawn) draw(titles, artifact);
    await vi.advanceTimersByTimeAsync(100);

    expect(request.mock.calls).toEqual([[drawn]]);
    expect(drawn.map((artifact) => titles.titleOf(artifact))).toEqual(
      drawn.map(nameOf),
    );
  });

  it("splits more titles than one call may name", async () => {
    const request = vi.fn(answerInReverse);
    const titles = connected(request);
    const drawn = Array.from(
      { length: GET_ARTIFACT_TITLES_MAX + 1 },
      (_, index) => ({ epicId: "epic-1", artifactId: `artifact-${index}` }),
    );

    for (const artifact of drawn) draw(titles, artifact);
    await vi.advanceTimersByTimeAsync(100);

    expect(request.mock.calls.map(([asked]) => asked.length)).toEqual([
      GET_ARTIFACT_TITLES_MAX,
      1,
    ]);
    expect(drawn.map((artifact) => titles.titleOf(artifact))).toEqual(
      drawn.map(nameOf),
    );
  });

  it("retries an artifact the answer left out once, then waits for the next repeat", async () => {
    const request = vi.fn<RequestArtifactTitles>(() =>
      Promise.resolve({ titles: [] }),
    );
    const titles = connected(request);

    draw(titles, FIRST);
    await vi.advanceTimersByTimeAsync(100);

    expect(titles.titleOf(FIRST)).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_RETRY_MS);

    expect(request).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_REREAD_MS - 1_000);

    expect(request).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(request).toHaveBeenCalledTimes(3);
  });

  it("reads a newly drawn title alone, and from the next repeat with the others", async () => {
    const request = vi.fn(answerInReverse);
    const titles = connected(request);
    draw(titles, FIRST);
    await vi.advanceTimersByTimeAsync(20_000);

    draw(titles, SECOND);
    await vi.advanceTimersByTimeAsync(100);

    expect(request.mock.calls).toEqual([[[FIRST]], [[SECOND]]]);

    await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_REREAD_MS * 2);

    expect(request.mock.calls.slice(2)).toEqual([
      [[FIRST, SECOND]],
      [[FIRST, SECOND]],
    ]);
  });

  it("shows an answer for a minute from when its read was sent, however late it came", async () => {
    const answer = Promise.withResolvers<GetArtifactTitlesResponse>();
    let sentAt = 0;
    const unanswered = Promise.withResolvers<GetArtifactTitlesResponse>();
    const request = vi
      .fn<RequestArtifactTitles>(() => unanswered.promise)
      .mockImplementationOnce(() => {
        sentAt = Date.now();
        return answer.promise;
      });
    const titles = connected(request);
    draw(titles, FIRST);
    await vi.advanceTimersByTimeAsync(30_000);

    answer.resolve(titled(FIRST, "Winter menu"));
    await vi.advanceTimersByTimeAsync(
      sentAt + ARTIFACT_TITLE_SHOWN_MS - 1 - Date.now(),
    );

    expect(titles.titleOf(FIRST)).toBe("Winter menu");

    await vi.advanceTimersByTimeAsync(1);

    expect(titles.titleOf(FIRST)).toBeNull();
  });

  it("reads a changed artifact again at once and keeps the old title until the answer", async () => {
    const answer = Promise.withResolvers<GetArtifactTitlesResponse>();
    const request = vi
      .fn<RequestArtifactTitles>(() => answer.promise)
      .mockResolvedValueOnce(titled(FIRST, "Winter menu"));
    const titles = connected(request);
    draw(titles, FIRST);
    await vi.advanceTimersByTimeAsync(100);

    titles.artifactChanged(FIRST);
    await vi.advanceTimersByTimeAsync(100);

    expect(request).toHaveBeenCalledTimes(2);
    expect(titles.titleOf(FIRST)).toBe("Winter menu");

    answer.resolve(titled(FIRST, "Spring menu"));
    await vi.advanceTimersByTimeAsync(0);

    expect(titles.titleOf(FIRST)).toBe("Spring menu");
  });

  it("ignores the answer of a read that a later one replaced", async () => {
    const replaced = Promise.withResolvers<GetArtifactTitlesResponse>();
    const request = vi
      .fn<RequestArtifactTitles>(() =>
        Promise.resolve(titled(FIRST, "Spring menu")),
      )
      .mockReturnValueOnce(replaced.promise);
    const titles = connected(request);
    draw(titles, FIRST);
    await vi.advanceTimersByTimeAsync(100);
    titles.artifactChanged(FIRST);
    await vi.advanceTimersByTimeAsync(100);

    replaced.resolve(titled(FIRST, "Winter menu"));
    await vi.advanceTimersByTimeAsync(0);

    expect(titles.titleOf(FIRST)).toBe("Spring menu");
  });

  it("warns once for each run of failures, naming no artifact or title", async () => {
    const warn = vi.spyOn(appLogger, "warn").mockImplementation(() => {});
    let offline = false;
    const titles = connected((artifacts) =>
      offline
        ? Promise.reject(new Error(`no title for ${nameOf(artifacts[0])}`))
        : answerInReverse(artifacts),
    );
    draw(titles, FIRST);
    await vi.advanceTimersByTimeAsync(100);
    offline = true;
    await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_REREAD_MS * 4);

    expect(warn.mock.calls).toEqual([
      ["[notifications] artifact titles were not read", { code: null }],
    ]);

    offline = false;
    await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_REREAD_MS);
    offline = true;
    await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_REREAD_MS * 2);

    expect(warn).toHaveBeenCalledTimes(2);
  });
});
