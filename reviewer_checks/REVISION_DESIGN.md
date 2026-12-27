# Checks added for the camera-ready revision

Written on 28 December 2026, before any of these runs or replays were executed.
Nothing in the original Stage D dataset is changed or re-selected.

## R1. Recorded trace
Source: TAWOS v1.1 (DOI 10.5522/04/21308124), public Jira histories.
- A board is one sprint: the issues whose Sprint_ID is that sprint.
- Board fields: title, description, status, priority, assignee, points.
- A commit is one recorded change to one of those fields, or one recorded issue
  creation, in time order, from the sprint start to its completion (or end) date.
  Field changes that leave the value unchanged are skipped.
- Starting values are recovered backwards from the change log.
- A sprint is eligible if it has at least 96 such commits and 10 to 200 issues.
- Selection: the five projects with the most eligible sprints; within each, the
  most recent eligible sprint. Use its first 96 commits. No sprint is replaced
  after results are seen.
- Everything else matches Fields/8: 24 clients, 25% interest, demand every eight
  commits, six methods, budgets of 384 B, 512 B and 2 KiB. The five sprints take
  the place of the five seeds. Client absence is still our schedule, because the
  tracker does not record reads.

## R2. Compression
Rerun Fields/8 at 384 B, 512 B and 2 KiB, six methods and five seeds, with
permessage-deflate (RFC 7692), zlib level 6, on every server message. Run it with
context takeover and without it. Client messages stay uncompressed, because the
Node.js client does not compress what it sends. The recorded trace is also run
with context takeover.

## R3. Crossover scaling
Replay the unmodified History code, without sockets, on boards of 24, 96 and 384
rows. Between two visits a third of the rows (as in Fields/8) are edited, in 1, 3
or 6 fields each. Report the smallest budget that keeps the client covered.

Only traffic, coverage and response sizes are used from R1 and R2. They are fixed
by the closed-loop schedule, so runs may execute side by side. No latency from
these runs is reported.

## Changes made while running (28 December 2026)
- Added after the other groups had finished: the recorded trace without context
  takeover, so both workloads have the same three compression settings.
- Two early attempts at the compression groups stopped partway. One hit a time
  limit set by the operator. In the others the operating system gave the server a
  port that web clients refuse (port 6000 in the logged case), so the service now
  skips refused ports. Every group reported in the paper is one complete run;
  no completed trial was dropped because of its result.
