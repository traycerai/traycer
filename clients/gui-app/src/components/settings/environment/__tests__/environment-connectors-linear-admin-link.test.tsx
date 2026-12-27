import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_ASKED_MINE,
  LINEAR_LINK_LATER,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  INSTALL,
  prepareLinearPage,
  rowSays,
  type LinearPage,
  type Viewer,
} from "./environment-connectors-linear-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  personalPoolSource,
  poolSource,
  recordAppLoggerCalls,
} from "./team-configuration-test-support";
import {
  connectorNamed,
  isTile,
  rowButton,
} from "./connector-list-test-support";

const ADDRESS = "https://app.example.test/linear-admin/made-up-secret-token";
const COPY_FAILED = "Couldn't copy the link. Try again.";
const BOTS_NEED = "Bots need a Linear admin · Acme";
const NEEDS = "Needs a Linear admin · Acme";
const WAITING = "Waiting for a Linear admin · Acme";
const SENT = {
  actionSnapshot: { tools: null, install: INSTALL },
} as const;

const clipboard = vi.fn<(text: string) => Promise<void>>();

class HeldItem {
  readonly data: Readonly<Record<string, Promise<Blob>>>;

  constructor(data: Readonly<Record<string, Promise<Blob>>>) {
    this.data = data;
  }
}

function textOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("The blob read as no text."));
    };
    reader.readAsText(blob);
  });
}

function answerClipboard(answer: () => Promise<void>): void {
  // Without it the text is written once it has arrived.
  vi.stubGlobal("ClipboardItem", undefined);
  clipboard.mockReset().mockImplementation(answer);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboard },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

/** The row drawn with the app's stale time, so only a re-read moves it. */
async function mountWaitingRow(
  viewer: Viewer,
  state: LinearState,
  line: string,
) {
  const mounted = prepareLinearPage(viewer, {
    state,
    bots: [],
  });
  const { queryClient, Wrapper } = mounted.harness;
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, staleTime: 60_000 },
  });
  const source =
    viewer === "personal" ? personalPoolSource() : poolSource("editor");
  const view = render(
    <ConfigurationSourceContext value={source}>
      {mounted.page}
    </ConfigurationSourceContext>,
    { wrapper: Wrapper },
  );
  await rowSays(line);
  await settled(mounted.harness);
  const loseTheRight = () =>
    view.rerender(
      <ConfigurationSourceContext value={poolSource("viewer")}>
        {mounted.page}
      </ConfigurationSourceContext>,
    );
  return {
    ...mounted,
    start: mounted.harness.cloudRequests.length,
    loseTheRight,
  };
}

function linkPath({ environmentPath }: LinearPage): string {
  return `${environmentPath}/connectors/linear/admin-link`;
}

/** The server makes a link, and the row it reads out next is waiting. */
function serveLink(mounted: LinearPage): void {
  mounted.harness.cloudResponses.set(`POST ${linkPath(mounted)}`, () => {
    mounted.world.state = LINEAR_ASKED_MINE;
    return {
      status: 200,
      text: JSON.stringify({ url: ADDRESS, expiresAt: LINEAR_LINK_LATER }),
    };
  });
}

function button(name: string): HTMLElement {
  const found = rowButton(connectorNamed("Linear"), name);
  if (found === undefined) throw new Error(`The row has no ${name}.`);
  return found;
}

function pressTwice(name: string): void {
  const target = button(name);
  // Both before the row draws again.
  act(() => {
    fireEvent.click(target);
    fireEvent.click(target);
  });
}

/** Everything the app keeps or writes down that could hold the address. */
function kept({ harness }: LinearPage): string {
  return JSON.stringify([
    harness.queryClient
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state]),
    harness.queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);
}

