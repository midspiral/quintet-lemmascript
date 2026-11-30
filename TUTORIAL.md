# Tutorial: Step-by-Step Verification with Quint, LemmaScript, and `quint-connect`

This tutorial walks through every step of the **Quint + LemmaScript + `quint-connect`** workflow used to build **Quintet** (`quintet-lemmascript`), showing the exact command to run at each step to confirm correctness — and explaining honestly how `specs/quintet.qnt` connects to the LemmaScript-verified TypeScript in `src/allocator.ts`.

---

## Prerequisites

Verify your local toolchain before starting (from the `quintet-lemmascript` directory):

```sh
node --version          # >= 22 (native TypeScript execution for test/*.mjs)
quint --version         # >= 0.30 (tested with 0.32.0)
dafny --version         # >= 4.0
ls ../LemmaScript/tools/check.sh
```

> **Offline note:** `quint run` defaults to `--backend=rust`, which downloads a Rust evaluator binary on first run. Every command below passes `--backend=typescript` so it runs 100% offline with zero extra downloads.

---

## First: How does `specs/quintet.qnt` actually connect to LemmaScript (`src/allocator.ts`)?

If you come from LemmaScript, it is natural to feel a little uneasy about Quint:
- In **LemmaScript**, `lsc` compiles your actual TypeScript file (`src/allocator.ts`) directly into Dafny (`src/allocator.dfy.gen`) and checks that `src/allocator.dfy` never deletes a generated line. **The code *is* the model.**
- In **Quint**, `specs/quintet.qnt` is a **separate file written by hand**. Quint cannot import `src/allocator.ts`, and LemmaScript cannot import `specs/quintet.qnt`.

So how are they actually connected — and where is the seam?

```
specs/quintet.qnt                        src/allocator.ts
  (multi-actor protocol, 5 seats)          (production TS, ALL N >= 0)
  - 6 protocol actions                     - findContiguous
  - 5 pure helper mirrors                  - holdBlock / confirmSeats / releaseSeats
  - 5 safety invariants                    - pickNextWaitlisted
         │                                        │
         │ quint run --mbt                        │ ../LemmaScript/tools/check.sh dafny
         ▼                                        ▼
  ITF execution traces                    src/allocator.dfy
  (action + nondetPicks + state)          (41 Dafny VCs, 0 errors, ∀ N, k, M)
         │                                        ▲
         │ test/mbt.mjs (quint-connect)           │ imported & called directly
         ▼                                        │
  Replays traces against ──▶ src/boxOffice.ts ────┘
  and diffs EVERY state       (thin stateful shell)
```

There are **three concrete links** holding this together — and **one honest gap** to keep in mind:

1. **Link 1 — Uniquely-determining (functional) contracts in LemmaScript.**
   This is the most important methodological discipline. In `src/allocator.ts`, we do *not* write loose partial specs like *"returns some free block."* Instead, every pure helper has a **complete, deterministic characterization** that pins down a **unique** mathematical function for *all* $N, k, M$:
   - `findContiguous(seats, k)`: sound (`isFreeBlock`) + **leftmost** (no earlier block fits) + **complete** (`-1` iff no block exists). Only one function satisfies all three.
   - `holdBlock` / `confirmSeats` / `releaseSeats`: exact pointwise value on modified indices + exact frame (`result[i] === seats[i]`) everywhere else. Only one function satisfies this.
   - `pickNextWaitlisted(seats, waitlist)`: sound + **FIFO leftmost** (no earlier entry fits) + **complete**. Only one function satisfies all three.

   Because the LemmaScript contracts uniquely determine each helper, the Quint mirror in `specs/quintet.qnt` and the verified TypeScript in `src/allocator.ts` are not two loosely related heuristics — they specify the **exact same mathematical functions**.

2. **Link 2 — Step-by-step trace replay (`quint-connect`) through `BoxOffice`.**
   When `test/mbt.mjs` replays Quint’s ITF traces against `new BoxOffice(5, 2)`, **every single action** executes the real `src/boxOffice.ts` calling the real `src/allocator.ts` — and compares `(now, nextHoldId, seats, holds, waitlist)` against Quint’s trace state after **every step**.
   - If `src/allocator.ts` disagreed with `specs/quintet.qnt`’s mirrors (say, picking the *rightmost* free block instead of leftmost, or skipping FIFO order), `npm run test:mbt` would fail immediately with an exact step diff.
   - If `src/boxOffice.ts` called `src/allocator.ts` with wrong arguments or forgot to invoke `promoteWaitlist()`, `npm run test:mbt` would fail immediately.

