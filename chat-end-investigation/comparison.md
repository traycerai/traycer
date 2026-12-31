# Does a shrinking message dislodge a chat at the end?

The 40-turn windowed chat uses a 900 × 700 viewport. I measured the last reply's bottom against its normal 16 px footer in the final layout before paint. A deviation over 1 px after arrival counts as movement. I checked follow mode and the last reply again after eight more tokens. Run `python3 summarize.py <output-folder>` for the counts and per-trial exceptions.

## Main at 51d4e60324

With normal browser delivery, **0 of 400 trials showed a jump and 0 lost the end**. Each action ran 50 times with a 60 px shrink alone and 50 with a 30 px growth below as well. All streamed text. I controlled the row heights and varied the timer offsets. The largest last-reply deviation after the resize was 0.375 px. The initial CPU affinity restriction was removed during the run. It was a resource limit and I kept all observations.

At the resize, the list held a noninitial instant command without a source lock in 100 of 100 opens, 23 of 100 sends, 35 of 100 End presses and 80 of 100 reduced-motion clicks. Every click had an animated command at some point. None of the 400 resizes found the structural lock required by the fix. Sending did create one earlier in the turn.

## Forced timing with the stream starting in the resize task

I prepended an older row, then placed a separate instant last-index command and submitted the sizes directly. All 48 trials on main reached a live lock, command and deferred measurement. A forced order measures a possibility in this setup, not its frequency in use.

- In 18 of 48 trials the last reply rose for one painted frame. The extra space was 60 px with shrink alone and 30 px with growth. It recovered at the next paint, 19–37 ms later. This occurred on open, End and the button in the plain-layout, content and expiry trials.
- The two send trials with the frame order lost the 16 px footer for one frame. The bottom of the reply met the viewport edge. The footer returned at the next paint, 46 and 73 ms later.
- All 48 ended aligned and followed the extra text. The data variant appended a turn, changing the target. The report variant also ran plain layout first. The separate ordered control isolates those two events.

## Same 448 cases at 2217d5a6a9

**No natural jump on either revision.** The branch also finished 400 of 400 aligned with follow still active. End, send, open and the reduced-motion button each had 0 of 50 departures with shrink alone and 0 of 50 with growth too. The largest deviation was again 0.375 px. None of the natural resizes coincided with a structural lock, and none entered the new saved-position path. Instant commands were live at 41 End, 48 send, 100 open and 76 button resizes. The button issued an animated command in all 100 trials. Reduced motion did not ensure an instant list command. This run had no affinity pin.

| Action | Extra space on main | Extra space on branch | Footer lost on both |
| --- | ---: | ---: | ---: |
| Open | 6/12 | 0/12 | 0/12 |
| End | 6/12 | 0/12 | 0/12 |
| Button | 6/12 | 0/12 | 0/12 |
| Send | 0/12 | 0/12 | 2/12 |

All 18 forced cases that left extra space on main reached the saved-position path on the branch. All 18 painted the reply in the right place. Both send cases still lost the footer for one paint before that path ran, recovering after 18 and 29 ms. No forced trial ended away from the end. These times describe single frames under varying load.

The chat's own follow logic writes the end immediately and queues an instant command in `chat-timeline-follow-latch.ts` around lines 4420–4438, with a two-frame validation around line 4395. The timeline enables data anchoring on key changes in `chat-timeline.tsx` lines 150–155 and 1080. With the tail loaded, End applies a keyboard step at `chat-messages.tsx` line 6297. The button requests animation at line 11631. This explains why a command placed directly under a live structural lock is a stronger intervention than asking the chat to go to the end.

## Change one event at a time

A second 48 forced cases per revision kept the last key unchanged, sent the report before plain layout in the report cases, and started the stream a frame later. No case finished away from the end.

| First event | Main | Branch |
| --- | --- | --- |
| Layout, content after layout, expiry after layout or data | 0/32 moved | 0/32 moved |
| Scheduled frame | 8/8 lost the 16 px footer for one paint, 16–43 ms | 8/8 lost it for one paint, 12–46 ms |
| Scroll report with temporary padding | 8/8 moved 60 px for one paint, 7–39 ms | 4/8 moved 60 px for one paint, 12–37 ms |

