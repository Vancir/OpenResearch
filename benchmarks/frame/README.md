# Mounted paragraph layout

Use bash benchmarks/frame/run.sh with the pinned release cache and frontend assets. Set P4_SMOKE=1 for one short pass. Run the accompanying summary.py with the retained log path from orx logs, adding --smoke for the wiring check.

Each mode uses the actual rendered plain response in a new isolated project on the simulated peer with backend 56f8abf1 and UI 7a33c853. After a held warm-up the harness temporarily changes the text node directly within one synchronous browser evaluation. This excludes network, React, scroll following and subsequent paint from update timing. It restores the text and inline style before returning. The prefix excludes the last 16 KiB. Both timings include one forced height read. Geometry checks use coordinates relative to the paragraph for 17 sampled characters.

The plain replacement and append modes compare Text.data with Text.appendData. Contain tests intrinsic inline sizing on the Markdown container, and body mounts a separate paragraph with the same width and font. The bidi variants use unicode-bidi isolate and dir auto on the paragraph, updating either Text.data or Text.appendData. Capture the original computed unicode-bidi in the ancestry log. These are temporary diagnostic edits only. The standalone direction experiment covers multiple scripts independently.

The original run reached the BUNDLE marker and returned no timing samples. This revision logs preparation milestones through the completed warm-up. Each milestone has a 60 second deadline and Playwright waits have a 45 second default. Each timed page evaluation has an independent 90 second ceiling. Page and transport errors are reported before cleanup.

During the simulated agent warm-up, read the test fixture's protocol method counts and summarize the session and history endpoints every five seconds while the hold is outstanding. Log no text or payloads. Bound the wait and fail on early completion. No diagnostic requests are issued inside layout timing.