3. **Link 3 — Complementary domains (small-domain interleavings + unbounded spatial proofs).**
   - `quint-connect` verifies model↔code conformance on the 5-seat finite domain across 1,860 steps.
   - LemmaScript proves that the *exact same* `src/allocator.ts` functions called during those 1,860 steps keep obeying their uniquely-determining contracts when you scale `BoxOffice` to 15, 50, or 5,000 seats.

4. **The honest gap (no overselling):**
   There is **no static compiler** checking `specs/quintet.qnt` against `src/allocator.ts` or `src/boxOffice.ts`. Conformance between the `.qnt` file and the TypeScript runtime is checked *empirically* by `quint-connect` (60 traces / 1,860 steps), not by a deductive refinement proof. Keeping the Quint helpers tiny, the LemmaScript contracts uniquely determining, and `BoxOffice` a 1-to-1 structural mirror of the 6 Quint actions is what makes that seam easy to audit and hard to break.

> **Want to go deeper on this seam?** See [TUTORIAL_ASSUME_GUARANTEE.md](TUTORIAL_ASSUME_GUARANTEE.md) — `specs/quintet.qnt` now directly imports `src/allocator.contracts.qnt`, auto-generated from `src/allocator.ts` by LemmaScript’s `--backend=quint` compiler, with zero duplicated allocator code and live 10 ms detection if you weaken a LemmaScript `//@ ensures` contract.

---

## Step 1: Design & verify the protocol blueprint in Quint (`specs/quintet.qnt`)

**Goal:** Nail down the multi-actor, time-dependent protocol *before* writing the stateful runtime.

In `specs/quintet.qnt`, we define:
- **Small finite domain:** `NUM_SEATS = 5`, `HOLD_TTL = 2`, `USERS = Set("alice", "bob", "carol")`, `PARTY_SIZES = Set(1, 2, 3)`.
- **State variables:** `now`, `seats`, `holds`, `waitlist`, `nextHoldId` (plus 3 ghost counters for witnesses).
- **6 actions:** `requestHold`, `confirmHold`, `cancelHold`, `tick`, `sweepExpired`, `leaveWaitlist`. Notice that `tick` advances `now` *without* sweeping expired holds, so `confirmHold` can realistically race against expiry.
- **5 invariants (`SafetyInv`):** `SeatConservationInv`, `SeatOwnershipInv`, `ConfirmedBeforeExpiryInv`, `WaitlistUniqueInv`, `NoWastedCapacityInv`.
- **3 non-vacuity witnesses:** `fullHouseWitness`, `cascadedPromotionWitness`, `expiredConfirmRaceWitness`.
- **3 deterministic `run` scenarios:** `checkoutVsExpiryPromotesWaitlistTest`, `cascadingWaitlistPromotionTest`, `idempotentConfirmRetryTest`.

### Commands to confirm Step 1

1. **Typecheck & effect-check the spec:**
   ```sh
   quint typecheck specs/quintet.qnt
   ```
   *Expected:* exits `0` with no output. (Catches type mismatches, effect violations, and subtle mistakes like using unordered `Set.fold` where ordered `List.foldl` is required.)

2. **Run deterministic protocol scenarios:**
   ```sh
   quint test specs/quintet.qnt --backend=typescript
   ```
   *Expected:*
   ```text
     quintet
       ok checkoutVsExpiryPromotesWaitlistTest passed 1 test(s)
       ok cascadingWaitlistPromotionTest passed 1 test(s)
       ok idempotentConfirmRetryTest passed 1 test(s)
     3 passing
   ```

3. **Simulate 2,000 random traces × 30 steps and verify witnesses fire:**
   ```sh
   quint run specs/quintet.qnt \
     --backend=typescript \
     --invariant=SafetyInv \
     --witnesses fullHouseWitness cascadedPromotionWitness expiredConfirmRaceWitness \
     --max-steps=30 --max-samples=2000 --seed=0x42 --verbosity=1
   ```
   *Expected:*
   ```text
   [ok] No violation found (...).
   Witnesses:
   fullHouseWitness was witnessed in 121 trace(s) out of 2000 explored (6.05%)
   cascadedPromotionWitness was witnessed in 82 trace(s) out of 2000 explored (4.10%)
   expiredConfirmRaceWitness was witnessed in 107 trace(s) out of 2000 explored (5.35%)
   ```
   Checking the witness counts is essential — it confirms `SafetyInv` wasn’t passing vacuously because interesting races never happened.

*(All three commands are bundled in `npm run quint:check`.)*

### Sanity check: confirm Quint actually catches a protocol bug
Temporarily weaken line 220 of `specs/quintet.qnt` (`confirmHold`) from `if (h.status == Active and now < h.expiresAt)` to `if (h.status == Active)` (forgetting the expiry check on checkout) and re-run `npm run quint:check`. Quint immediately fails `ConfirmedBeforeExpiryInv` and prints a concrete counterexample trace. Revert the edit when done.

