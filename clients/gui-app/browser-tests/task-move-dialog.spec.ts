import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The task move dialog in dark at 1280 x 900, one state per test. Move stays
// disabled while a choice is left or a blocker stands, and the last answer
// enables it. Pictures, saved with the test's output path: <state>.png.

test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });

async function open(page: import("@playwright/test").Page, state: string) {
  await page.goto(`${fixture("task-move-dialog")}?state=${state}&theme=dark`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await nextFrames(page, 6);
  return dialog;
}

async function picture(
  page: import("@playwright/test").Page,
  testInfo: import("@playwright/test").TestInfo,
  name: string,
) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("answering the last choice enables Move", async ({ page }, testInfo) => {
  const dialog = await open(page, "choices");
  const move = dialog.getByTestId("task-move-start");
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveText(
    "2 choices left",
  );
  await expect(move).toBeDisabled();
  await picture(page, testInfo, "choices");

  // What does not fit scrolls inside the body, never under the footer.
  const body = dialog.getByTestId("task-move-overview");
  expect(
    await body.evaluate(
      (element) =>
        getComputedStyle(element).overflowY === "auto" &&
        element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(dialog.getByText(/This cannot be undone/)).toBeInViewport();

  await dialog
    .getByRole("radio", { name: /Move its last synced copy/ })
    .click();
  await expect(move).toBeDisabled();
  await dialog.getByRole("radio", { name: /Copy it to build-box-01/ }).click();
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveText("");
  await expect(move).toBeEnabled();
});

test("a shared agent over the size limit blocks the move", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "blocker");
  await expect(dialog.getByTestId("task-move-blocker")).toHaveText(
    "Bisect checkout-api deploys (214 MB): its history is too large to move. Delete it or make it private, then move.",
  );
  await expect(dialog.getByTestId("task-move-start")).toBeDisabled();
  await picture(page, testInfo, "blocker");
});

for (const state of ["checking", "clean", "change", "outdated", "limits"]) {
  test(`draws the ${state} state`, async ({ page }, testInfo) => {
    const dialog = await open(page, state);
    if (state === "clean") {
      await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
    }
    if (state === "checking") {
      await expect(dialog.getByTestId("task-move-checking")).toBeVisible();
    }
    if (state === "change") {
      await expect(dialog.getByTestId("task-move-crumb")).toHaveText(
        "Move to Acme Platform",
      );
    }
    if (state === "outdated") {
      await expect(dialog).toContainText("needs an update to take part");
    }
    if (state === "limits") {
      await expect(dialog).toContainText("Stays behind");
    } else {
      await expect(dialog).not.toContainText("Stays behind");
    }
    await picture(page, testInfo, state);
  });
}

// After the start, over a sample task: the moving dialog covers the task, a
// hidden one leaves a bar, and the move ends in "Moved to" or one line.
async function openTask(page: import("@playwright/test").Page, state: string) {
  await page.goto(`${fixture("task-move-dialog")}?state=${state}&theme=dark`);
  await nextFrames(page, 6);
}

test("the moving dialog says where each agent is", async ({
  page,
}, testInfo) => {
  await openTask(page, "moving");
  const dialog = page.getByRole("dialog", { name: "Moving to Acme Platform" });
  await expect(dialog).toContainText("Moving to Acme Platform");
  await expect(dialog.getByTestId("task-move-moved-count")).toHaveText(
    "2 of 5 agents",
  );
  await expect(dialog.getByTestId("task-move-agent-status")).toHaveText([
    "Moved",
    "Moved",
    "Finishing its turn",
    "Moving",
    "Waiting",
  ]);
  await expect(
    dialog.getByRole("button", { name: "Cancel move" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Hide" })).toBeVisible();
  await picture(page, testInfo, "moving");
});

test("after the owner changed the move only finishes", async ({
  page,
}, testInfo) => {
  await openTask(page, "finishing");
  const dialog = page.getByRole("dialog", { name: "Moving to Acme Platform" });
  await expect(dialog).toContainText("Finishing the move");
  await expect(dialog.getByTestId("task-move-cancel")).toHaveCount(0);
  await expect(dialog.getByTestId("task-move-moved-count")).toHaveText(
    "5 of 5 agents",
  );
  await picture(page, testInfo, "finishing");
});

test("a busy agent offers Stop now", async ({ page }, testInfo) => {
  await openTask(page, "stop");
  const dialog = page.getByRole("dialog", { name: "Moving to Acme Platform" });
  await expect(dialog.getByRole("button", { name: "Stop now" })).toHaveCount(1);
  await picture(page, testInfo, "stop");
});

test("a folder that failed asks what to do", async ({ page }, testInfo) => {
  await openTask(page, "problem");
  const dialog = page.getByRole("dialog", { name: "Moving to Acme Platform" });
  await expect(dialog.getByTestId("task-move-problem")).toHaveText(
    "acme/web could not be brought to build-box-01.",
  );
  await expect(
    dialog.getByRole("button", { name: "Move it without code" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
  await picture(page, testInfo, "problem");
});

test("a cancel puts everything back", async ({ page }, testInfo) => {
  await openTask(page, "undoing");
  const dialog = page.getByRole("dialog", { name: "Moving to Acme Platform" });
  await expect(dialog).toContainText("Putting everything back");
  await expect(dialog.getByTestId("task-move-cancel")).toBeDisabled();
  await picture(page, testInfo, "undoing");
});

test("a long undo says the person can use their other tasks", async ({
  page,
}, testInfo) => {
  await openTask(page, "undo-long");
  await expect(page.getByTestId("task-move-slow")).toHaveText(
    "This is taking longer than usual. You can use your other tasks; this one opens again when it is done.",
  );
  await picture(page, testInfo, "undo-long");
});

test("agents still being saved after two minutes are named with their computer", async ({
  page,
}, testInfo) => {
  await openTask(page, "stuck");
  await expect(page.getByTestId("task-move-slow").first()).toContainText(
    "from Anurag’s MacBook Pro. If that computer is off or offline, turn it on, or cancel.",
  );
  await picture(page, testInfo, "stuck");
});

test("a move whose agents all arrived but has not finished says so after two minutes", async ({
  page,
}, testInfo) => {
  await openTask(page, "finish-long");
  await expect(page.getByTestId("task-move-slow")).toHaveText(
    "Finishing is taking longer than usual. You can wait, or cancel the move.",
  );
  await picture(page, testInfo, "finish-long");
});

test("a folder not on GitHub is never called not a git repo", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "choices");
  await expect(dialog).toContainText(
    "latency-notes is not on GitHub. Should it come along?",
  );
  await expect(dialog).not.toContainText("not a git repo");
  await picture(page, testInfo, "not-on-github");
});

test("a hidden move leaves a bar over the read-only task", async ({
  page,
}, testInfo) => {
  await openTask(page, "hidden");
  await expect(page.getByTestId("task-move-hidden-bar")).toContainText(
    "Moving to Acme Platform · 2 of 5 agents",
  );
  await expect(page.getByRole("button", { name: "Show" })).toBeFocused();
  await picture(page, testInfo, "hidden");
});

test("a finished move says where it went", async ({ page }, testInfo) => {
  await openTask(page, "done");
  const dialog = page.getByRole("dialog", { name: "Moved to Acme Platform" });
  await expect(dialog).toContainText("Moved to Acme Platform");
  await expect(dialog).toContainText(
    "Acme Platform owns this task and pays for it from now on. 5 agents now run on build-box-01. acme/web moved without its code.",
  );
  await expect(dialog).not.toContainText("Lost access");
  await expect(page.getByTestId("sample-composer")).toContainText(
    "Ask anything",
  );
  await picture(page, testInfo, "done");
});

test("a finished move names the agents whose thread or issue it paused", async ({
  page,
}, testInfo) => {
  await openTask(page, "done-paused");
  const paused = page.getByTestId("task-move-paused");
  await expect(paused).toContainText(
    "The Slack threads for “Find the p99 regression” and “Bisect checkout-api deploys” are paused. Acme Platform has not connected that Slack workspace, or not that channel.",
  );
  await expect(paused).toContainText(
    "The Jira issue for “Write the incident summary” is paused. A Jira site connects to one owner at a time.",
  );
  await picture(page, testInfo, "done-paused");
});

test("a cancelled move says nothing changed", async ({ page }, testInfo) => {
  await openTask(page, "cancelled");
  await expect(
    page.getByText("Move cancelled. Everything is back as it was."),
  ).toBeVisible();
  await picture(page, testInfo, "cancelled");
});

test("a tab left on the old computer opens where the agent went", async ({
  page,
}, testInfo) => {
  await openTask(page, "stale");
  const banner = page.getByTestId("task-move-stale-banner");
  await expect(banner).toContainText(
    "This agent moved to build-box-01 with its task.",
  );
  await expect(
    banner.getByRole("button", { name: "Open on build-box-01" }),
  ).toBeVisible();
  await picture(page, testInfo, "stale");
});

test("a copy left on the old computer can be deleted from its tab", async ({
  page,
}, testInfo) => {
  await openTask(page, "stale-copy");
  const banner = page.getByTestId("task-move-stale-banner");
  await expect(banner).toContainText(
    "This agent moved to build-box-01 with its task.",
  );
  await expect(
    banner.getByRole("button", { name: "Delete old copy" }),
  ).toBeVisible();
  await picture(page, testInfo, "stale-copy");
});

test("the old copy's delete confirm says what it costs, and why a copy stayed", async ({
  page,
}, testInfo) => {
  await openTask(page, "stale-dialog");
  const dialog = page.getByRole("dialog", { name: "Delete the old copy?" });
  await expect(dialog).toContainText(
    "The agent keeps running on build-box-01. Anything on Anurag’s MacBook Pro that did not move with it is lost.",
  );
  await expect(
    dialog.getByRole("button", { name: "Delete copy" }),
  ).toBeVisible();
  await picture(page, testInfo, "dialog");

  await openTask(page, "stale-dialog-kept");
  await expect(
    page.getByText(
      "The copy on Anurag’s MacBook Pro is still in use. Try again in a minute.",
    ),
  ).toBeVisible();
  await picture(page, testInfo, "dialog-kept");
});

test("a copied folder says what stays behind, and the tick leaves it out", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "copied");
  await expect(dialog).toContainText(
    "From latency-notes: files .gitignore leaves out, git repositories inside it, empty folders, and files Anurag’s MacBook Pro can’t read.",
  );
  await expect(dialog.getByTestId("task-move-unpushed")).not.toContainText(
    "latency-notes",
  );
  await dialog.getByText(/^From latency-notes/).scrollIntoViewIfNeeded();
  await picture(page, testInfo, "copied");
});

test("a computer that still has an old copy says why and what to do", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "kept-copy");
  await expect(dialog.getByTestId("task-move-blocker")).toContainText(
    "build-box-01 still has an old copy of Bisect checkout-api deploys from an earlier move. Pick another computer. Old copies are removed after 7 days, or when you delete them.",
  );
  await expect(dialog.getByTestId("task-move-start")).toBeDisabled();
  await picture(page, testInfo, "kept-copy");
});

// A team's task: an Admin asks a member, the member accepts and picks their
// own computer; or the task moves to another team.
test("an Admin picks a member of the team to ask", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "person");
  await expect(dialog).toContainText(
    "Move “Checkout latency regression” to a person",
  );
  await expect(dialog.getByTestId("task-move-member")).toHaveCount(3);
  await expect(dialog.getByTestId("task-move-send-request")).toBeEnabled();
  await picture(page, testInfo, "person");
});

