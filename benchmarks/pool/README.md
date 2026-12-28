# Interleaved reply validation

Both subscriptions use one service and one WebSocket. The client reconstruction function comes from the current TypeScript source, extracted and run in Node. No timing, browser rendering or network backpressure claim follows from this experiment.

Each profile starts with fresh subscriptions in alternating order. One subscription requests the previous three retention tiers and the other requests pooled capacity. Neither requests deltas for legacy. Each stream releases a distinct UTF-8 block in turn, then a completion event. The next block waits until both recipients have validated the preceding update. Verification checks the session, message and part identifiers, progressive text, negotiated snapshot marker, client reconstruction, completion, release of retained state and stored history.

The target is at most 1.10 times the final text bytes for append-only pooled profiles within capacity. The edge and pressure profiles exceed the 8 MiB individual and 12 MiB total limits respectively. A full snapshot outside capacity is valid and remains in the totals. Body bytes count unescaped UTF-8 text, including repeated text at completion. Wire bytes count entire assistant message JSON frames before WebSocket framing. Frame order and block sizes are fixed, so this is a deterministic byte comparison with one paired trace per profile.

For a local functional check, set FAN_RELEASES to the parent of candidate/orx and candidate/orx-host and run P4_SMOKE=1 node benchmarks/pool/measure.mjs from the repository root.