---

## Step 2: Implement & prove the unbounded core in LemmaScript (`src/allocator.ts`)

**Goal:** Implement the real TypeScript spatial/combinatorial functions that Quint only modeled on 5 seats, and prove their uniquely-determining contracts for **all** `seats.length >= 0`, `k >= 1`, and `waitlist.length >= 0`.

In `src/allocator.ts` (registered in `LemmaScript-files.txt`), every exported function carries `//@ verify` and its Hoare contract:
- **Counters & conservation:** `countFree`, `countHeld`, `countConfirmed`, `countHeldBy`, `countOwnedBy`, `seatConservation`
- **Contiguous block search:** `isFreeRun`, `isFreeBlock`, `findContiguousFrom`, `findContiguous`
- **Seat transitions:** `makeFreeSeats`, `holdBlock`, `confirmSeats`, `releaseSeats`
- **FIFO waitlist matcher:** `pickNextWaitlistedFrom`, `pickNextWaitlisted`

When you first run LemmaScript on a new `.ts` file, it generates `src/allocator.dfy.gen` and initializes `src/allocator.dfy`. For pure recursive functions whose `//@ ensures` require induction (`isFreeRun`, `isFreeBlock`, `findContiguousFrom`, `findContiguous`, `pickNextWaitlistedFrom`, `pickNextWaitlisted`), you fill in the short inductive lemma bodies directly in `src/allocator.dfy`. LemmaScript’s gen-diff check guarantees `src/allocator.dfy` is strictly an **additions-only superset** of `src/allocator.dfy.gen`, so the proof file can never drift from `src/allocator.ts`.

### Command to confirm Step 2

```sh
../LemmaScript/tools/check.sh dafny
```
*Expected:*
```text
Generated: .../quintet-lemmascript/src/allocator.dfy.gen
Running dafny verify...

Dafny program verifier finished with 41 verified, 0 errors
```

### Sanity check: confirm LemmaScript catches bugs Quint cannot see
Temporarily introduce an off-by-one in `findContiguousFrom` in `src/allocator.ts` (e.g., change `if (start + k > seats.length)` to `if (start + k >= seats.length)` — or only break it when `seats.length > 5`) and re-run `../LemmaScript/tools/check.sh dafny`. Dafny immediately rejects `findContiguousFrom_ensures` statically — even for a bug that only triggers past Quint’s 5-seat model! Revert the edit when done.

---

## Step 3: Build the thin runtime shell (`src/boxOffice.ts`)

**Goal:** Write the production stateful runtime by translating each of the 6 Quint actions 1-to-1 into methods on `BoxOffice`, while delegating every seat and waitlist calculation to the LemmaScript-verified `src/allocator.ts`:

| Quint action (`specs/quintet.qnt`) | TypeScript method (`src/boxOffice.ts`) | Verified calls (`src/allocator.ts`) |
|---|---|---|
| `init` | `new BoxOffice(numSeats, holdTtl)` | `makeFreeSeats` |
| `requestHold(u, k)` | `requestHold(user, partySize)` | `findContiguous`, `holdBlock` |
| `confirmHold(hid)` | `confirmHold(holdId)` | `confirmSeats`, `releaseSeats`, `pickNextWaitlisted`, `findContiguous`, `holdBlock` |
| `cancelHold(hid)` | `cancelHold(holdId)` | `releaseSeats`, `pickNextWaitlisted`, `findContiguous`, `holdBlock` |
| `tick` | `tick()` | *(clock only)* |
| `sweepExpired` | `sweepExpired()` | `releaseSeats`, `pickNextWaitlisted`, `findContiguous`, `holdBlock` |
| `leaveWaitlist(u)` | `leaveWaitlist(user)` | *(queue removal)* |

Notice that `BoxOffice` accepts *any* `(numSeats, holdTtl)` — `(5, 2)` for Quint MBT, `(15, 4)` or `(50, 5)` for larger halls.

### Commands to confirm Step 3

1. **Run the runtime smoke tests (both 5-seat races and a 50-seat hall):**
   ```sh
   npm test
   ```
   *Expected:* 12 `ok` lines ending with `done`, covering checkout-vs-expiry, idempotent confirm retries, and cascading FIFO promotion on a 50-seat venue.

2. **Typecheck the TypeScript core & runtime:**
   ```sh
   ../LemmaScript/node_modules/.bin/tsc --noEmit --strict \
     --target ES2022 --module ESNext --moduleResolution bundler \
     --lib ES2022,DOM src/allocator.ts src/boxOffice.ts
   ```
   *(Or `npm run typecheck` after `npm install`.)*  
   *Expected:* exits `0` with no errors.

