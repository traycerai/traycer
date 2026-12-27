import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

it.each(["late window", "restart"])(
  "keeps a pending word across a %s",
  async (when) => {
    const {
      main,
      restart,
      openThird,
      one,
      two,
      connect,
      saved,
      saveOneUnanswered,
    } = await openTwoWindows(lines("hello world"));
    typeInWindow(one, lines("hello world local"));
    const finish = await saveOneUnanswered();
    const typed = lines("hello world locally");
    typeInWindow(two, typed);
    await main.flush();
    try {
      const { main: next, renderer: three } =
        when === "restart"
          ? await restart()
          : { main, renderer: await openThird() };
      expect(shownIn(three)).toEqual(typed);
      const third = await connect(three);
      await third.session.refresh();
      await third.session.flush(null);
      await next.flush();
      expect(shownIn(three)).toEqual(typed);
      expect(
        await readFile(
          join(next.directory, "composer-drafts-by-task.json"),
          "utf8",
        ),
      ).not.toContain("desktopEditStart");
    } finally {
      await finish();
    }
    expect(saved()).toEqual([typed]);
  },
);

it("starts the next edit on the visible text even when its writer also continued a word", async () => {
  const { main, one, two, saveOneUnanswered, saveTwo, saved } =
    await openTwoWindows(null);
  typeInWindow(two, lines("hello"));
  await main.flush();
  typeInWindow(one, lines("helloworld"));
  const finish = await saveOneUnanswered();
  const typed = lines("helloworldagain");
  try {
    expect(shownIn(two)).toEqual(lines("helloworld"));
    typeInWindow(two, typed);
    await saveTwo();
  } finally {
    await finish();
  }
  expect(saved()).toEqual([typed]);
  expect(shownIn(one)).toEqual(typed);
  expect(shownIn(two)).toEqual(typed);
});

it("opens and saves the existing desktop row format when the typing start and base coincide", async () => {
  const { main, one, restart, connect, saved } = await openTwoWindows(
    lines("hello world"),
  );
  const typed = lines("hello world locally");
  typeInWindow(one, typed);
  await main.flush();
  const file = await readFile(
    join(main.directory, "composer-drafts-by-task.json"),
    "utf8",
  );
  expect(file).toContain("desktopEditBase");
  expect(file).not.toContain("desktopEditStart");
  const { renderer: three } = await restart();
  expect(shownIn(three)).toEqual(typed);
  const third = await connect(three);
  await third.session.flush(null);
  expect(saved()).toEqual([typed]);
});
