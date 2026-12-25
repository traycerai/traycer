import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useEnvironmentSpriteSheet } from "@/components/task-bots/use-task-sprite-sheet-source";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  invalidateSpriteSheetReads,
  useSpriteSheetReadQuery,
} from "@/hooks/environment/use-sprite-sheet-queries";
import {
  createMemoryTranscriptImageBytesBackend,
  installTranscriptImageBytesBackend,
  readTranscriptImageBytes,
} from "@/lib/attachments/transcript-image-bytes-store";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  clearSpriteSheetImages,
  readHeldSpriteSheet,
} from "@/lib/task-bots/sprite-sheet-images";
import { useAuthStore } from "@/stores/auth/auth-store";

const LIST = "environment.configuration.spriteSheets.list";
const READ = "environment.configuration.spriteSheets.read";
const ENVIRONMENT_ID = "env-1";
const SHEET = "robots.avatars-4x2.png";
const QUESTION = { environmentId: ENVIRONMENT_ID, fileName: SHEET };
const KEPT_COPY_KEY = JSON.stringify(["sprite-sheet", ENVIRONMENT_ID, SHEET]);
const LIST_POLL_MS = 5_000;
const UNLISTED_READ_POLL_MS = 5 * 60_000;
const FIRST = "a".repeat(64);
const SECOND = "b".repeat(64);
const THIRD = "c".repeat(64);

type ReadRequest = RequestOfMethod<HostRpcRegistry, typeof READ>;
type ReadAnswer = ResponseOfMethod<HostRpcRegistry, typeof READ>;
type ListAnswer = ResponseOfMethod<HostRpcRegistry, typeof LIST>;

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

/** One computer: what it answers now, and what it has been asked. */
interface Computer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly imagesRead: ReadRequest[];
  readonly listReads: () => number;
  /** `null` fails the read, as a computer that does not answer. */
  image: ReadAnswer | Promise<ReadAnswer> | null;
  /** The hash its list gives the sheet; `null` lists no such sheet. */
  listed: string | null;
  /** How long it takes to answer a sheet read. */
  readTakesMs: number;
}

function sheetOf(text: string, sha256: string): ReadAnswer {
  return {
    outcome: "read",
    mediaType: "image/png",
    sha256,
    bytesBase64: btoa(text),
  };
}

let queryClient = new QueryClient();
let signIn: RealSignInBinding | null = null;
let made = 0;

/**
 * The computer `hostId`, giving `image` to a sheet read. `lists` is whether
 * it answers the list of sheets at all.
 */
