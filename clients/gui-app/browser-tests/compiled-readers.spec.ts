import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __compiledReaders: {
      requests: () => number;
      theme: () => {
        seed: unknown;
        expected: string;
        current: unknown;
        original: boolean;
      };
    };
  }
}

const url = fixture("compiled-readers");

for (const first of ["Install preferences", "Hold saved route"]) {
  test(`a pending restore offers New task after ${first} arrives first`, async ({
    page,
  }) => {
    await page.goto(url + "?route");
    await expect(page.locator("section > div")).toBeVisible();
    const start = page.getByRole("button", { name: "New task" });
    await page.getByText(first).click();
    await expect(start).toHaveCount(0);
    await page
      .getByText(
        first === "Install preferences"
          ? "Hold saved route"
          : "Install preferences",
      )
      .click();
    await expect(start).toBeVisible();
  });
}

test("connector reads use the new sign-in even for the same account", async ({
  page,
}) => {
  await page.goto(url + "?settings");
  const access = page.locator("output");
  await expect(access).toHaveText("1/1");
  await page.getByText("Replace client").click();
  await page.getByText("Sign back in").click();
  await expect(access).toHaveText("2/1");
  await page.getByText("Refresh").click();
  await expect(access).toHaveText("2/2");
  await page.getByText("Change account").click();
  await expect(access).toHaveText("signed out");
});

for (const [pageName, state] of [
  ["catalog", "answered"],
  ["error", "failed"],
] as const) {
  test(`the move catalog is ${state} after one immediate read`, async ({
    page,
  }) => {
    await page.goto(url + "?" + pageName);
    await expect(page.locator("output")).toHaveText(state);
    expect(await page.evaluate(() => window.__compiledReaders.requests())).toBe(
      1,
    );
  });
}

test("a read that goes idle before answering needs one fresh catalog", async ({
  page,
}) => {
  await page.goto(url + "?pending");
  await expect(page.locator("output")).toHaveText("pending");
  expect(await page.evaluate(() => window.__compiledReaders.requests())).toBe(
    0,
  );
  await page.getByText("Finish old read").click();
  await expect(page.locator("output")).toHaveText("answered");
  expect(await page.evaluate(() => window.__compiledReaders.requests())).toBe(
    1,
  );
});
test("a paused catalog offers recovery without starting a second read", async ({
  page,
}) => {
  await page.goto(url + "?paused");
  await expect(page.locator("output")).toHaveText("failed");
  expect(await page.evaluate(() => window.__compiledReaders.requests())).toBe(
    0,
  );
});

for (const openFirst of [true, false]) {
  test(`a second dark theme reaches the ${openFirst ? "running" : "new"} diff pool`, async ({
    page,
  }) => {
    await page.goto(url + "?diff");
    const read = () => page.evaluate(() => window.__compiledReaders.theme());
    const open = page.getByText("Open diff");
    await expect(open).toBeVisible();
    const first = (await read()).expected;
    if (openFirst) await open.click();
    await page.getByText("Change palette").click();
    const second = (await read()).expected;
    expect(second).not.toBe(first);
    if (!openFirst) await open.click();
    expect((await read()).seed).toBe(openFirst ? first : second);
    await expect.poll(async () => (await read()).current).toBe(second);
    await page.getByText("Cancel theme").click();
    await expect.poll(async () => (await read()).current).toBe("pierre-dark");
    expect((await read()).original).toBe(true);
  });
}

for (const name of ["xterm", "creation hint"]) {
  test(`a dark palette edit reaches the mounted terminal's ${name}`, async ({
    page,
  }) => {
    await page.goto(url + "?diff");
    const colors = page.getByLabel(name, { exact: true });
    await expect(colors).toHaveCSS("color", "rgb(18, 52, 86)");
    await expect(colors).toHaveCSS("background-color", "rgb(17, 34, 51)");
    await page.getByText("Change palette").click();
    await expect(colors).toHaveCSS("color", "rgb(171, 205, 239)");
    await expect(colors).toHaveCSS("background-color", "rgb(18, 52, 86)");
  });
}