In those last four cases, the lower growth had already moved the scroller 30 px beyond the placed command. The saved-position check rejected it. The last reply extended 44 px below the viewport instead of ending 16 px above it. All recovered on the next paint. The forced inputs include the additional command and direct measurements. The 400 normal trials per revision produced none of these orders with a lock at the resize.

## Shrink below the viewport

The three-row case exposes a separate regression on the branch in `patches/@legendapp%2Flist@3.3.4.patch` lines 1400, 5293, 9496 and 13726. I used the real list with starting heights 1000, 100 and 100 in a 400 px viewport. A structural commit armed the lock. I placed the instant command at 800 and grew the middle row 10 px then undid that growth to schedule the size frame. The first row shrank to 110. The last row's top moved from 1100 to 210.

| After the deferred frame | Main | Branch |
| --- | ---: | ---: |
| Live offset at collapse | 0 | 0 |
| Model and command at collapse | 0 | −90 |
| Model after native report | 0 | 0 |
| Same command's target after report | 0 | −90 |
| Final offset after last row grows to 300 | 110 | 0 |

The owned pass skips the clamp. The full −890 displacement reaches `requestAdjust` and advances both records past zero. The report corrects the model alone. The command is still live, but the 1 px arrival test fails. The bottom 110 px remain out of view through completion. A single synchronous shrink without the pending frame followed growth on both versions. Main also failed some different orders, including immediate growth before a native report. None of its 20 cases produced a negative command target.

The first short-chat experiment allowed growth after two frames. In some runs the collapse had yet to happen. This limits what the 26 trials per revision establish. The two forced content cases on the branch did reach zero with the original target at −624. The chat wrote 460 then 476 and painted the correct end despite that record. All 26 on each revision finished aligned. The separate zero-range control checks the physical maximum before growth.

## Repeat after verifying zero range

In `zero.spec.ts` I repeated the frame and plain-layout cases three times each for growth following the native report and three times each for growth after one more frame. All 12 on each revision received a native zero report before growth with the original command still active. **Main reached 110 in 12/12. The branch stayed at 0 in 12/12.** The branch recorded −90 every time. In a further six content-commit trials, main reached 110 and the branch stayed at 0. The branch command had finished before those six growths, so I exclude them from the held-command result.

All 26 short chats on each side reached zero physical range before regrowth. Ten send and ten stream trials per side used ordinary browser delivery with controlled heights. At zero range an instant command was observable in 5/20 on main and 3/20 on the branch. None also held the structural lock. All followed the new content on the first paint.

Forcing a key change, instant command and deferred resize reached the new path in 6/6 on the branch. Four recorded −23 and two recorded −624. The original command was still active at regrowth in five of six. The chat had the final 476 px offset and its usual 16 px footer on the first paint after growth in all six. On main two of six lost the footer for one paint, returning in 4 and 6 ms. All ended aligned. The negative record is reachable with intervention in the real timeline. I did not reproduce the bare list's lasting loss in chat.

## Content release and lock expiry

The changed code in the four installed web builds has the same diff. In `react.mjs`, lines 2650–2653 save both positions before resolving the lock. Resolution can cancel the frame. Lines 2717–2720 still require the same command and target. Lines 2773 and 2608–2613 recheck the lock remaining after release, command, target, key, node, live offset, reader anchor and touch state before writing.

I ran the 44 placed-end browser cases and 10 extra probes at the application of the adjustment. For both content and expiry, movement to 5500 with and without a report kept 5500, as did cancel followed by that movement. The replacement finished at 4000. In the content case it queued and I saw 5730 written first. Expiry wrote only 4000. The check guards active ownership. A new request can still be waiting to become active.

The setup projection timer can fire in the app. It clears scroll history and requests plain layout. Canceling it isolates the cases that need a different first event. Plain layout still has explicit cases. I also cleared history and invoked layout before each release. Both cases landed at 5730.

All 1,196 patch unit tests passed. The harness extracts the installed functions. The initial-scroll scheduler reports no pending work. Those tests alone cannot establish the timing of a real deferred end command. The browser cases exercise the actual scheduler.
