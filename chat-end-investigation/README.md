# Chat end investigation

These diagnostic Playwright specs collect observations. A passing test means the scenario ran. Use the recorded offsets and visible row positions to decide whether a reader lost their place.

The starting revision is `bbd7ffc639ba7bc805dd3eb1068b032a61e6dd49`. Copy a spec into `clients/gui-app/browser-tests/` to run it against the windowed chat fixture. For example, from `clients/gui-app` with Chrome available and dependencies installed, run

```sh
cp ../../chat-end-investigation/batch.spec.ts browser-tests/
BROWSER_TESTS_BUNDLE=1 bun run test:browser browser-tests/batch.spec.ts --workers=3 --output=/tmp/chat-batch
```

Use an unused browser test port if sharing the machine. Each test writes a JSON observation file in its Playwright output folder. The spec reads the installed list's React state for diagnostics. The numeric offsets come from the real scroller. This is a scratch experiment tied to this renderer version.

## Scenarios

The batch starts with 40 turns, adds one more, and samples the reading row at the top of the chat. Each scenario has 50 runs with normal browser delivery and three that intervene in event order. The changes in row height are synthetic. They stand in for a folding block and a growing reply. The fixture also streams actual text after the interaction to test whether the chat follows it.

- **one** rolls up 20 px while an earlier message is asked to lose 60 px and another gains 30 px.
- **two** applies those sizes without input and grows the last reply by another 60 px.
- **three** rolls up 200 px as two messages below the reader change by +90 and −60 px and another turn arrives.
- **smooth** and **instant** roll up 510 px, return with the jump button or End key respectively, and change two rows for a requested net gain of 30 px.
- **hide** changes the same rows and collapses the tile for two frames before showing it.

In forced runs the test calls the list's measurement API after setting the DOM sizes. It can trigger layout, change sizes in wheel capture, or request a new turn or resize inside scroll capture. Check the trace for the order actually reached.

## Trace columns

Each record holds the event name, elapsed milliseconds, scrollTop, maximum scrollTop, list offset, lock key, lock position, command target, animation flag, source lock key, deferred size work flag, chat mode, reader report count, tracked row top, queued end flag, reader anchor flag, data length, data anchoring flag, last list write and clamp report flag. A `paint` is the final layout sample from the fixture's frame reader. Hidden geometry is zero. `settled` and `final` mark sample times before and after streaming. Verify stability from the frames around them.


## Delayed history

In the 40-turn fixture the change in content position for the short prompt was 36 px when the test requested 60 px. Treat the size tags in that experiment as requests. The recorded range can also change as the list revises estimates.

Run `held.spec.ts` the same way for the 152-turn experiment. It chooses a taller reply to shrink and records the key, before and after heights and connected status of every resized element in `sizes`. The trace ends with an extra count of hydrated items. The measured loss was 36 px here too. The forced calls in this version submit the requested size and can create an extra correction. In the delayed smooth runs the lower message was unmounted during the scroll, so only the shrink took effect. The fixture queues an older page of messages just above the hydrated tail and returns it during the interaction. The end then receives a stream of paragraphs. The case without input also uses actual streamed tokens for the second growth in the normal delivery trials. The spec serves the fixture HTML and bundled assets from the test build directory using Playwright routing to avoid interrupted asset loads.

## End during a range adjustment

The chat handles End on the window in capture and stops propagation. The document listener in the earlier specs misses that key. Treat their normal End runs as controls without the requested resize or delayed delivery. Use `key.spec.ts` for those timings. It observes keydown on the window before the app mounts. It records the temporary pad, the list's end offset and the last reply's bottom relative to the viewport. It also logs the follow decisions in the local JS bundle without changing the conditions.

- `control` and `resize` use a real wheel and End key 50 times each. The second changes the layout just after the key.
- `held` uses the real End key while the older page is still waiting. `race` delivers that page, then races a 20 px wheel up against a resize. `captured` makes the same change inside wheel capture. These cases and the other key experiments use border-box heights and submit only measured sizes in forced calls.
- `pad` and `unpad` release a held range and dispatch a synthetic End key during or after the padding. `pill` invokes the jump button during the same interval. Check for a `fire` event before counting any forced run.
- `hide` and `regrow` compare the position of the last reply with the physical scroll range.

