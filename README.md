# Quintet

A concert-hall **timed seat-hold & FIFO waitlist** reservation app built as a greenfield case study in combining **[Quint](https://quint-lang.org)** and **[LemmaScript](https://github.com/midspiral/LemmaScript)** in the same TypeScript codebase, bridged by a **`quint-connect`-style** model-based testing (MBT) harness.

## The three-layer verification architecture

| Layer | Tool | Target | What it guarantees |
|---|---|---|---|
| **1. Protocol blueprint** | **Quint** | `specs/quintet.qnt` | Multi-actor temporal safety across concurrent shoppers, clock ticks, checkout-vs-expiry races, idempotent confirm retries, cancellations, and cascading FIFO waitlist promotions on a 5-seat ("quintet") row (`SeatConservationInv`, `SeatOwnershipInv`, `ConfirmedBeforeExpiryInv`, `WaitlistUniqueInv`, `NoWastedCapacityInv`). |
| **2. Unbounded pure core** | **LemmaScript → Dafny** | `src/allocator.ts` | **41 Dafny VCs, 0 errors** directly on the production TypeScript for **all** venue sizes `N ≥ 0`, **all** party sizes `k ≥ 1`, and **all** waitlists: `findContiguous` (sound, complete, leftmost), `holdBlock`/`confirmSeats`/`releaseSeats` (frame/disjointness, zero leaked seats, exact conservation & deltas), and `pickNextWaitlisted` (sound, FIFO no-skipping fairness, complete). |
| **3. Implementation refinement** | **`quint-connect` MBT** | `test/quint-connect.mjs`, `test/mbt.mjs` | Replays Quint `--mbt` ITF traces step-by-step against the **real** `src/boxOffice.ts` + `src/allocator.ts` (**60 traces / 1,860 verified steps**, 0 mismatches), keeping the TypeScript runtime locked to the Quint blueprint. |

See [TUTORIAL.md](TUTORIAL.md) for the hands-on 6-step walkthrough, [TUTORIAL_ASSUME_GUARANTEE.md](TUTORIAL_ASSUME_GUARANTEE.md) for the deeper three-level assume–guarantee refinement tutorial (with `specs/quintet_abstract.qnt`), [METHODOLOGY.md](METHODOLOGY.md) for the workflow overview, and [BLOG.md](BLOG.md) for the full write-up.

## Layout

```
specs/quintet.qnt       Phase 1: Quint protocol blueprint (5 seats, TTL 2, 3 shoppers)
src/allocator.ts        Phase 2: LemmaScript-verified unbounded seat allocator & waitlist matcher
src/allocator.dfy       Generated Dafny + 6 short inductive lemma bodies (41 VCs, 0 errors)
src/boxOffice.ts        Phase 3: Stateful TypeScript BoxOffice runtime calling src/allocator.ts
test/quint-connect.mjs  Minimal zero-dependency TypeScript quint-connect ITF runner
test/mbt.mjs            Replays Quint --mbt traces against real BoxOffice + allocator.ts
test/smoke.mjs          Runtime smoke tests (5-seat & 50-seat venues)
src/App.tsx             Phase 4: Interactive React/Vite concert-hall playground
METHODOLOGY.md          The Quint + LemmaScript + quint-connect workflow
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
