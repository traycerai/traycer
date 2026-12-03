# Hand-over: a higher window number on every connection to the pool

State at 3 Dec 2026, written by the row 14 builder (ebdc4798). It must be CLEAR by 13:00 UTC, and it lands together with
945f8ffd's repair 1 or not at all. **Send the CLEAR head to 945f8ffd, not to the coordinator.**

`S` = `/home/hardikshingala/.traycer/epics/25df20d7-bbb0-4c32-9cfe-601cb00ce2a8/scratch` on host-3 (28fa433d).

## The rule
`windowLineageId` = `<uuid>.<number>` goes out in every session OPEN. The server keeps, per document and uuid, the highest
number it gave an editable copy to, and refuses a save from a lower one (`superseded`). Until now a page sent one number
for all its connections, so an edit stalled on the old connection could be saved after the new connection had its copy.
The app had sent the word again, so it was there twice. Now: the page's first OPEN to the pool has the page's own
number, and every later OPEN has the next one, stored before it is sent. Computers keep getting the page's number.
No pool change and no schema change.

## Where
- App repository (`traycerai/traycer`), base f0d3c8257ab7760d68b8c55bd5257b67e771251a. Working tree `S/row14-round-trips/traycer`,
  branch `fix/pool-lineage-per-connection`. The first commit (code and tests) is in the commit hook since about 10:00 UTC: log
  `S/row14-lineage/commit-1.log`. Check `git log -1` there before you do anything in that tree, and change no file until the hook has ended. Kept copy of the work: `refs/kept/column1/lineage-work`,
  made without the commit hook. It is a backup, not a head to merge, and it holds this page as `PROGRESS.md`, which must not
  be in the PR.
- Code: `clients/gui-app/src/lib/host/window-lineage.ts` (`nextPoolConnectionLineageId`), `host-messenger.ts` and
  `hooks/host/use-host-stream-client-for.ts` (pool gets that function, computer gets `getWindowLineageId`),
  `clients/shared/host-transport/remote/create-remote-transport.ts`, `protocol/src/host-transport/remote/session.ts`
  (the option is `() => string`, called once for each OPEN), `protocol/src/host-transport/mux.ts` (comment).
- Do not touch `epic-session-return-wait.ts`, `epic-session-controller.ts`, `use-collab-tile-editor.ts`.
- Papers: `S/row14-lineage/` (`BRIEF-tests.md`, `REVIEW-BRIEF.md`, `REVIEW.md`, `tests-part2.patch`, `tests-wip.patch`).

## Tests
In the working tree and the kept copy, all green with the change: `window-lineage.test.ts` 21, `host-messenger-binding-map.test.ts` 6,
`remote-session.test.ts` 264. The new cases were red without it. A writer who had not seen the code wrote them in
`S/row14-lineage-tests`. They are not linted or type-checked: the commit hook does that.
Evidence on the pool's side (ran, internal 86d2fe66): host-2 `build-brief/row14-resend/late-old-update.test.ts` and `RESULTS.txt`.

Also green: `clients/gui-app/src/lib/registries/__tests__/pool-window-lineage-supersede.test.ts` 1. It goes through the real pool
transport and session against a scripted server that refuses a lower number, as the coordinator asked. It changes the shared
helper `registries/test-support/epic-session-pool-test-support.ts` (the fake pool now gets the counting number). **The other
files that use that helper have not been run with it.** The main ones: `epic-session-body-carry`, `epic-session-held-body-late-key`,
`epic-session-controller.successor-body`, `.pool-carry-read-race`, `.pool-first-open-deleted`, `epic-session-answer-after-blink`.

Run: `export PATH="$HOME/.bun/bin:$HOME/.nvm/versions/node/v24.20.0/bin:$PATH"`, then `bun run vitest run <path>` from
`clients/gui-app` or `clients/shared`, one file at a time, nothing while `free -g` shows under 6 GB available. Never `bun test`,
never a full check.