function computer(
  hostId: string,
  lists: boolean,
  image: ReadAnswer | Promise<ReadAnswer> | null,
): Computer {
  const entry = { ...mockRemoteHostEntry, hostId };
  let listReads = 0;
  const imagesRead: ReadRequest[] = [];
  const answers = {
    readTakesMs: 0,
    image,
    listed:
      image !== null && "outcome" in image && image.outcome === "read"
        ? image.sha256
        : null,
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (wanted) => (wanted === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "sprite-sheet",
      handlers: {
        [LIST]: (): Promise<ListAnswer> => {
          listReads += 1;
          return Promise.resolve({
            outcome: "listed",
            sheets:
              answers.listed === null
                ? []
                : [
                    {
                      fileName: SHEET,
                      columns: 4,
                      rows: 2,
                      sha256: answers.listed,
                      byteLength: 10,
                    },
                  ],
            defaults: { environment: null, tasks: {} },
          });
        },
        [READ]: async (request) => {
          imagesRead.push(request);
          if (answers.readTakesMs > 0) {
            await new Promise((resolve) =>
              setTimeout(resolve, answers.readTakesMs),
            );
          }
          return answers.image === null
            ? Promise.reject(new Error("no answer"))
            : Promise.resolve(answers.image);
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(hostId, {
    [READ]: { major: 1, minor: 0 },
    ...(lists ? { [LIST]: { major: 1, minor: 0 } } : {}),
  });
  return {
    client: spine.createRequester(entry),
    imagesRead,
    listReads: () => listReads,
    get image() {
      return answers.image;
    },
    set image(next) {
      answers.image = next;
    },
    get listed() {
      return answers.listed;
    },
    set listed(next) {
      answers.listed = next;
    },
    get readTakesMs() {
      return answers.readTakesMs;
    },
    set readTakesMs(next) {
      answers.readTakesMs = next;
    },
  };
}

function Mark(props: {
  readonly name: string;
  readonly hosts: readonly HostClient<HostRpcRegistry>[];
}): ReactNode {
  const sheet = useEnvironmentSpriteSheet(ENVIRONMENT_ID, SHEET, props.hosts);
  return <span data-testid={props.name}>{sheet?.url ?? "no image"}</span>;
}

function marks(
  drawn: readonly (readonly [string, readonly Computer[]])[],
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {drawn.map(([name, computers]) => (
        <Mark
          key={name}
          name={name}
          hosts={computers.map((asked) => asked.client)}
        />
      ))}
    </QueryClientProvider>
  );
}

/** One read of the sheet under the hash its computer's list gives it. */
function ReadUnder(props: {
  readonly listedAs: string;
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const read = useSpriteSheetReadQuery(
    props.client,
    { ...QUESTION, listedAs: props.listedAs },
    true,
  );
  return (
    <span data-testid="read">
      {read.isFetching ? "reading" : (read.data?.outcome ?? "waiting")}
    </span>
  );
}

function readUnder(listedAs: string, asked: Computer): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <ReadUnder listedAs={listedAs} client={asked.client} />
    </QueryClientProvider>
  );
}

/** Another device removes the sheet, and the list is read again. */
async function removedElsewhere(asked: Computer): Promise<void> {
  asked.image = { outcome: "not_found" };
  asked.listed = null;
  await wait(LIST_POLL_MS);
}

/** Another device adds the same image back, and the list is read again. */
async function addedBackElsewhere(asked: Computer): Promise<void> {
  asked.image = sheetOf("first", FIRST);
  asked.listed = FIRST;
  await wait(LIST_POLL_MS);
}

function drawn(name: string): string {
  return screen.getByTestId(name).textContent;
}

async function draws(name: string, text: string): Promise<void> {
  await vi.waitFor(() => expect(drawn(name)).toBe(text));
}

/** The app closed and opened again: nothing in memory, the kept copies left. */
function restart(): void {
  cleanup();
  clearSpriteSheetImages();
  queryClient.clear();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  made = 0;
  URL.createObjectURL = () => `blob:sheet/${++made}`;
  URL.revokeObjectURL = () => undefined;
  installTranscriptImageBytesBackend(createMemoryTranscriptImageBytesBackend());
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signIn?.dispose();
  signIn = null;
  bound.binding = null;
  clearSpriteSheetImages();
  installTranscriptImageBytesBackend(null);
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("which computer a mark's sheet is read from", () => {
  it("takes the first computer's image and asks no other, once for every mark drawing it", async () => {
    const own = computer("own", false, sheetOf("own", FIRST));
    const other = computer("other", false, sheetOf("other", SECOND));

    render(
      marks([
        ["one", [own, other]],
        ["two", [own, other]],
      ]),
    );

    await draws("one", "blob:sheet/1");
    expect(drawn("two")).toBe("blob:sheet/1");
    expect(own.imagesRead).toEqual([QUESTION]);
    expect(other.imagesRead).toEqual([]);
  });

  it.each([
    ["serves no copy", { outcome: "not_served" } as const],
    ["does not answer", null],
  ])(
    "asks the next computer only after the first %s",
    async (_title, firstAnswer) => {
      const own = computer("own", false, firstAnswer);
      const serving = computer("serving", false, { outcome: "not_served" });
      const local = computer("local", false, sheetOf("local", FIRST));

      render(marks([["mark", [own, serving, local]]]));

      await draws("mark", "blob:sheet/1");
      expect(own.imagesRead).toEqual([QUESTION]);
      expect(serving.imagesRead).toEqual([QUESTION]);
      expect(local.imagesRead).toEqual([QUESTION]);
    },
  );

  it("does not ask the next computer while the first has not answered", async () => {
    let answer: (image: ReadAnswer) => void = () => undefined;
    const slow = computer(
      "slow",
      false,
      new Promise<ReadAnswer>((resolve) => {
        answer = resolve;
      }),
    );
    const own = computer("own", false, sheetOf("own", FIRST));

    render(marks([["mark", [slow, own]]]));
    await vi.waitFor(() => expect(slow.imagesRead).toEqual([QUESTION]));
    // Past any time the next computer would have been asked in.
    await wait(LIST_POLL_MS);
    expect(own.imagesRead).toEqual([]);

    answer({ outcome: "not_served" });
    await draws("mark", "blob:sheet/1");
    expect(own.imagesRead).toEqual([QUESTION]);
  });

  it("stops at a computer that says there is no such sheet", async () => {
    const own = computer("own", false, { outcome: "not_found" });
    const other = computer("other", false, sheetOf("other", SECOND));

    render(marks([["mark", [own, other]]]));

    await vi.waitFor(() => expect(own.imagesRead).toEqual([QUESTION]));
    await wait(LIST_POLL_MS);
    expect(drawn("mark")).toBe("no image");
    expect(other.imagesRead).toEqual([]);
  });

  it("asks a computer that comes first later, and keeps its answer", async () => {
    const fallback = computer("fallback", false, sheetOf("fallback", FIRST));
    const own = computer("own", false, sheetOf("own", SECOND));
    const view = render(marks([["mark", [fallback]]]));
    await draws("mark", "blob:sheet/1");

    view.rerender(marks([["mark", [own, fallback]]]));
    await draws("mark", "blob:sheet/2");

    view.rerender(marks([["mark", [own, fallback]]]));
    await wait(LIST_POLL_MS);
    expect(own.imagesRead).toEqual([QUESTION]);
    expect(fallback.imagesRead).toEqual([QUESTION]);
  });

  it("reads the computer left again when the one whose image is drawn stops being asked", async () => {
    const fallback = computer("fallback", false, sheetOf("fallback", FIRST));
    const own = computer("own", false, sheetOf("own", SECOND));
    const view = render(marks([["mark", [fallback]]]));
    await draws("mark", "blob:sheet/1");
    view.rerender(marks([["mark", [own, fallback]]]));
    await draws("mark", "blob:sheet/2");

    view.rerender(marks([["mark", [fallback]]]));

    await draws("mark", "blob:sheet/3");
    expect(fallback.imagesRead).toEqual([QUESTION, QUESTION]);
  });
});

describe("an image read under the hash a computer lists", () => {
  it.each([
    { image: "of that hash", sha256: FIRST, reads: 1 },
    { image: "of another hash", sha256: SECOND, reads: 2 },
  ])(
    "is read $reads time(s) across two mounts when the answer is $image",
    async ({ sha256, reads }) => {
      const own = computer("own", false, sheetOf("own", sha256));
      render(readUnder(FIRST, own));
      await draws("read", "read");

      cleanup();
      render(readUnder(FIRST, own));
      await draws("read", "read");
      await wait(LIST_POLL_MS);

      expect(own.imagesRead).toHaveLength(reads);
    },
  );
});

describe("two computers that hold different copies of one sheet", () => {
  it("stop taking the image from each other after one more read", async () => {
    const one = computer("one", true, sheetOf("first", FIRST));
    const two = computer("two", true, sheetOf("second", SECOND));
    // Answers in the same millisecond would look like one answer.
    one.readTakesMs = 100;
    two.readTakesMs = 100;
    const reads = (): number => one.imagesRead.length + two.imagesRead.length;

    render(
      marks([
        ["one", [one]],
        ["two", [two]],
      ]),
    );
    await vi.waitFor(() => expect(reads()).toBeGreaterThanOrEqual(2));
    await wait(LIST_POLL_MS);
    const settled = reads();
    await wait(LIST_POLL_MS * 3);

    expect(reads()).toBe(settled);
    expect(settled).toBeLessThanOrEqual(4);
  });
});

describe("three computers that hold different copies of one sheet", () => {
  it("read again at most once for each other copy that displaced theirs", async () => {
    const one = computer("one", true, sheetOf("first", FIRST));
    const two = computer("two", true, sheetOf("second", SECOND));
    const three = computer("three", true, sheetOf("third", THIRD));
    one.readTakesMs = 100;
    two.readTakesMs = 100;
    three.readTakesMs = 100;
    const reads = (): number =>
      one.imagesRead.length + two.imagesRead.length + three.imagesRead.length;

    render(
      marks([
        ["one", [one]],
        ["two", [two]],
        ["three", [three]],
      ]),
    );
    await vi.waitFor(() => expect(reads()).toBeGreaterThanOrEqual(3));
    await wait(LIST_POLL_MS);
    const settled = reads();
    await wait(LIST_POLL_MS * 3);

    expect(reads()).toBe(settled);
    // Each computer's first read, and one for each of the two other copies.
    expect(settled).toBeLessThanOrEqual(9);
  });
});

describe("a computer that served no copy of a sheet it lists", () => {
  it("is asked again by a mark first drawn five minutes later", async () => {
    const own = computer("own", true, { outcome: "not_served" });
    own.listed = FIRST;
    const other = computer("other", false, sheetOf("other", SECOND));
    const view = render(marks([["one", [own, other]]]));
    await draws("one", "blob:sheet/1");

    own.image = sheetOf("own", FIRST);
    await wait(UNLISTED_READ_POLL_MS);
    expect(own.imagesRead).toEqual([QUESTION]);
    view.rerender(
      marks([
        ["one", [own, other]],
        ["two", [own, other]],
      ]),
    );

    await draws("two", "blob:sheet/2");
    expect(drawn("one")).toBe("blob:sheet/2");
    expect(own.imagesRead).toEqual([QUESTION, QUESTION]);
  });
});

describe("the copy of a sheet kept on the device", () => {
  it("is drawn with no computer to ask, and replaced when a computer's image differs", async () => {
    const first = computer("own", false, sheetOf("first", FIRST));
    render(marks([["mark", [first]]]));
    await draws("mark", "blob:sheet/1");

    restart();
    render(marks([["mark", []]]));
    await draws("mark", "blob:sheet/2");

    restart();
    const changed = computer("own", false, sheetOf("second", SECOND));
    render(marks([["mark", [changed]]]));
    await draws("mark", "blob:sheet/4");
    expect(changed.imagesRead).toEqual([QUESTION]);
  });

  it("is drawn without reading the image again while a computer lists the hash it has", async () => {
    const first = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [first]]]));
    await draws("mark", "blob:sheet/1");

    restart();
    // The digest the kept copy is checked by is the one the computer lists.
    const digest = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode("first"),
        ),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const again = computer("own", true, sheetOf("first", digest));
    render(marks([["mark", [again]]]));

    await draws("mark", "blob:sheet/2");
    await vi.waitFor(() => expect(again.listReads()).toBe(1));
    await wait(LIST_POLL_MS);
    expect(again.imagesRead).toEqual([]);
  });

  it("is kept while no computer answers, and forgotten once one says the sheet is gone", async () => {
    const own = computer("own", false, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");

    restart();
    const silent = computer("own", false, { outcome: "not_served" });
    const failing = computer("other", false, null);
    render(marks([["mark", [silent, failing]]]));
    await draws("mark", "blob:sheet/2");
    await vi.waitFor(() => expect(failing.imagesRead).toEqual([QUESTION]));
    expect(drawn("mark")).toBe("blob:sheet/2");

    restart();
    const gone = computer("own", false, { outcome: "not_found" });
    render(marks([["mark", [gone]]]));
    await vi.waitFor(() => expect(gone.imagesRead).toEqual([QUESTION]));
    await draws("mark", "no image");

    restart();
    render(marks([["mark", []]]));
    await wait(LIST_POLL_MS);
    expect(drawn("mark")).toBe("no image");
  });
});

