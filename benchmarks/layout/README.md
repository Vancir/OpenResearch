# Paragraph direction diagnostic

Run bash benchmarks/layout/run.sh using the installed Chromium and Playwright dependencies. Use P4_SMOKE=1 for one 64 KiB pass. Run python3 benchmarks/layout/summary.py with the log path from orx logs. Add --smoke when checking a short pass.

The standalone page matches the measured 808 pixel paragraph, 16 pixel theme font, 26 pixel line height, anywhere wrapping and auto direction of the Markdown parent. The baseline mimics the plaintext rule in ui/src/app.css. Isolate changes only the paragraph direction markup and unicode-bidi, using dir auto and isolate. Append adds Text.appendData for the last 16 KiB. The other two modes replace Text.data.

Compare initial prefix layout and final update separately. Both timings end with a forced height read. Source, size and 33 glyph boxes are checked outside the timer. Fourteen short samples under two document directions compare every UTF-16 position and computed paragraph direction. They include neutral punctuation, numbers, combining characters, mixed scripts and right-to-left text. This does not cover all bidi controls, text selection, hard newlines, complex Markdown, page composition or streaming.
