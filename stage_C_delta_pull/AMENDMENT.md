# Baseline challenge C — 18 October 2026

Specified after inspecting studies A/B and the two supplied assessments. This
is a follow-up, not retrospective preregistration of the original selector.
No novelty or improvement is assumed. All results, including unfavorable ones,
must be retained. A prototype of delta pull is not the Replicache implementation.

Primary comparison: matched 100-client, 50-KiB, q=0.1/0.5/1 and changed-field
fraction=0.01/0.25/0.9 settings; four methods, five fresh-process trials each.
Methods: all-subscriber delta broadcast; original exact two-action selector;
notification-triggered delta pull with reset; write-through snapshot pull.
Twelve warmup and 84 measured mutations; 180 static trials. Extra absence
conditions q=0.1, fraction=0.25, required freshness every 4 or 12 commits;
four methods, five trials, 40 additional trials. Total 220 trials.

History retains the most recent four complete delta records, not a fixed byte
budget. Within retained coverage the HTTP patch contains only the latest value
of the single mutable field plus its base and target versions, compacting
intermediate writes. Outside coverage it sends a snapshot. Row-version
reconciliation without an operation log is a stronger unimplemented alternative
and must remain an explicit limitation; no log-retention lower bound is claimed.
Broadcast subscribers maintain hidden state; pull clients defer freshness.
The selector retains its original gap-to-snapshot recovery path. Its original
common-base theorem does not cover the absence conditions. All methods receive
the same required-freshness rounds; skipped rounds have no freshness obligation.

Primary metric: actual per-update application-protocol bytes: WebSocket frames
plus HTTP synchronization request and response headers and response bodies.
Headers are recorded verbatim, response bodies are independently reconstructable
and hashed. GET sync requests have no body. Report prior application-payload
boundary separately for comparison to A/B. Exclude bootstrap, handshakes,
teardown, mutation-driver/metrics traffic, TCP/IP, TLS and compression. This is
not total session/network traffic, and no real usage or hard deadline claim.

The driver waits for every notification handler each round, recording install
latency only for required clients. Quiet rounds have no install observations.
The single-writer loopback workload and supplied exact activity are controlled
inputs. These conditions diagnose missing baselines and recovery, not realistic
activity traces, offered load, or multi-host production performance.