test("a waiting request leaves a quiet line with Cancel request", async ({
  page,
}, testInfo) => {
  await openTask(page, "waiting");
  const bar = page.getByTestId("task-move-request-bar");
  await expect(
    bar.getByText(/^Waiting for Dana Whitfield to accept\. Expires .+\.$/),
  ).toBeVisible();
  await expect(
    bar.getByRole("button", { name: "Cancel request" }),
  ).toBeVisible();
  await expect(page.getByTestId("sample-composer")).toContainText(
    "Ask anything",
  );
  await picture(page, testInfo, "waiting");
});

test("the member asked reads what accepting means", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "accept");
  await expect(dialog).toContainText(
    "Take over “Checkout latency regression”?",
  );
  await expect(dialog).toContainText(
    "Acme Platform loses access once it has moved.",
  );
  await expect(dialog).toContainText(/Asked by Lee Park\. Expires .+\./);
  await expect(dialog.getByTestId("task-move-decline")).toBeVisible();
  await expect(dialog.getByTestId("task-move-choose")).toHaveText(
    "Choose a computer",
  );
  await picture(page, testInfo, "accept");
});

test("a request that ended while open says so, with nothing to answer", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "request-ended");
  await expect(dialog.getByTestId("task-move-request-closed")).toHaveText(
    "This request is no longer open.",
  );
  await expect(dialog.getByTestId("task-move-choose")).toHaveCount(0);
  await picture(page, testInfo, "request-ended");
});

