# Quintet

[![Verify](https://img.shields.io/github/actions/workflow/status/midspiral/quintet-lemmascript/verify.yml?branch=main&label=Verify)](https://github.com/midspiral/quintet-lemmascript/actions/workflows/verify.yml)
[![Live Demo](https://img.shields.io/badge/demo-GitHub%20Pages-4f46e5)](https://midspiral.github.io/quintet-lemmascript/)

A concert-hall **timed seat-hold & FIFO waitlist** reservation app built as a greenfield case study in combining **[Quint](https://quint-lang.org)**, **[LemmaScript](https://github.com/midspiral/LemmaScript)**, and **[`lemmascript-quint`](https://github.com/midspiral/lemmascript-quint)** in the same TypeScript codebase, bridged by a lossless `lemmascript-quint/connect` model-based testing (MBT) harness.

👉 **[Try the live single-page app](https://midspiral.github.io/quintet-lemmascript/)** · **[Read the blog post](BLOG.md)** · **[Follow the tutorial](TUTORIAL.md)**

## The three-layer verification architecture

| Layer | Tool | Target | What it guarantees |
|---|---|---|---|
| **1. Protocol blueprint** | **Quint** | `specs/quintet.qnt` | Multi-actor temporal safety across concurrent shoppers, clock ticks, checkout-vs-expiry races, idempotent confirm retries, cancellations, and cascading FIFO waitlist promotions on a 5-seat ("quintet") row (`SeatConservationInv`, `SeatOwnershipInv`, `ConfirmedBeforeExpiryInv`, `WaitlistUniqueInv`, `NoWastedCapacityInv`). |
| **2. Unbounded pure core** | **LemmaScript → Dafny** | `src/allocator.ts` | **41 Dafny VCs, 0 errors** directly on the production TypeScript for **all** venue sizes `N ≥ 0`, **all** party sizes `k ≥ 1`, and **all** waitlists: `findContiguous` (sound, complete, leftmost), `holdBlock`/`confirmSeats`/`releaseSeats` (frame/disjointness, zero leaked seats, exact conservation & deltas), and `pickNextWaitlisted` (sound, FIFO no-skipping fairness, complete). |
| **3. Implementation refinement** | **`lemmascript-quint/connect` MBT** | `test/mbt.mjs` | Replays Quint `--mbt` ITF traces step-by-step against the **real** `src/boxOffice.ts` + `src/allocator.ts` (**60 traces / 1,860 verified steps**, 0 mismatches), keeping the TypeScript runtime locked to the Quint blueprint. |

See [TUTORIAL.md](TUTORIAL.md) for the hands-on 6-step walkthrough, [TUTORIAL_ASSUME_GUARANTEE.md](TUTORIAL_ASSUME_GUARANTEE.md) for the deeper assume–guarantee refinement tutorial (how `--backend=quint` auto-generates `src/allocator.contracts.qnt`), [METHODOLOGY.md](METHODOLOGY.md) for the workflow overview, and [BLOG.md](BLOG.md) for the full write-up.

## Layout

```
specs/quintet.qnt            Unified Quint protocol spec (imports allocator_contracts directly!)
src/allocator.ts             LemmaScript-verified unbounded seat allocator & waitlist matcher
src/allocator.dfy            Generated Dafny + 6 short inductive lemma bodies (41 VCs, 0 errors)
src/allocator.contracts.qnt  Auto-generated Quint contracts & helpers (`lemmascript-quint`)
src/boxOffice.ts             Stateful TypeScript BoxOffice runtime calling src/allocator.ts
test/mbt.mjs                 Replays Quint --mbt traces via `lemmascript-quint/connect` against real BoxOffice + allocator.ts
test/smoke.mjs               Runtime smoke tests (5-seat & 50-seat venues)
src/App.tsx                  Interactive React/Vite concert-hall playground
TUTORIAL.md, TUTORIAL_ASSUME_GUARANTEE.md, METHODOLOGY.md, BLOG.md
```

## Verify everything

Prerequisites: Node.js ≥ 22, [Quint](https://quint-lang.org) CLI, [Dafny](https://dafny.org) ≥ 4.0, and [LemmaScript](https://github.com/midspiral/LemmaScript) cloned alongside (`../LemmaScript`).

```sh
npm run quint:check               # Quint typecheck + 3 unit scenarios + 2,000-trace simulation
../LemmaScript/tools/check.sh dafny # Regenerate .dfy.gen & verify all 41 Dafny VCs
npm test                          # Runtime smoke tests (5-seat & 50-seat halls)
npm run test:mbt                  # Replay 60 Quint --mbt traces (1,860 steps) against real BoxOffice
npm run verify:all                # Run all four in sequence
```

## Run the interactive playground

```sh
npm install
npm run dev
```

Try the built-in **Demo: Expiry Race** (watch a late checkout lose the race to expiry and auto-promote the waitlist) and **Demo: Cascading Waitlist** (cancel one 3-seat confirmed booking and watch two waitlisted parties promote in FIFO order), or switch to the **15-seat Chamber Hall** / **30-seat Recital Hall** powered by the exact same LemmaScript-verified `src/allocator.ts`.

## Branch `raft`: Replicated Quintet on `raft-lemmascript`

This `raft` branch composes two independently verified LemmaScript + Quint systems into a fault-tolerant, replicated concert-hall box office (**41 Quintet Dafny VCs + 107 Raft Dafny VCs = 148 VCs**):

- **[`src/boxOfficeStateMachine.ts`](src/boxOfficeStateMachine.ts)** — implements `raft-lemmascript/browser`'s `StateMachine` around `BoxOffice` + `allocator.ts`, serializing every seat mutation (`requestHold`, `confirmHold`, `cancelHold`, `tick`, `sweepExpired`, `leaveWaitlist`, `reset`) through Raft's linearizable log and compacting full hall state into §7 Raft snapshots.
- **[`src/App.tsx`](src/App.tsx)** — runs a live 3-node (expandable to 4-node via §6 Joint Consensus) `RaftServer` cluster right in the browser with **Kill / Restart WAL**, **Isolate / Heal**, **Book on Node** (redirects/rejects on isolated minorities), automatic §7 snapshots, and live replica-convergence badges.
- **[`test/raft-boxoffice.test.ts`](test/raft-boxoffice.test.ts)** — multi-node integration tests covering `FileStorage` WAL crash/reload mid-checkout, partition minority rejection, §7 compaction + `InstallSnapshot`, §6 `{s1,s2,s3} → {s2,s3,s4}` membership transfer, and real `HttpTransport` (`node:http`).
- **[`src/boxOffice-cli.ts`](src/boxOffice-cli.ts) & [`scripts/demo-raft-boxoffice.mjs`](scripts/demo-raft-boxoffice.mjs)** — real multi-process HTTP Box Office server and 1-command 4-process OS demo (`SIGKILL` mid-checkout, WAL reload, §7 snapshot, §6 swap):

```sh
npm test           # Smoke tests + multi-node Raft BoxOffice integration tests (FileStorage + HttpTransport)
npm run demo:raft  # Live 4-process OS demo over real TCP/HTTP with SIGKILL, WAL recovery, §7 & §6
```
