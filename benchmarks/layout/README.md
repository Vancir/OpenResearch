# Single paragraph layout

Use bash benchmarks/layout/run.sh with the installed E2E Playwright dependencies and Chromium. The fallback modules link uses P4_CACHE from the release experiment. Set P4_SMOKE=1 for one 64 KiB pass. Use orx logs and pass its retained log path to python3 benchmarks/layout/summary.py. Add --smoke for the short check.

The harness uses the theme font stack and repeated ASCII from the 1040 KiB workload at a fixed width of 760 CSS pixels. The first seven modes assign the full paragraph to an empty element. The last three modes first lay out a prefix outside the timer and measure only one update that adds 16 KiB. Compare appendData and appendNode against replace, which writes the full value to the existing Text node. Each mode times insertion through a synchronous height read. Text, width, height and 17 sampled glyph positions are checked after timing.

Forward and reverse passes are exploratory. Matching these samples cannot establish pixel equivalence, accessibility, copying, selection, or streaming performance. The standalone page excludes React, virtualized lists, live scroll handling, and network traffic. Normal word wrapping may overflow on unbroken strings and is only a diagnostic control.
