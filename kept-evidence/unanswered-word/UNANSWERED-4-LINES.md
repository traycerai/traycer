# A window that is stuck with a word the pool never answered: the way out in 4 lines

**Ruled for after the landing** (owner, 3 Dec). Kept on origin as `refs/kept/column1/unanswered-word-4-lines`: the first commit is the change with its tests on `f0d3c8257a`, the second holds the rows and results.

1. **The state.** The pool took a word and its answer is lost. The window is on the computer, stays on "Saving changes", and all later typing stays in that window. A reload loses that typing. Closing and opening the document does not help. The VM run `s2-093018` is this, and row 1 in `question-vm/vm.txt` shows the same with scripted servers.
2. **The change** is in `held-window-rule.ts`. If the computer's copy is at or past the position the pool had confirmed, the window may take it, also with an unanswered word. The never-answered typing is placed again, as it already is when a receipt comes.
3. **What it costs.** If the pool did save the word, the line is there twice. An unanswered deletion is the same: when somebody else typed in the line, the line is there once as they left it and once as the person left it. If the pool never got the deletion, the deleted word is therefore still in the other person's line. In the rows, no word of anybody was lost.
4. **What it does not do.** A window with a word confirmed without a position still waits (rows i and j), and so does one whose computer is before the confirmed position, until it gets there (rows h and k).
5. **How far it was tested.** The 4 new or changed tests fail without the change and pass with it (37 of 37 in that file). The 9 test files nearest to the rule, run on `fb7de437a9` before the tests were changed: 150 of 151. The one failure is `epic-session-held-body-release.test.ts:396`, which pinned the old answer and is changed in the commit.

**The two cases that were asked for had already run when the stop came** (`question-vm/harm-try.txt`):
- **The pool's save comes after the window took the copy** (rows g and m): the word is there twice, not three times. The late save was scripted as a change on the computer, not as the pool's real merge.
- **An unanswered deletion** (rows a): see point 3.

**Not done:** the run of every suite that reaches the rule was stopped, and it has no result. No type check, no lint and no commit hook ran on the commit. No real pool or computer was used. Row 9 (the pool's connection is back before the computer is ready) says nothing, because the app opened a session that the rig does not serve.

**It could come out once instead of twice** with a receipt: the cloud keeps one for the pool's save, and the computer has it in hand when it takes that save in. It does not pass it on, and the app would have to settle single words with it. That fits into the same message as in `PLAN-computer-position.md`. I only read this and gave it no size.
