import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  for (const mode of ["line", "restored"]) {
    for (const distance of [100, 1]) {
      test(`${mode} shows a pending post across ${String(distance)} messages at ${String(viewport.width)}`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.goto(
          fixture("courier-old-chat-eye") +
            `?history=new&long=1&ahead=20&activity=${mode}&distance=${String(distance)}`,
        );
        const tab = mode === "restored";
        const header = page.getByTestId("outside-fold").first();
        if (!tab) {
          const list = page.getByTestId("chat-messages-scroll");
          await expect(
            page.getByText("Later 99", { exact: true }),
          ).toBeInViewport();
          await list.hover();
          await page.mouse.wheel(0, -32000);
          await expect(header).toBeInViewport();
          await expect(header).toContainText("1 message");
        } else {
          await expect(page.getByText("All 1", { exact: true })).toBeVisible();
        }
        const target = tab
          ? page.getByRole("button", { name: /Priya Shah/ })
          : header;
        await expect(target).toBeInViewport();
        await expect
          .poll(() => page.evaluate(() => window.__eyeProbe?.gapPending()))
          .toBe(true);
        await page.evaluate(() => window.__eyeProbe?.sendGap());
        await expect(target).toContainText(/in progress/i);
        await expect(target).toBeInViewport();
      });
    }
  }
}
