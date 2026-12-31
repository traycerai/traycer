import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

// The viewer's input channel is a DataChannel that carries at most 4 KiB a
// frame (a larger one reaches the host sooner on the socket), and never more
// than the negotiated `maxMessageSize`: neither phone's engine throws on a
// send over it, they accept it and then close the channel. The app's adapter
// (`createBrowserMediaPeer`) throws instead, which `sendInput` turns into
// `false` so the frame goes on the socket. The page is
// `src/__tests__/browser/data-channel-message-size.ts`.

const CHANNEL_FRAME_MAX_BYTES = 4096;

test.describe("a frame on the app's input channel", () => {
  async function openChannel(
    page: Page,
    engine: string,
    maxMessageSizeCap: number | null,
  ): Promise<number> {
    const query =
      maxMessageSizeCap === null
        ? `engine=${engine}`
        : `engine=${engine}&maxMessageSize=${String(maxMessageSizeCap)}`;
    await page.goto(`${fixture("data-channel-message-size")}?${query}`);
    const maxMessageSize = await page.evaluate(() => {
      const probe = window.__dataChannelMessageSize;
      if (probe === undefined) throw new Error("fixture did not load");
      return probe.open();
    });
    if (maxMessageSizeCap === null) {
      expect(maxMessageSize).toBeGreaterThan(CHANNEL_FRAME_MAX_BYTES);
    } else {
      expect(maxMessageSize).toBe(maxMessageSizeCap);
      expect(maxMessageSize).toBeLessThan(CHANNEL_FRAME_MAX_BYTES);
    }
    return maxMessageSize;
  }

  function send(
    page: Page,
    euros: number,
    ascii: number,
  ): Promise<string | null | undefined> {
    return page.evaluate(
      ([e, a]) => window.__dataChannelMessageSize?.send(e, a),
      [euros, ascii],
    );
  }

  async function expectBothEndsOpen(page: Page): Promise<void> {
    await nextFrames(page, 1);
    expect(
      await page.evaluate(() => window.__dataChannelMessageSize?.adapterOpen()),
    ).toBe(true);
    expect(
      await page.evaluate(() =>
        window.__dataChannelMessageSize?.offererState(),
      ),
    ).toBe("open");
  }

  test("carries exactly 4096 bytes and refuses one more, leaving the channel open", async ({
    page,
  }) => {
    await openChannel(page, "native", null);

    expect(await send(page, 0, CHANNEL_FRAME_MAX_BYTES)).toBeNull();
    expect(await send(page, 0, CHANNEL_FRAME_MAX_BYTES + 1)).toBe("TypeError");

    await expectBothEndsOpen(page);
  });

  test("counts a three-byte character as three bytes at the 4096 boundary", async ({
    page,
  }) => {
    await openChannel(page, "native", null);
    const euros = Math.floor(CHANNEL_FRAME_MAX_BYTES / 3);
    const rest = CHANNEL_FRAME_MAX_BYTES - euros * 3;
    expect(euros + rest).toBeLessThan(CHANNEL_FRAME_MAX_BYTES);

    expect(await send(page, euros, rest)).toBeNull();
    expect(await send(page, euros, rest + 1)).toBe("TypeError");

    await expectBothEndsOpen(page);
  });

  test("refuses a send over maxMessageSize and keeps both ends open on an engine that accepts it and then closes the channel", async ({
    page,
  }) => {
    const limit = await openChannel(page, "lenient", null);

    expect(await send(page, 0, limit + 1)).toBe("TypeError");

    await expectBothEndsOpen(page);
  });

  test("enforces a negotiated maxMessageSize below 4096 and keeps both ends open on a lenient engine", async ({
    page,
  }) => {
    const negotiatedLimit = 1024;
    const limit = await openChannel(page, "lenient", negotiatedLimit);

    expect(await send(page, 0, limit)).toBeNull();
    expect(await send(page, 0, limit + 1)).toBe("TypeError");

    await expectBothEndsOpen(page);
  });
});
