# PR #4818 follow-up

Verified live head `6974ca1e897f31bb99117183800b709043218867` and base `e795823dd67e2b87e09d4ba472067f6dc86d9c05`. Both prior production findings are resolved. No new production regression found.

- The residual scroll delta is measured before reading the current browser offset. A missing editor hit leaves the browser's position alone. Independent Electron rerun held −2 px through insertion, deletion, paragraph growth and changes above the child index. Editor and successor ownership remained intact. [Electron log](browser/6974-result.log)
- The quote maps both endpoints through the append before checking for collapse. Independent table-repair probe kept Line 7 at 115–121. The ordinary peer control dismissed. [Quote log](6974-quote-probe.log)
- Twenty-four maintained cases passed across six sequential files, plus the independent quote probe. Tracked sources remained clean. [Test log](6974-validation.log)

The new quote case is valuable. Its 394-line file repeats the existing quote and table fixtures, carries mount-toggle controls that the test never invokes, and constructs a StarterKit editor only to destroy it before rendering. Fold the case into the quote census and reuse the table setup. This is a test maintenance finding.