## The cold review (e7a99d7e): NOT CLEAR on code-2.patch 9681cfa0…
1. **A number used again after a reload** when `setItem` and `removeItem` both fail and a later read works. Ruling by 945f8ffd:
   does not hold tonight; two sentences in `column1/FOUND-AFTER-CUT.md` (**written**). One line would be fine if it closes it. I found none:
   a fresh uuid on that failure gives up the order against the old connection, and a clock value changes the reload's numbers.
2. **Two sessions overlap in a rollout.** Ruling: close it, with one row. Hold the old editor's write before it is registered,
   let the new connection get its copy, release the old write once before and once after the replacement is mounted. The
   window must still have the unconfirmed typing when the old socket refuses it. **Not started.**
   What I read: the cache gives one session per user, pool URL and sign-in state, and a session drops its old
   connection before it dials again. An ordinary rollout is therefore one session that redials. Two sessions need another pool
   URL or sign-in state.

## Open: an edit that only the late save rescued (6fd3f1f1, ran on f0d3c825 without this change)
A document that was closed at the break is fine. A document that is **open**, with somebody else's change in the new copy: the
unanswered edit does not reach the new copy (`held-window-rule.ts`, `ruleOnOutgoingBody`, the `requirement.offered` branch). Today
a late save can still bring the word in. With this change the server refuses that save, so the word would be only in the
window, and a reload would lose it. Not run with this change. **This must be settled before the PR lands.** Test:
`column1/computer-half/question-pool-reconnect/test.patch`.

## What reads the number (searched both repositories)
App: makes and sends it. Pool: keeps it per connection and passes it on for `register` and `resolve`. Server: only
`artifact-pending-save.ts` (BigInt column). Computer: no reader found. Title, status and comment writes do not register a
save, so the number does not touch them. Cost: one marker row per window and document after the first reconnect.

## For the PR text, one sentence each
An attempt that fails uses its number up, and the next is higher. A duplicated tab gets its own uuid (tested). In the VM run
s2 the new copy would have come about 13 s after the reconnect. What the window shows in that time is not checked.

## VM run s3 (09:49), the paragraph that is there twice: the pool's side
Read from `run-pool-lines.txt` and the code, nothing run.
- **Pool B held one batch from w1.** Register sent 09:49:24.68. SIGTERM 09:49:28.55. Saved as a revision at 09:49:33.748,
  answered to the pool's main thread 09:49:33.777, w1's socket closed by the pool 09:49:33.781. That is the only save in B after
  its start, with no refusal and no merge. The log does not show the position number or the `docAck` itself.
- **After the drain began B takes nothing new:** such an edit is dropped with no answer (`applyBodyEdit` returns when the drain
  has begun). So what w1 sent after that, if it did, is unanswered by design and is for the app to place.
- **Pool A's copy for w1 was read after that save:** `resolve` answered 09:49:41.497, copy built 09:49:42.729. So it holds B's
  batch.
- **The 8 s were not a wait for a save.** Reconnect 34.63, grant 35.95, root open 39.07, `resolve` sent 39.83 and answered 41.50,
  body URL 42.46, copy 42.73: slow calls one after another.
- **The doubling arrived in what w1 sent to A.** A saved once after the copy (register sent 43.3, saved 51.37, no refused save
  before it), so no merge of two revisions made it. Each saved copy holds the whole paragraph, one with 333 typed letters and one
  with 312. That looks like the old document's whole history applied to the new document (my inference; 6fd3f1f1 traces it).
- **The number per connection changes nothing here:** B's save was registered and done before w1 asked A for its copy.

## Next step
1. Settle "an edit that only the late save rescued" with 945f8ffd. 2. Write the overlap row. 3. Commit it on the branch
through the hook (up to 25 min), `Signed-off-by: Traycer Ops <hardik@traycer.ai>`, no co-author or generated-with line. 4. e7a99d7e reads the
committed head, `CLEAR on <sha>` in `REVIEW.md`. 5. Head to 945f8ffd.