describe("a mark left drawn while its sheet changes elsewhere", () => {
  it("reads the image again only when the hash its computer lists moves", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");
    expect(own.imagesRead).toEqual([QUESTION]);

    await wait(LIST_POLL_MS);
    await wait(LIST_POLL_MS);
    expect(own.listReads()).toBe(3);
    expect(own.imagesRead).toEqual([QUESTION]);

    // Another device replaces the sheet.
    own.image = sheetOf("second", SECOND);
    own.listed = SECOND;
    await wait(LIST_POLL_MS);

    await draws("mark", "blob:sheet/2");
    expect(own.imagesRead).toEqual([QUESTION, QUESTION]);
  });

  it("stops drawing a sheet its computer no longer lists, and forgets the kept copy", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");

    // Another device removes the sheet.
    own.image = { outcome: "not_found" };
    own.listed = null;
    await wait(LIST_POLL_MS);
    await draws("mark", "no image");

    restart();
    render(marks([["mark", []]]));
    await wait(LIST_POLL_MS);
    expect(drawn("mark")).toBe("no image");
  });

  it("draws a sheet again that was removed and then added back unchanged", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");
    own.image = { outcome: "not_found" };
    own.listed = null;
    await wait(LIST_POLL_MS);
    await draws("mark", "no image");

    own.image = sheetOf("first", FIRST);
    own.listed = FIRST;
    await wait(LIST_POLL_MS);

    await draws("mark", "blob:sheet/2");
  });

  it("drops the image and the kept copy again when a sheet added back is removed once more", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");
    await vi.waitFor(async () =>
      expect(await readTranscriptImageBytes(KEPT_COPY_KEY)).not.toBeNull(),
    );

    await removedElsewhere(own);
    await draws("mark", "no image");
    await vi.waitFor(async () =>
      expect(await readTranscriptImageBytes(KEPT_COPY_KEY)).toBeNull(),
    );

    await addedBackElsewhere(own);
    await draws("mark", "blob:sheet/2");
    await vi.waitFor(async () =>
      expect(await readTranscriptImageBytes(KEPT_COPY_KEY)).not.toBeNull(),
    );

    await removedElsewhere(own);
    await draws("mark", "no image");
    await vi.waitFor(() =>
      expect(readHeldSpriteSheet(ENVIRONMENT_ID, SHEET).image).toBeNull(),
    );
    await vi.waitFor(async () =>
      expect(await readTranscriptImageBytes(KEPT_COPY_KEY)).toBeNull(),
    );
  });

  it("draws a sheet again that was removed and added back unchanged twice", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");

    await removedElsewhere(own);
    await draws("mark", "no image");
    await addedBackElsewhere(own);
    await draws("mark", "blob:sheet/2");

    await removedElsewhere(own);
    await draws("mark", "no image");
    await addedBackElsewhere(own);

    await vi.waitFor(() => expect(drawn("mark")).toMatch(/^blob:sheet\//));
  });

  it("does not ask while the window is not attended", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");

    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    // The read already timed while the window was attended still goes out.
    await wait(LIST_POLL_MS);
    const asked = own.listReads();
    await wait(LIST_POLL_MS * 3);

    expect(own.listReads()).toBe(asked);
    expect(asked).toBeLessThanOrEqual(2);
  });

  it("asks a computer with no list of sheets for the image again every five minutes", async () => {
    const own = computer("own", false, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");

    own.image = sheetOf("second", SECOND);
    await wait(UNLISTED_READ_POLL_MS - 1_000);
    expect(own.imagesRead).toEqual([QUESTION]);

    await wait(1_000);
    await draws("mark", "blob:sheet/2");
    expect(own.imagesRead).toEqual([QUESTION, QUESTION]);
  });

  it("asks again at once when this device has changed a sheet", async () => {
    const own = computer("own", false, sheetOf("first", FIRST));
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");

    own.image = sheetOf("second", SECOND);
    await act(() => invalidateSpriteSheetReads(queryClient));

    await draws("mark", "blob:sheet/2");
    expect(own.imagesRead).toEqual([QUESTION, QUESTION]);
  });
});