test("the member's overview moves the task to their own computer", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "to-person");
  await expect(dialog).toContainText(
    "Move “Checkout latency regression” to Personal",
  );
  await expect(dialog).toContainText(
    "Personal. You own the task and pay from now on.",
  );
  await expect(dialog).toContainText("Runs on Anurag’s MacBook Pro");
  await expect(dialog).not.toContainText("GitHub connection");
  await expect(dialog.getByTestId("task-move-start")).toHaveText(
    "Move to Personal",
  );
  await picture(page, testInfo, "to-person");
});

test("a team's task to another team names the member computer it cannot reach", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "team-source");
  await expect(dialog).toContainText(
    "Dana Whitfield’s agent moves from its last synced copy.",
  );
  await expect(dialog).toContainText(
    "Northwind Labs's GitHub connection does not include acme/web.",
  );
  await expect(dialog).toContainText("Dana Whitfield and priya@contoso.com");
  await picture(page, testInfo, "team-source");
});

test("a shared agent's private sub-agent comes along, and the overview says so", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "sub-agents");
  await expect(dialog).toContainText(
    "1 private sub-agent of shared agents comes along. The team will see it.",
  );
  await picture(page, testInfo, "sub-agents");
});

test("a folder on a member's own computer stays, and the overview says so once", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "not-brought");
  const line = dialog.getByText(
    "pool-bench stays on Dana’s MacBook Air. Its agents move without its code.",
  );
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeVisible();
  await picture(page, testInfo, "not-brought");
});