A temporary scroll range beyond the rendered text can produce an apparent gap even while the same text remains in view. Check the last row bottom and the tracked reading row across paints.

## Compare the end-command change in the full chat

`compare.spec.ts` runs on either revision. Copy it into the browser tests and invoke just that file as above. The fresh pages use the windowed chat with 40 turns, no dock and a 900 × 700 viewport. Each test writes `run.json` into its Playwright output directory. A successful trial records observations. Compare the painted frames to decide if the view moved.

- Each of the four actions runs 50 times with a 60 px shrink alone and 50 with an additional 30 px growth. The message above the top edge is shortened using a border-box height. The growth is below the edge and above the final reply. Text streams separately. The action starts two independent timers for text and layout.
- Opening mounts the chat over the fixture store. Sending calls the fixture composer, accepts the message and starts a reply. End and the button follow a 210 px wheel up. The button uses the browser's reduced-motion preference. The samples record the command the list actually received.
- Forced trials add a test hook to the bundled timeline to prepend a copy of a row under a new key. This lets React and the list create a real structural lock. They issue a separate instant last-index command after the action. The six orders exercise plain layout, frame delivery, a report, content, expiry and a data change. Check the recorded lock, command and deferred work before interpreting a forced result.
- `trace` entries record event, time, live offset, physical limit, model offset, temporary pad, mode, lock key, command offset, animation flag, initial flag, source lock, scheduled size work, tail key, tail bottom relative to viewport bottom, data anchoring, client height, queued end request and committed reader anchor. A normal last reply ends 16 px above the bottom. The frame reader captures final layout before paint.
- `samples` record internal pass, time, lock, command, animation, initial placement, source lock, pending or running size work, last-index alignment and target reached. This read-only instrumentation also counts entry into the branch's saved-position path. `sizes` records the key and actual message geometry for each controlled resize.

## Controls for event order and ownership

Apply `ordered.diff` to a copy of `compare.spec.ts` with `patch -p1 < ordered.diff` in a separate directory. Use the resulting spec for the forced cases only. This version delivers the report before plain layout and changes the key of the older message instead of appending a new last row. It starts the stream in the next frame. The events include command placement, whether the frame was armed and the indices of the lock and resized rows.

Append `ownership.ts` to a scratch copy of `legend-list-deferred-size-lock.spec.ts` on `2217d5a6a9` in the browser tests directory. Filter for `review delta`. This diagnostic injects input at the adjustment callback in the built JS to check what happens after lock release. The timer control clears scroll history and invokes layout, the two operations in the projection callback. These deliberate interventions say nothing about how often Chrome chooses this timing.

## Shrink through zero scrollable range

Apply `short.diff` after `ordered.diff` in the temporary directory. Filter for `three rows|short chat`. The three-row tests change the fixture's starting data to heights 1000, 100 and 100. They place the end at 800 in a 400 px viewport. The first height drops to 110. The last grows from 100 to 300. The new end is 110. The different orders vary the pass consuming the shrink and when the list receives the scroll report. Check whether the original command was still live when the growth ran.

Both traces begin with event, time, browser offset, physical maximum, model offset, active target, lock, pending measurement, last row position, pending scroll, whether the same command still owns the list and its recorded target. The short chat adds follow mode, tail bottom, animation, initial placement and temporary padding. It uses one turn with a controlled tall first message. The sent message or streamed text and the two height changes run on the real timeline. Forced controls additionally prepend an older message and issue a last-index command as in the other forced trials.

## Verify zero range before regrowth

Use `zero.spec.ts` directly in the browser tests. The earlier short chat grew again after two frames, sometimes before the list had reached zero range. This control verifies that the scrollable range really is zero and the last row starts within the viewport before growing it. The forced scenarios mount the extra message before enlarging the first one, then replace the extra message's key to request a structural commit. The test records whether this produces a lock. The three-row controls repeat growth after the native report or the following frame three times each.
