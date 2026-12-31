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

- **one** rolls up 20 px while an earlier message loses 60 px and another gains 30 px.
- **two** applies those sizes without input and grows the last reply by another 60 px.
- **three** rolls up 200 px as two messages below the reader change by +90 and −60 px and another turn arrives.
- **smooth** and **instant** roll up 510 px, return with the jump button or End key respectively, and change two rows for a net gain of 30 px.
- **hide** changes the same rows and collapses the tile for two frames before showing it.

In forced runs the test calls the list's measurement API after setting the DOM sizes. It can trigger layout, change sizes in wheel capture, or request a new turn or resize inside scroll capture. Check the trace for the order actually reached.

## Trace columns

Each record holds the event name, elapsed milliseconds, scrollTop, maximum scrollTop, list offset, lock key, lock position, command target, animation flag, source lock key, deferred size work flag, chat mode, reader report count, tracked row top, queued end flag, reader anchor flag, data length, data anchoring flag, last list write and clamp report flag. A `paint` is the final layout sample from the fixture's frame reader. Hidden geometry is zero. `settled` and `final` mark sample times before and after streaming. Verify stability from the frames around them.
