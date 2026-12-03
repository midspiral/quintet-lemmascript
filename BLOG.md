# Code Against Contracts, Contracts Against the System: Combining LemmaScript, Quint, and `quint-connect`

*A methodology — originally prototyped as `--backend=quint` in LemmaScript and now extracted into the standalone **[`lemmascript-quint`](https://github.com/midspiral/lemmascript-quint)** package — illustrated through **Quintet**, a verified concert-hall seat-hold and FIFO waitlist case study.*

> **Update:** Since this post was first written, the Quint contract emitter, automated mutation tester, and lossless `quint-connect` harness have been extracted into [`lemmascript-quint`](https://github.com/midspiral/lemmascript-quint) (consuming `LemmaScript/main`'s `lsc info --typed --bodies`), and Quintet has been migrated onto it. Read the follow-up overview in [lemmascript-quint: Checking LemmaScript Contracts Against Quint Protocols](https://midspiral.com/blog/lemmascript-quint-checking-lemmascript-contracts-against-quint-protocols/) covering Quintet alongside three newer case studies (**Folio**, **Baton**, and **Runoff**).

---

A great [post by @uehaj](https://x.com/uehaj/status/2118974865512558881) recently summarized the dividing line between **LemmaScript** and **Quint**:

> **LemmaScript** proves whether a *single function* computes correctly.  
> **Quint** checks whether the *entire system* behaves correctly.  
> The dividing line is **a single call** versus **the system’s entire execution**.

Community projects have already started putting both in the same repository ([Companion-Scan#319](https://github.com/companionintelligence/Companion-Scan/pull/319), [CI-Agent-Sync#45](https://github.com/companionintelligence/CI-Agent-Sync/pull/45), [SlopDotCash](https://github.com/SlopDotCash/slopdotcash)). I wanted to build a focused case study from scratch to iron out a repeatable methodology — and ended up uncovering something deeper than running two tools side by side:

> **LemmaScript (Dafny/Lean)** proves your TypeScript code is strong enough for its `//@` contracts (for all unbounded inputs $\forall N, k, M$).  
> **Quint** — importing those contracts directly via a new **`--backend=quint`** emitter — checks whether your `//@` contracts are strong enough for the whole evolving system.  
> **`quint-connect`** locks the stateful TypeScript runtime to the Quint protocol step-by-step.

The case study is [**Quintet**](https://github.com/midspiral/quintet-lemmascript) (`quintet-lemmascript` — [live interactive demo](https://midspiral.github.io/quintet-lemmascript/)): a concert-hall reservation app with contiguous party seating, timed checkout holds, idempotent confirmation retries, and cascading FIFO waitlist promotion.

---

## Lesson 0: When *not* to use Quint

Before building Quintet, I tried retrofitting Quint onto an existing LemmaScript case study (`quorum-lemmascript`, a login-free when2meet-style scheduler). That detour taught me a useful rule of thumb:

**Only reach for Quint when the multi-actor protocol actually has consequential stakes.**

Quorum was deliberately designed so the protocol barely matters — there is no contention, no scarce inventory, and the user has immediate visual feedback right on their availability grid. Bolting a heavy sequence-number/ack protocol onto a forgiving UI app just complicated clean code.

To see both tools genuinely earn their keep, you want a domain with **two hard, non-overlapping halves**:
1. **Consequential temporal & contention stakes (Quint):** checkout racing against hold expiration before a background sweeper runs, duplicate network retries on confirmation, and cancellations cascading into multiple waitlist promotions. Visual feedback cannot undo an oversold seat or a lost hold.
2. **Consequential unbounded spatial & combinatorial logic (LemmaScript):** contiguous block search, seat conservation, frame/disjointness, and FIFO waitlist matching across arbitrary venue sizes ($5, 15, 50, 5{,}000$ seats) that a finite model checker cannot exhaustively explore.

---

## What do we actually mean by "a function" vs. "the system"?

It helps to make "the system" concrete rather than hand-waving about distributed architecture:

- **A single function (`src/allocator.ts`)** sees **one frozen snapshot**: `findContiguous(seats, k)` receives one array `[Free, Held(1), Free, Free, Free]` and a party size `k = 2`. It knows nothing about Alice, Bob, clocks, hold timers, retries, or waitlists.
- **The system (`specs/quintet.qnt` / `src/boxOffice.ts`)** is the **evolving world over time**:
  - **Shared state across steps:** `(now, seats, holds, waitlist, nextHoldId)`.
  - **Multiple independent actors:** Alice, Bob, and Carol calling `requestHold`, `confirmHold` (including duplicate retries), `cancelHold`, and `leaveWaitlist` in arbitrary order.
  - **An uncontrolled environment:** the wall clock (`tick`) advancing independently of the background expiry job (`sweepExpired`), creating real race windows where `now >= expiresAt` before the sweeper runs.
  - **End-to-end properties users care about across every history:**
    - *No double-booking or leaked seats* (`SeatOwnershipInv`)
    - *No hold ever confirms after its deadline, even if the sweeper is late* (`ConfirmedBeforeExpiryInv`)
    - *No waitlisted shopper sits waiting while a big enough block of seats is free* (`NoWastedCapacityInv`)

Notice you **cannot even state** `NoWastedCapacityInv` or `ConfirmedBeforeExpiryInv` inside `findContiguous` — they only come into existence once you wire the pure allocator, the clock, the sweeper, the waitlist, and multiple shoppers together.

---

## The gap in naive Quint + LemmaScript — and how `--backend=quint` closes it

If you come from LemmaScript, your first instinct when looking at Quint is healthy skepticism:

> *"In LemmaScript, `lsc` compiles my actual TypeScript directly into Dafny — the code **is** the model. With Quint, I write a separate `.qnt` file by hand. Do my LemmaScript `//@` contracts even connect to Quint, or am I just duplicating my helpers twice?"*

This led to the main technical idea of this case study: **a `--backend=quint` emitter ([`tools/src/quint-emit.ts`](https://github.com/midspiral/LemmaScript/blob/quint/tools/src/quint-emit.ts) on the [`quint` branch of LemmaScript](https://github.com/midspiral/LemmaScript/tree/quint)) that compiles LemmaScript’s Typed IR directly into a Quint contract module (`src/allocator.contracts.qnt`).**

Why emit Quint from **LemmaScript contracts** rather than arbitrary TypeScript function bodies? Because Quint (like TLA+) intentionally forbids general recursion — while LemmaScript’s `//@ requires` and `//@ ensures` are *already* bounded first-order logic over finite collections!

Given `src/allocator.ts`, `lsc check --backend=quint src/allocator.ts` automatically generates `src/allocator.contracts.qnt` and runs `quint typecheck` on it:

- **Types:** `Seat = Free | Held({ holdId: int }) | Confirmed({ holdId: int })`, `WaitEntry = { user: str, partySize: int }`, plus generated tag tests (`Seat_is_free`, `Seat_is_held`, …) and total field projections (`Seat_holdId`).
- **Non-recursive pure helpers:** definitional contracts (`\result === E` → `isFreeBlock`) and structural list folds (`countFree`, `countHeld`, `countConfirmed`, `makeFreeSeats`, `holdBlock`, `confirmSeats`, `releaseSeats`) lowered cleanly to Quint `foldl`.
- **Precondition & postcondition predicates:** `<fn>_requires` from `//@ requires` and `<fn>_ensures` from `//@ ensures` — including bounded quantifiers and disjunctive frame ranges:

```quint
// Auto-generated in src/allocator.contracts.qnt from src/allocator.ts!
pure def holdBlock_requires(seats: List[Seat], start: int, k: int, holdId: int): bool =
  ((0 <= start)) and ((0 <= k)) and (((start + k) <= seats.length())) and
  (start.to(((start + k) - 1)).forall(j => Seat_is_free(seats[j])))

pure def findContiguous_ensures(seats: List[Seat], k: int, res: int): bool =
  (((k <= 0) implies (res == (-1)))) and
  (((res == (-1)) or ((0 <= res) and ((res + k) <= seats.length())))) and
  (((res >= 0) implies isFreeBlock(seats, res, k))) and
  (((res >= 0) implies 0.to((res - 1)).forall(s => not(isFreeBlock(seats, s, k))))) and
  ((((k > 0) and (res == (-1))) implies 0.to((seats.length() - k)).forall(s => not(isFreeBlock(seats, s, k)))))

// Nondeterministic contract oracle: ALL return values permitted by findContiguous's //@ ensures!
pure def findContiguous_valid(seats: List[Seat], k: int): Set[int] =
  Set((-1)).union(0.to((seats.length() - k))).filter(_r => findContiguous_ensures(seats, k, _r))
```

Notice what `findContiguous_valid` gives you: **Quint never writes a search loop for `findContiguous` or `pickNextWaitlisted` at all.** It executes your LemmaScript `//@ ensures` contract directly as a nondeterministic oracle!

---

## The 10 ms live test: Quint catches a *too-weak* LemmaScript contract

In Hoare-logic verification (Dafny / Lean / LemmaScript), the classic blind spot is **spec weakness**: writing an under-specified `//@ ensures` that passes the prover with `0 errors` but isn’t strong enough for the rest of the application.

Try commenting out ONE line — the completeness postcondition of `findContiguous` — in [`src/allocator.ts`](src/allocator.ts):

```ts
// //@ ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
```

Now regenerate `src/allocator.contracts.qnt` and run Quint (`npm run quint:check`):
- A weaker `findContiguous` contract is *strictly easier* for Dafny to verify on `findContiguous` itself.
- In `src/allocator.contracts.qnt`, without completeness, `findContiguous_valid(seats, k)` now **includes `-1` even when free seats exist**.
- **`quint run` immediately fails `NoWastedCapacityInv` in 10 milliseconds:**

```text
[violation] Found an issue (10ms at 200 traces/second).
Use --seed=0x8c --backend=typescript to reproduce.
error: Invariant violated
```

Quint mechanically caught that the LemmaScript contract in `src/allocator.ts` was no longer strong enough to sustain the system invariant.

---

## Two levels of description with zero duplication (`specs/quintet.qnt`)

One subtle tension shows up as soon as you combine abstract protocol verification with model-based testing:
- **At the abstract protocol level (Level 0),** the box office shouldn’t care *which* valid free block `findContiguous` returns (leftmost, rightmost, best-fit) — only that it is **sound and complete**.
- **At the `quint-connect` MBT level (Level 1),** comparing `implState === specState` after every step requires a **deterministic** tie-breaker (`leftmost` + `FIFO`) so Quint and TypeScript pick the same seats.

Quint’s **parameterized modules** let us express *both* levels in [`specs/quintet.qnt`](specs/quintet.qnt) with **zero** duplicated protocol or allocator code:

```quint
module quintet_protocol {
  import allocator_contracts.* from "../src/allocator.contracts"
  const chooseStart: (List[Seat], int) => Set[int]
  ...
  action requestHold(u: str, k: int): bool = {
    val valid = chooseStart(seats, k)
    all {
      not(userInWaitlist(waitlist, u)),
      valid.size() > 0,
      nondet start = valid.oneOf()
      if (start >= 0) {
        val reqOk = holdBlock_requires(seats, start, k, hid)
        val nextSeats = holdBlock(seats, start, k, hid)
        val ensOk = holdBlock_ensures(seats, start, k, hid, nextSeats)
        ...
      } else { ... }
    }
  }
}

// Level 0 (~8 lines): ANY sound & complete allocator (no tie-breaker!)
module quintet_abstract {
  import allocator_contracts.* from "../src/allocator.contracts"
  pure def anyValidStart(seats: List[Seat], k: int): Set[int] = {
    val starts = seats.indices().filter(i => isFreeBlock(seats, i, k))
    if (starts.size() > 0) starts else Set(-1)
  }
  import quintet_protocol(chooseStart = anyValidStart).*
}

// Level 1 (~5 lines + tests): LemmaScript's auto-generated `findContiguous_valid` oracle
module quintet {
  import allocator_contracts.* from "../src/allocator.contracts"
  import quintet_protocol(chooseStart = findContiguous_valid).*
}
```

- `npm run quint:abstract` runs Level 0 (`--main=quintet_abstract`): **2,000 traces × 30 steps, 0 violations**, with `nonLeftmostPlacementWitness` firing in **~99% of traces** — proving the protocol holds for *any* sound-and-complete allocator.
- `npm run quint:check` runs Level 1 (`--main=quintet`): **3/3 `quint test` scenarios pass (88 ms)** and **2,000 traces × 30 steps pass `SafetyInv` (including `LemmaScriptContractsInv`) with 0 violations**, hitting:
  - `fullHouseWitness`: **111 / 2,000** traces (5.55%)
  - `cascadedPromotionWitness`: **75 / 2,000** traces (3.75%)
  - `expiredConfirmRaceWitness`: **115 / 2,000** traces (5.75%)

---

## Proving the unbounded core in LemmaScript (`src/allocator.ts`)

Quint checked the 5-seat chamber row (*a quintet*). [`src/allocator.ts`](src/allocator.ts) proves the *exact* production TypeScript functions for **all** venue sizes $N \ge 0$, **all** party sizes $k \ge 1$, and **all** waitlist lengths $M \ge 0$:

- **`findContiguous(seats, k)`:** soundness (`isFreeBlock`), leftmost optimality, and completeness (`-1` proves *no* contiguous block exists anywhere).
- **`seatConservation` & `holdBlock` / `confirmSeats` / `releaseSeats`:** exact conservation (`countFree + countHeld + countConfirmed === seats.length`), frame/disjointness (untouched seats remain equal), zero leaked seats on release (`countOwnedBy === 0`), and exact delta laws.
- **`pickNextWaitlisted(seats, waitlist)`:** soundness, FIFO fairness (no earlier eligible party is ever skipped), and completeness.

```sh
$ ../LemmaScript/tools/check.sh dafny
Generated: .../quintet-lemmascript/src/allocator.dfy.gen
Running dafny verify...

Dafny program verifier finished with 41 verified, 0 errors
```

Three seconds, zero `assume`, zero axioms, and ~20 lines of textbook induction in [`src/allocator.dfy`](src/allocator.dfy). And because the contracts are **uniquely determining**, you can later replace `findContiguous` with an $O(N)$ sliding-window loop behind the exact same `//@ ensures` contract without changing a single line of Quint or `BoxOffice`.

---

## Locking the runtime shell with `quint-connect` (`test/mbt.mjs`)

[`src/boxOffice.ts`](src/boxOffice.ts) is a ~150-line TypeScript runtime mirroring the 6 Quint actions while calling the LemmaScript-verified `src/allocator.ts`. Inspired by [`quint-co/quint-connect`](https://github.com/quint-co/quint-connect) (Rust), [`test/quint-connect.mjs`](test/quint-connect.mjs) (~100 lines of zero-dependency ESM) spawns `quint run specs/quintet.qnt --mbt --out-itf=...`, decodes ITF JSON traces, replays each `mbt::actionTaken` + `mbt::nondetPicks` against `new BoxOffice(5, 2)`, and asserts exact state equality at every step:

```sh
$ npm run test:mbt
ok   quint-connect MBT: replayed 60 traces (1860 verified steps) against real BoxOffice + verified allocator.ts
     action coverage: {
  init: 60,
  requestHold: 525,
  cancelHold: 308,
  tick: 456,
  confirmHold: 429,
  leaveWaitlist: 48,
  sweepExpired: 34
}
```

1,860 real TypeScript state transitions, 0 mismatches — and [`test/smoke.mjs`](test/smoke.mjs) plus the interactive React playground ([`src/App.tsx`](src/App.tsx)) run that exact same `BoxOffice` + `allocator.ts` on 5-, 15-, 30-, and 50-seat halls.

---

## Why every layer earns its keep

| Bug class | Concrete example in Quintet | LemmaScript (Dafny) | Quint (`--backend=quint`) | `quint-connect` (`mbt.mjs`) |
|---|---|---|---|---|
| **Protocol / temporal race** | `confirmHold` forgets `now < h.expiresAt`, confirming an expired hold before `sweepExpired` runs. | Passes — `confirmSeats` obeys its single-call spec. | **Catches immediately** (`ConfirmedBeforeExpiryInv`). | Catches if spec has the guard and code omits it. |
| **Under-specified LemmaScript contract** | Delete `completeness` from `findContiguous`’s `//@ ensures` in `src/allocator.ts`. | Passes — weaker contract is easier to prove! | **Catches in 10 ms** (`NoWastedCapacityInv`). | Passes if TS body still happens to be complete. |
| **Unbounded algorithmic bug** | Off-by-one in `findContiguous` / `pickNextWaitlisted` triggering past 5 seats or on edge sizes. | **Catches statically for all $N, k, M$** (Dafny VC fails). | Passes on 5-seat finite model. | Passes on 5-seat MBT traces. |
| **Model–code drift in shell** | `BoxOffice.confirmHold` forgets `promoteWaitlist()` on `expiredOnConfirm`. | Passes — `allocator.ts` is untouched. | Passes — `quintet.qnt` still promotes. | **Catches immediately** with step-level diff. |

---

## Honest limits & trust boundary

To keep the claims grounded:
- **List-returning helpers in `--backend=quint`:** scalar/index contracts compile cleanly into nondeterministic `.filter(...)` oracles (`findContiguous_valid`), whereas list-returning helpers (`makeFreeSeats`, `holdBlock`, `confirmSeats`, `releaseSeats`) rely on recognizing structural fold/map/slice patterns (more complex imperative loops still fall back to checking `<fn>_ensures`).
- **Cascading promotions in `quintet_abstract`:** `requestHold` exercises the parameterized `chooseStart(seats, k).oneOf()`, while `promoteWaitlist` currently calls the deterministic `findContiguous` selector inside `foldl`.
- **Empirical vs. deductive shell refinement:** `allocator.ts` is deductively proved for all $N$; `boxOffice.ts` is empirically locked to `specs/quintet.qnt` across 60 traces / 1,860 steps on $N = 5$; the React DOM (`src/App.tsx`) and any real network/database deployment sit outside the proof boundary.

---

## Where this went next: `lemmascript-quint` & more case studies

The prototype `--backend=quint` emitter and zero-dependency `quint-connect` runner built for Quintet have since evolved into the standalone **[`lemmascript-quint`](https://github.com/midspiral/lemmascript-quint)** package ([introductory blog post](https://midspiral.com/blog/lemmascript-quint-checking-lemmascript-contracts-against-quint-protocols/) · [plain-English translation spec](https://github.com/midspiral/lemmascript-quint/blob/main/TRANSLATION.md)), adding automated clause & sub-conjunct mutation testing (`mutate`), lossless `bigint`/`Set`/`Map` async model-based testing (`lemmascript-quint/connect`), and exhaustive TLC verification (`verify`).

Quintet is now one of four apps verified continuously against `lemmascript-quint`:

- [**Quintet**](https://github.com/midspiral/quintet-lemmascript) ([live demo](https://midspiral.github.io/quintet-lemmascript/)) — contiguous seat holds & FIFO waitlist (this post).
- [**Folio**](https://github.com/midspiral/folio-lemmascript) ([folio.lemmascript.app](https://folio.lemmascript.app/)) — offline-first CRDT shared checklist on Cloudflare Workers + IndexedDB; async `Sync` MBT caught a real production TOCTOU bug in `Sync.send()`.
- [**Baton**](https://github.com/midspiral/baton-lemmascript) ([live demo](https://midspiral.github.io/baton-lemmascript/)) — lease-based job queue with monotonic fencing tokens, interactive step-by-step playbooks, and sub-conjunct mutation on `canAcceptToken`.
- [**Runoff**](https://github.com/midspiral/runoff-lemmascript) ([runoff.lemmascript.app](https://runoff.lemmascript.app/)) — live Instant-Runoff Voting group poll app on Cloudflare Workers + SQLite Durable Objects, with `Set`/4-variant ADT contracts and 100% exhaustive TLC verification.

---

## Explore further

- Step-by-step hands-on walkthrough: [TUTORIAL.md](TUTORIAL.md)
- Deep dive on the assume–guarantee seam & refinement levels: [TUTORIAL_ASSUME_GUARANTEE.md](TUTORIAL_ASSUME_GUARANTEE.md)
- Run the entire stack in one command:

```sh
npm run verify:all
```