describe("Copy link for an admin", () => {
  it("drops a late link after a newer read sees the wait cancelled", async () => {
    answerClipboard(() => Promise.resolve());
    const mounted = await mountWaitingRow("team", LINEAR_ASKED_MINE, WAITING);
    const sent = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    mounted.harness.cloudResponses.set(
      `POST ${linkPath(mounted)}`,
      async () => {
        sent.resolve();
        await gate.promise;
        return {
          status: 200,
          text: JSON.stringify({ url: ADDRESS, expiresAt: LINEAR_LINK_LATER }),
        };
      },
    );
    fireEvent.click(button("Copy link again"));
    await sent.promise;
    mounted.world.state = LINEAR_ADMIN_NEEDED;
    await act(() =>
      mounted.harness.queryClient.refetchQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );
    await rowSays(NEEDS);
    act(() => gate.resolve());
    await settled(mounted.harness);
    expect(clipboard).not.toHaveBeenCalled();
    expect(await screen.findByText(COPY_FAILED)).toBeTruthy();
  });

  it("asks once for two presses, copies the answer's address and keeps it nowhere", async () => {
    answerClipboard(() => Promise.resolve());
    const logged = recordAppLoggerCalls();
    const mounted = await mountWaitingRow("team", LINEAR_ADMIN_NEEDED, NEEDS);
    serveLink(mounted);

    pressTwice("Copy link for an admin");

    await rowSays(WAITING);
    await settled(mounted.harness);
    expect(button("Copied")).toBeTruthy();
    expect(clipboard.mock.calls).toEqual([[ADDRESS]]);
    expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([
      { method: "POST", path: linkPath(mounted), body: SENT },
    ]);
    expect(
      mounted.harness.queryClient.getMutationCache().getAll(),
    ).not.toHaveLength(0);
    expect(kept(mounted)).not.toContain("made-up-secret-token");
    expect(logged()).not.toContain("made-up-secret-token");
  });

  it("starts the clipboard write in the press, and fills it with the answer", async () => {
    const written: HeldItem[] = [];
    const write = vi.fn(async (items: readonly HeldItem[]) => {
      written.push(...items);
      await items[0].data["text/plain"];
    });
    vi.stubGlobal("ClipboardItem", HeldItem);
    clipboard.mockReset();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write, writeText: clipboard },
    });
    const mounted = await mountWaitingRow("team", LINEAR_ADMIN_NEEDED, NEEDS);
    const answered = Promise.withResolvers<void>();
    mounted.harness.cloudResponses.set(
      `POST ${linkPath(mounted)}`,
      async () => {
        await answered.promise;
        mounted.world.state = LINEAR_ASKED_MINE;
        return {
          status: 200,
          text: JSON.stringify({
            url: ADDRESS,
            expiresAt: LINEAR_LINK_LATER,
          }),
        };
      },
    );

    fireEvent.click(button("Copy link for an admin"));

    // The server has not answered: only a write begun here keeps the press.
    expect(write).toHaveBeenCalledTimes(1);

    answered.resolve();

    await rowSays(WAITING);
    await settled(mounted.harness);
    expect(await textOf(await written[0].data["text/plain"])).toBe(ADDRESS);
    expect(button("Copied")).toBeTruthy();
    expect(clipboard).not.toHaveBeenCalled();
  });

  it.each([
    {
      failing: "the server refuses",
      status: 409,
      clipboardAnswer: () => Promise.resolve(),
    },
    {
      failing: "the clipboard refuses",
      status: 200,
      clipboardAnswer: () => Promise.reject(new Error("denied")),
    },
  ])(
    "says so and can be pressed again when $failing",
    async ({ status, clipboardAnswer }) => {
      answerClipboard(clipboardAnswer);
      const logged = recordAppLoggerCalls();
      const mounted = await mountWaitingRow("team", LINEAR_ADMIN_NEEDED, NEEDS);
      mounted.harness.cloudResponses.set(`POST ${linkPath(mounted)}`, () => ({
        status,
        text: JSON.stringify(
          status === 200
            ? { url: ADDRESS, expiresAt: LINEAR_LINK_LATER }
            : { code: "revision_conflict" },
        ),
      }));

      fireEvent.click(button("Copy link for an admin"));

      expect(await screen.findByText(COPY_FAILED)).toBeTruthy();
      await settled(mounted.harness);
      // A refused write reads the services again before the row acts again.
      await rowSays(NEEDS);
      expect(button("Copy link for an admin").matches(":disabled")).toBe(false);
      fireEvent.click(button("Copy link for an admin"));
      await vi.waitFor(() =>
        expect(authnWritesSince(mounted.harness, mounted.start)).toHaveLength(
          2,
        ),
      );
      await settled(mounted.harness);
      expect(kept(mounted)).not.toContain("made-up-secret-token");
      expect(logged()).not.toContain("made-up-secret-token");
    },
  );
});

describe("Cancel on a row that waits for an admin", () => {
  it.each([
    { viewer: "personal", link: "a", after: LINEAR_ADMIN_NEEDED },
    { viewer: "team", link: "a", after: LINEAR_ADMIN_NEEDED },
    { viewer: "team", link: "no", after: null },
  ] as const)(
    "sends one DELETE and shows what the server says next: $viewer, $link link out",
    async ({ viewer, link, after }) => {
      const mounted =
        link === "a"
          ? await mountWaitingRow(viewer, LINEAR_ASKED_MINE, WAITING)
          : await mountWaitingRow(viewer, LINEAR_ADMIN_NEEDED, NEEDS);
      mounted.harness.cloudResponses.set(`DELETE ${linkPath(mounted)}`, () => {
        mounted.world.state = after;
        return { status: 200, text: JSON.stringify({ status: "ended" }) };
      });

      pressTwice("Cancel");

      if (after === null)
        await vi.waitFor(() =>
          expect(isTile(connectorNamed("Linear"))).toBe(true),
        );
      else await rowSays(viewer === "personal" ? BOTS_NEED : NEEDS);
      await settled(mounted.harness);
      expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([
        { method: "DELETE", path: linkPath(mounted), body: SENT },
      ]);
    },
  );

  it("says so when the server refuses", async () => {
    const mounted = await mountWaitingRow("team", LINEAR_ASKED_MINE, WAITING);
    mounted.harness.cloudResponses.set(`DELETE ${linkPath(mounted)}`, () => ({
      status: 409,
      text: JSON.stringify({ code: "revision_conflict" }),
    }));

    fireEvent.click(button("Cancel"));

    expect(await screen.findByText("Couldn't cancel")).toBeTruthy();
  });
});

describe("a right to edit that is lost after the press", () => {
  it.each([
    { pressed: "Copy link again", method: "POST", failure: COPY_FAILED },
    { pressed: "Cancel", method: "DELETE", failure: "Couldn't cancel" },
  ])(
    "sends no $method for $pressed, and says it failed",
    async ({ pressed, failure }) => {
      answerClipboard(() => Promise.resolve());
      const mounted = await mountWaitingRow("team", LINEAR_ASKED_MINE, WAITING);
      serveLink(mounted);

      fireEvent.click(button(pressed));
      mounted.loseTheRight();

      expect(await screen.findByText(failure)).toBeTruthy();
      await settled(mounted.harness);
      expect(authnWritesSince(mounted.harness, mounted.start)).toEqual([]);
    },
  );
});
