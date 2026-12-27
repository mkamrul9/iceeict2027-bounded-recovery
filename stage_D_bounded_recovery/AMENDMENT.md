# Follow-up and scheduler correction after the first D matrix

25 October 2026. The 360-trial main matrix completed and passed independent state/traffic verification. Its source snapshot and every raw result are retained.

## Correction applied to all offered-load methods

Inspection found that the offered-load clock started before initial interest-control exchanges. Targeted methods therefore inherited setup time as an initial schedule deficit, while methods without subscriptions did not. This is an unfair scheduling origin, not evidence of a method's throughput limit. Move the offered clock to immediately after initial connection/interest setup and before the first offered commit. Keep startup/control bytes in session totals.

Rerun all 60 offered-load configurations (both rates, all six methods, all five seeds) into data/corrected-load. Use those runs in the paper. Preserve the 60 earlier offered-load runs under data/main as superseded timing runs, excluded for this disclosed implementation defect. The 300 closed-loop runs are unaffected. Do not select between old/new trials by which result looks better.

## Post-result history-boundary probe

The 512-byte and 2-KiB field-edit cases both covered eight commits and gave almost the same field/row traffic reduction. They did not empirically locate the metadata-coverage boundary. The unit tests demonstrate that field metadata can expire sooner than row metadata under an equal allowance.

Before collecting additional data, specify one intermediate 384-byte allowance for the same field-edit sequence and eight-commit demand gap. This lies between the encoded sizes of eight retained row and field records in this implementation. Execute all six methods and five seeds (30 new trials), preserving every outcome. This is a diagnostic follow-up selected after the first matrix, not a preregistered or representative budget choice. No other scenario parameters change.

The final analyzed D dataset has 390 trials: 300 original closed-loop, 60 corrected offered-load, and 30 boundary probes, totaling 37,440 commits. All 450 completed D trial traces remain available, plus separate smoke runs and the failed sandbox connection attempt. Earlier studies A--C remain unchanged.
