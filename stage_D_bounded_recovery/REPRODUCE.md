# Reproduce Study D

Use Node.js 24.11.1 (built-in WebSocket and node:sqlite) for the recorded runtime. The experiment has no third-party Node dependencies. Python analysis used Python 3.14, NumPy 2.3.4, and Matplotlib 3.10.7. Plots are written to a `figures` folder inside this directory.

From this directory, independently check the saved evidence:

```text
node verify.mjs data/main
node verify.mjs data/corrected-load
node verify.mjs data/budget-probe
```

These commands verify the frozen source hashes, decode the compressed WebSocket traces, replay authoritative state, check response reconstruction and client version transitions, and reproduce traffic and timing summaries. They rewrite the corresponding verification.json, but do not alter raw traces. All three completed successfully for the supplied data.

Check the recovery model:

```text
node --test model.test.mjs
```

The three tests cover earlier-base reconstruction, create/delete/recreate lifecycle handling, and a field-metadata coverage disadvantage. They passed during implementation.

Regenerate the analysis, plots, and architecture figure:

```text
python analyze.py --plots
python architecture.py
```

`analyze.py` uses all 300 original closed-loop trials, all 60 corrected offered-load trials, and all 30 boundary trials. It excludes the original 60 offered-load runs as documented in AMENDMENT.md, not on the basis of their results. It writes results.json and trial_summary.csv. Do not mix measured latency results from different machines into the supplied analysis.

For an entirely new execution, use fresh output folders; the runner refuses to overwrite existing ones:

```text
node run.mjs --smoke --out data/new-smoke
node run.mjs --out data/new-main
node run.mjs --corrected-load --out data/new-load
node run.mjs --budget-probe --out data/new-boundary
```

The current runner contains the corrected scheduling origin. A new full main matrix therefore already uses the corrected clock; the separate new-load command is only useful when reproducing the archived amendment workflow. The archival source snapshots in each data directory show exactly what generated that dataset. A new analysis must explicitly select its intended datasets rather than silently overwrite or blend the archived observations. Raw trace collection and independent verification can take several minutes.

All socket communication uses loopback on one host; instrumentation IPC is excluded from synchronization totals. Application-session bytes include Upgrade headers, WebSocket frames, bootstrap, hints, requests, acknowledgments, subscriptions, recovery, and close frames. They exclude TCP/IP, TLS, and IPC. Equal history limits apply to JSON-encoded additional recovery state, not the entire process heap.

The saved `postBootstrapBytes` metric subtracts only initial snapshot-frame bytes. It retains setup headers and controls; it must not be described as a fully steady-state or startup-free measurement.
