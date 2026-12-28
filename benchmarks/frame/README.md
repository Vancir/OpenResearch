# Mounted paragraph layout

Use bash benchmarks/frame/run.sh with the pinned release cache and frontend assets. Set P4_SMOKE=1 for one short pass. Run the accompanying summary.py with the retained log path from orx logs, adding --smoke for the wiring check.

Each mode uses the actual rendered plain response in a new isolated project on the simulated peer with backend 56f8abf1 and UI 7a33c853. After a held warm-up the harness temporarily changes the text node directly within one synchronous browser evaluation. This excludes network, React, scroll following and subsequent paint from update timing. It restores the text and inline style before returning. The prefix excludes the last 16 KiB. Both timings include one forced height read. Geometry checks use coordinates relative to the paragraph for 17 sampled characters.

The plain replacement and append modes compare Text.data with Text.appendData. Contain limits intrinsic inline sizing on the Markdown container, fixed freezes its measured width, and wrap tests break-word. No deployment or scrolling claims follow from this diagnostic. The unchanged baseline geometry must be reproducible.

The body control temporarily mounts a paragraph clone outside the app with the original width and font. Isolate and ltr test layout and paint containment and fixed paragraph direction as diagnostic controls. They may clip contents or change bidirectional text.
