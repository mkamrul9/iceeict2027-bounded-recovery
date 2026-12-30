# Reducing Network Traffic in Collaborative Applications with Targeted Updates and Bounded Recovery

Code, configurations, raw traces, and checks for ICEEICT 2027 paper 2427 by Md. Kamrul Islam.

| Folder | Paper section | Trials |
|---|---|---|
| `stage_A_cache_loading` | IV-A, V-A | 150 |
| `stage_B_activity_selector` | IV-A, V-A | 180 |
| `stage_C_delta_pull` | IV-A, V-A | 220 |
| `stage_D_bounded_recovery` | III, IV-B, IV-C, V-B to V-D | 390 |
| `reviewer_checks` | V-E (added after peer review) | 90 per group, five groups |

The paper and its submission files are in `camera_ready_submission`.

## Raw data

The raw traces are attached to the release as zip files. Unpack each one inside the folder it is named after, so that, for example, `stage_D_bounded_recovery/data/main` exists. Smoke runs and the superseded offered-load runs are included; `AMENDMENT.md` explains which runs the paper uses.

## Check the results

You need Node.js 24.11.1. There are no npm packages to install.

    cd stage_D_bounded_recovery
    node verify.mjs data/main
    node verify.mjs data/corrected-load
    node verify.mjs data/budget-probe
    node --test model.test.mjs

    cd ../reviewer_checks
    node verify.mjs data/deflate-takeover
    node verify.mjs data/deflate-no-takeover
    node crossover.mjs

The verifiers decode the recorded frames, replay the board, and recompute the byte totals. They rewrite `verification.json` and leave the traces alone. `python analyze.py --plots` in Stage D rebuilds the summaries and figures (Python 3.14, NumPy, Matplotlib).

## Recorded boards

The recorded-edit runs use TAWOS version 1.1, https://doi.org/10.5522/04/21308124. The trace files and the runs made from them hold issue text and people's names, so they are not published here. Their selection rule, counts, hashes, and verified results are in `reviewer_checks`. To rebuild the exact same boards, download the dataset and run:

    python extract_tawos.py TAWOS.sql.zip tawos.pkl
    python build_traces.py tawos.pkl traces
    node run.mjs --revision trace --out data/trace

Add `--deflate takeover` or `--deflate no-takeover` for the compressed runs. The files in `traces` should match the hashes in `traces/index.json`.

## Use of AI tools

Generative AI tools assisted with this work. The paper's acknowledgment lists them and what they were used for.
