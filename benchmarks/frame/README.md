# Integrated remote reply experiment

Run bash benchmarks/frame/run.sh with the macOS P4_CACHE and P4_VARIANTS paths. Binaries and the matching orx-host are in base, multi and combo directories under P4_CACHE. modules points at the locked Playwright e2e dependencies. P4_VARIANTS holds the Vite outputs for base and multi. The launcher checks services.sha256 and variants.sha256. Each page verifies the loaded AppRoot. Rebuilds require separate hashes. P4_SMOKE=1 checks up to five chunks per case, in a single block. Analyze the kept log using python3 benchmarks/frame/summary.py LOG with --smoke for a wiring check.

## Comparisons

| Arm | Service | Browser | Remote multi-part prefixes | ACP writes |
|---|---|---|---|---|
| base | 55b6773b | 55b6773b | off | original |
| front | 0b2e7690 | 0b2e7690 | off | original |
| multi | 0b2e7690 | 0b2e7690 | on | original |
| batch | 6fe37f03 | 0b2e7690 | off | deduplication and ready chunk batching |
| combo | 6fe37f03 | 0b2e7690 | on | deduplication and ready chunk batching |

A page initialization script removes prefixParts on outgoing event subscriptions for the controls. It checks the flag on the actual subscription. No listener parses incoming events during timing. The front arm still has single-text increments, extended cache capacity and the new serialization code. The factorial comparison estimates the negotiation effect and the combined ACP changes. Compare base versus combo directly for total user waiting time.

For a rebuild, prepare clean archives of the three service commits above. Install the locked UI dependencies and build the Vite assets for the two browser commits. The combo service uses the same UI tree as multi. Place each matching dist tree at ui/dist in the service source archive and under its browser name in P4_VARIANTS. Set ORX_EMBED_HOST_DIR to the shared host binaries directory and run `cargo build --locked --release --offline -j 4 --bin orx` on macOS arm64. Copy the result and the shared Darwin host into each service directory. Record toolchain versions, commit IDs and SHA-256 hashes for the new run separately. Retain the original manifests for comparison.

## Inputs and order

Eight blocks each include six workloads. The first eight characters of the experiment ID seed the order. Sort workloads by the SHA-256 digest of 162253ab/block/name and arms by 162253ab/name/arm. Rotate arms by one place per two blocks and reverse the second block of each pair. Each pair appears in both orders four times. A 1 KiB reply uses four chunks of 256 bytes spaced at least 10 ms apart. The two fine-grained plain inputs have 256 chunks of 64 bytes. They use three arms because the text has no preceding parts. The two mixed inputs have a reasoning step and a simulated edit with Chinese and emoji before 64 chunks of 1 KiB each. Each paragraph includes bold, inline code and a Chinese sentence. They use the five arms above. The last input compares base and combo alone with 320 chunks of 1 KiB, a single long paragraph sent in a burst. The English template is different from the previous integration experiment. Check identical content digests within each input and between the two cadences.

Each sample has its own session and Chromium page, a held warmup and one timed API request. Warm the agent and wait for browser completion before starting the measurement. On burst input, release a single gate and let the agent write freely. For paced input, release each chunk after the previous one with at least 10 ms between releases. The first release precedes the thought and tool when present. The release window is a scheduling measurement. It cannot locate the time at which the agent wrote its last byte. Only compare post-release tail times on paced input. Marker RTT estimates the uncertainty introduced by the JS timing probe.

## Outcomes and checks

Two exploratory startup measurements use the existing preparation steps. The navigation timer ends when Playwright has seen both page load and a visible composer. The first submission timer ends when the simulated agent reaches its hold after emitting the warmup text. Each sample uses a fresh browser context and a new session on an already connected service. Session counts on the three services grow at different rates. Keep both measurements separate from warmed reply time and native application startup.

Count browser GET attempts to the selected peer from submission through the traffic grace period. The proxy counts HTTP requests. The existing outgoing WebSocket hook records GET paths without query strings and relative send times, which are collected once after the window closes. Include retries. The two windows use the same duration with a start difference of one browser evaluation return trip. Activity and current-session history requests are subsets. The driver uses a separate connection for its history check. Compare counts together with the window length and activity requests per second. A longer reply allows more background refreshes. Counts alone cannot establish a delay caused by those requests.

The primary outcome is API submission to two consecutive animation frames with the final glyph in view, unobscured and hit-testable. Misses within three seconds of complete DOM text are retained and counted separately. A timeout fails the run. Require exact rendered paragraphs and formatting, exact stored text and tool content, completion, no shrinking output, and no socket loss. Store single-text node replacements, frame gaps when multiple updates appear, long tasks, and Chromium script and layout durations. First update means the first sampled body paragraph in the DOM. It excludes earlier reasoning and tool UI.

Use the server completion timestamp in history minus the submission wall clock for a separate lifecycle marker. The local simulated peer shares this clock and sets the marker before the final flush. It does not time durable commit or physical I/O. Count all simulated SSH traffic in a window with a 150 ms grace period before reading history. Sample the two orx server processes with macOS ps before the timed send and after browser completion checks. These centisecond counters do not include Chrome, the simulated agent, SSH helpers or physical disk usage. Record 1 minute load divided by logical CPU count. Reject initial overload after four minutes. No sample removed based on load or order.

Require correct content and stable visibility for every reply. Use the median of eight within-block ratios for each comparison. Flag regressions when the median candidate time divided by control time exceeds 1.05 for the first update or the 1 KiB total time. Check for at least 3× median speedup from base to combo separately on each burst workload. Report both order groups to reveal order effects. Missing stable visibility makes the corresponding comparison incomplete. The wiring check reports coverage only. These warmed simulated SSH measurements exclude real network and cold-start costs.
