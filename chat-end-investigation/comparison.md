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