test("the member's computer must already have the repos, and a folder with no remote stays", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "person-repos");
  await expect(dialog).toContainText(
    "Anurag’s MacBook Pro needs its own copy of acme/checkout-api and acme/web. Agents whose repository it lacks move without the code.",
  );
  await expect(dialog).toContainText(
    "latency-notes stays on build-box-01. Only repositories on GitHub come to your computer, so its agents move without its code.",
  );
  await expect(dialog).not.toContainText("Should it come along?");
  await expect(dialog).not.toContainText("cloned");
  await picture(page, testInfo, "person-repos");
});

test("a computer that cannot send code to the target keeps a folder with no remote, and a repository's unpushed work", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "no-common-owner");
  const line = dialog.getByText(
    "Unpushed work in checkout-api stays on Anurag’s MacBook Pro, which cannot send it to build-box-01.",
  );
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeVisible();
  await expect(dialog).toContainText(
    "latency-notes stays on Anurag’s MacBook Pro, which cannot send code to build-box-01. Its agents move without its code.",
  );
  await picture(page, testInfo, "no-common-owner");
});

test("a move to Personal names a computer that is on but not in Personal, and the picker speaks of the person's computers", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "person-local");
  await expect(dialog).toContainText(
    "Anurag’s MacBook Pro is on but not in Personal. On that computer, open Settings, go to Getting started and choose Move this computer to Personal. Then move.",
  );
  await expect(dialog).not.toContainText("Turn one on");
  await picture(page, testInfo, "person-local");

  const change = await open(page, "person-local-change");
  await expect(change.getByTestId("task-move-change")).toContainText(
    "None of your computers in Personal is on",
  );
  await expect(change).not.toContainText("team computer");
  await expect(change).toContainText(
    "Its copy of acme/checkout-api, if it has one",
  );
  await expect(change).not.toContainText("Clone");
  await picture(page, testInfo, "person-local-change");
});

test("the two notices: a request waits for an answer, an end opens the task", async ({
  page,
}, testInfo) => {
  await page.goto(`${fixture("task-move-notices")}?theme=dark`);
  const list = page.getByTestId("task-move-notices");
  await expect(list.getByTestId("notification-title")).toHaveText([
    "Take over “Checkout latency regression”?",
    ...Array.from({ length: 5 }, () => "Checkout latency regression"),
  ]);
  await expect(list.getByTestId("notification-body").nth(1)).toContainText(
    "Task moved.",
  );
  await expect(list.getByTestId("notification-unread-rail")).toHaveCount(6);
  await nextFrames(page, 6);
  await picture(page, testInfo, "notices");
});

test("walks overview, Move, the move running, done", async ({
  browser,
}, testInfo) => {
  // A recording of the whole walk, kept with the test's output.
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: "dark",
    recordVideo: {
      dir: testInfo.outputPath("walk"),
      size: { width: 1280, height: 900 },
    },
  });
  const page = await context.newPage();
  await openTask(page, "walk");
  await page.getByTestId("task-move-start").click();
  // Before the owner changes, agents arrive while Cancel is still offered.
  await expect(page.getByTestId("task-move-cancel")).toBeVisible();
  await expect(page.getByText("Finishing the move")).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("dialog", { name: "Moving to Acme Platform" }),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Moved to Acme Platform" }),
  ).toContainText("Moved to Acme Platform", { timeout: 15_000 });
  await context.close();
});