describe("a sheet that changed and changed back between two lists", () => {
  it("reads the image of the listed hash after another hash's image was answered under it", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    own.image = sheetOf("second", SECOND);
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");
    expect(readHeldSpriteSheet(ENVIRONMENT_ID, SHEET).image?.sha256).toBe(
      SECOND,
    );

    own.image = sheetOf("first", FIRST);
    await wait(LIST_POLL_MS);

    await draws("mark", "blob:sheet/2");
    expect(readHeldSpriteSheet(ENVIRONMENT_ID, SHEET).image?.sha256).toBe(
      FIRST,
    );
    expect(own.imagesRead).toEqual([QUESTION, QUESTION]);
  });

  it("reads the image again after the listed sheet was answered as gone", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    own.image = { outcome: "not_found" };
    render(marks([["mark", [own]]]));
    await vi.waitFor(() => expect(own.imagesRead).toEqual([QUESTION]));
    expect(drawn("mark")).toBe("no image");

    own.image = sheetOf("first", FIRST);
    await wait(LIST_POLL_MS);

    await draws("mark", "blob:sheet/1");
    expect(readHeldSpriteSheet(ENVIRONMENT_ID, SHEET).image?.sha256).toBe(
      FIRST,
    );
    expect(own.imagesRead).toEqual([QUESTION, QUESTION]);
  });

  it("reads once for each list answer the image contradicts, and not once they agree", async () => {
    const own = computer("own", true, sheetOf("first", FIRST));
    own.image = sheetOf("second", SECOND);
    render(marks([["mark", [own]]]));
    await draws("mark", "blob:sheet/1");
    expect(own.listReads()).toBe(1);
    expect(own.imagesRead).toHaveLength(1);

    await wait(LIST_POLL_MS);
    await wait(LIST_POLL_MS);
    await wait(LIST_POLL_MS);
    expect(own.listReads()).toBe(4);
    expect(own.imagesRead).toHaveLength(4);

    own.image = sheetOf("first", FIRST);
    await wait(LIST_POLL_MS);
    await draws("mark", "blob:sheet/2");
    expect(own.imagesRead).toHaveLength(5);

    await wait(LIST_POLL_MS);
    await wait(LIST_POLL_MS);
    await wait(LIST_POLL_MS);
    expect(own.listReads()).toBe(8);
    expect(own.imagesRead).toHaveLength(5);
  });
});