---

## Step 4: Lock model and code together with `quint-connect` (`test/mbt.mjs`)

**Goal:** Prove empirically that `src/boxOffice.ts` + `src/allocator.ts` actually refines `specs/quintet.qnt` — and catch any drift between the Quint model and the TypeScript code.

How `test/quint-connect.mjs` and `test/mbt.mjs` work:
1. `generateTraces()` runs:
   ```sh
   quint run specs/quintet.qnt --backend typescript --mbt \
     --n-traces 60 --max-samples 60 --max-steps 30 --seed 0x42 \
     --invariant SafetyInv --out-itf <tmp>/trace_{seq}.itf.json
   ```
2. Each trace JSON contains an array of states, each tagged with `mbt::actionTaken` (e.g. `"confirmHold"`) and `mbt::nondetPicks` (e.g. `{ hid: { tag: "Some", value: { "#bigint": "1" } } }`).
3. `test/mbt.mjs` instantiates a fresh `new BoxOffice(5, 2)` per trace, dispatches each decoded action to `BoxOffice`, and after **every single step** asserts exact JSON equality between Quint’s decoded state and `BoxOffice.getSnapshot()` on `(now, nextHoldId, seats, holds, waitlist)`.

### Command to confirm Step 4

```sh
npm run test:mbt
```
*Expected:*
```text
ok   quint-connect MBT: replayed 60 traces (1860 verified steps) against real BoxOffice + verified allocator.ts
     action coverage: {
  init: 60,
  requestHold: 491,
  tick: 498,
  confirmHold: 429,
  cancelHold: 285,
  leaveWaitlist: 57,
  sweepExpired: 40
}
```
Check the **action coverage** printout: every single action in `specs/quintet.qnt` was exercised dozens to hundreds of times against the real TypeScript code with zero state mismatches.

### Sanity check: confirm `quint-connect` catches model–code drift
In `src/boxOffice.ts`, temporarily comment out `const promoted = this.promoteWaitlist()` inside the `if (this.now >= h.expiresAt)` branch of `confirmHold` (replacing it with `const promoted: Hold[] = []`):
- `npm run quint:check` → still passes (the `.qnt` spec is unchanged).
- `../LemmaScript/tools/check.sh dafny` → still passes (`src/allocator.ts` is unchanged).
- `npm run test:mbt` → **fails immediately** with the exact trace number, step index, action (`confirmHold`), and spec-vs-impl state diff!

Revert the edit when done.

---

## Step 5: Run the interactive React UI (`src/App.tsx`)

**Goal:** Exercise the verified engine interactively across multiple venue sizes.

```sh
npm install
npm run dev
```

Open the local Vite URL and try:
1. **Demo: Expiry Race** — puts Alice’s hold past its deadline (`t = 2`, unswept) while Carol waits for 3 seats; click **Confirm** on hold `#1` to watch checkout lose the race and auto-promote Carol.
2. **Demo: Cascading Waitlist** — fills all 5 seats, waitlists Carol (2) and Dana (1); click **Cancel** on Alice’s hold `#1` to watch both promote in FIFO order.
3. **Chamber Hall (15 seats) / Recital Hall (30 seats)** — scales past Quint’s 5-seat model while the live conservation bar (`free + held + confirmed = N`) remains backed by LemmaScript’s unbounded proofs in `src/allocator.ts`.

---

## Step 6: One-command full verification gate

Run the entire verification stack in sequence (suitable for CI):

```sh
npm run verify:all
```

This executes, in order:
1. `npm run quint:check` — Quint typecheck, 3 `quint test` scenarios, and 2,000-trace simulation of `SafetyInv` + 3 witnesses.
2. `npm test` — runtime smoke tests on 5-seat and 50-seat halls.
3. `npm run test:mbt` — 60-trace / 1,860-step `quint-connect` MBT replay against real `BoxOffice` + `allocator.ts`.
4. `../LemmaScript/tools/check.sh dafny` — LemmaScript `.dfy.gen` regeneration, additions-only diff guard, and 41 Dafny VCs verified with 0 errors.

| Check | Confirms |
|---|---|
| `npm run quint:check` | Multi-actor protocol safety & non-vacuity on 5 seats |
| `../LemmaScript/tools/check.sh dafny` | Unbounded allocator & FIFO waitlist correctness on real TS for all $N, k, M$ |
| `npm run test:mbt` | Real `BoxOffice` + `allocator.ts` matches `specs/quintet.qnt` step-for-step |
| `npm test` | End-to-end runtime sanity at both small (5) and large (50) venue sizes |
