# Deep-Dive Tutorial: Assume–Guarantee Refinement Across Quint and LemmaScript

> Companion to [TUTORIAL.md](TUTORIAL.md). Read `TUTORIAL.md` first for the hands-on 6-step workflow; read this guide to understand **how the LemmaScript `//@` contracts themselves serve as the formal reasoning interface between Quint and TypeScript**, using classic *levels of description* (Abrial’s Event-B / Lamport’s refinement mappings).

---

## The question this tutorial answers

After running [TUTORIAL.md](TUTORIAL.md), a sharp question comes up:

> *"At runtime, `test/mbt.mjs` only executes the TypeScript code — LemmaScript’s `//@` contracts are erased comments. And `specs/quintet.qnt` re-implements deterministic `range().foldl(...)` versions of `findContiguous` and `pickNextWaitlisted`. So are the LemmaScript contracts actually part of the connection to Quint, or is only the TypeScript code?"*

**Short answer:**
- For **5-seat runtime replay** (`test/mbt.mjs`), only the TypeScript code executes.
- For the **end-to-end correctness argument** — why the protocol invariants hold for *any* venue size $N$, why you can optimize the allocator algorithm without touching Quint, and why Quint doesn’t even need to duplicate the allocator’s algorithm — **the LemmaScript `//@` contracts are the exact assume–guarantee interface.**

To make that step concrete (not just philosophy!), this repo includes **two** Quint specs representing two levels of description above the LemmaScript core:

| Level | File | Role | Allocator description |
|---|---|---|---|
| **Level 0 (Abstract)** | `specs/quintet_abstract.qnt` | Contract-driven protocol spec | **No search algorithm!** Assumes *only* LemmaScript’s `(sound ∧ complete)` contract via `nondet start = validStarts(seats, k).oneOf()`. |
| **Level 1 (Deterministic)** | `specs/quintet.qnt` | MBT-ready refinement | Pins tie-breaking to `leftmost` + `FIFO` so every step has a unique next state for strict-equality `quint-connect`. |
| **Level 2 (Unbounded TS)** | `src/allocator.ts` + `src/boxOffice.ts` | Production TypeScript | Proves in Dafny (**41 VCs, 0 errors**) that the real TypeScript satisfies `(sound ∧ leftmost ∧ complete)` + frame + conservation for **all** $N, k, M$. |

---

## Step 1: Seeing the Assume–Guarantee split explicitly

In `specs/quintet_abstract.qnt`, Quint **never writes a search loop** for `findContiguous`. Instead, it writes down the **exact predicate from LemmaScript’s `//@ ensures` contract** and lets `oneOf()` pick *any* index that satisfies it:

```quint
// specs/quintet_abstract.qnt — NO search algorithm!
pure def validStarts(seats: List[Seat], k: int): Set[int] =
  seats.indices().filter(i => isFreeBlock(seats, i, k))

action requestHold(u: str, k: int): bool = {
  val starts = validStarts(seats, k)
  all {
    not(promoting),
    not(userInWaitlist(waitlist, u)),
    if (starts.size() > 0) {
      // Assumes ONLY LemmaScript's soundness + completeness:
      //   soundness:    start satisfies isFreeBlock(seats, start, k)
      //   completeness: waitlist ONLY when validStarts is empty!
      nondet start = starts.oneOf()
      ...
    } else {
      // Waitlist
      ...
    }
  }
}
```

Compare that directly with the `//@` contract LemmaScript proves in `src/allocator.ts`:

```ts
export function findContiguous(seats: Seat[], k: number): number {
  //@ verify
  //@ ensures k <= 0 ==> \result === -1
  //@ ensures \result === -1 || (0 <= \result && \result + k <= seats.length)
  //@ ensures \result >= 0 ==> isFreeBlock(seats, \result, k)                                           // soundness
  //@ ensures \result >= 0 ==> forall(s, 0 <= s && s < \result ==> !isFreeBlock(seats, s, k))            // leftmost (Level 1 refinement)
  //@ ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k)) // completeness
  ...
}
```

Notice the **exact correspondence**:
- **Level 0 (`specs/quintet_abstract.qnt`)** assumes *only* **soundness** + **completeness** (plus **FIFO no-skipping** on `eligibleFifoIndices`, plus **pointwise + frame** on `holdBlock`/`confirmSeats`/`releaseSeats`).
- **Level 2 (`src/allocator.ts`)** proves *all* of those clauses universally for every $N \ge 0, k \ge 1, M \ge 0$ — and *also* proves **leftmost**, which refines Level 0 down to the deterministic Level 1 (`specs/quintet.qnt`).

### Command to confirm Level 0 (auto-generated directly from `src/allocator.ts`!)

`src/allocator.contracts.qnt` is **auto-generated** from `src/allocator.ts` by LemmaScript’s new `--backend=quint` compiler (`LemmaScript-quint/tools/src/quint-emit.ts`), and `specs/quintet_abstract.qnt` imports `allocator_contracts.*` directly:

- `Seat`, `WaitEntry`, `Seat_is_*`, `Seat_holdId` — emitted from TS types
- `countFree`, `countHeld`, `countConfirmed`, `isFreeBlock` — lowered to non-recursive Quint
- `holdBlock_requires`, `holdBlock_ensures`, `confirmSeats_ensures`, `releaseSeats_ensures` — checked on every Quint transition (`LemmaScriptContractsInv`)
- `findContiguous_valid`, `pickNextWaitlisted_valid` — nondeterministic contract oracles generated directly from `//@ ensures`!

Run the contract-generation + Level 0 protocol check:

```sh
npm run quint:abstract
```

*Expected output:*
```text
Generated: .../quintet-lemmascript/src/allocator.contracts.qnt
Running quint typecheck...
[ok] No violation found (...).
Witnesses:
fullHouseWitness was witnessed in 47 trace(s) out of 1000 explored (4.70%)
```

### Live experiment: watch Quint catch a *too-weak* LemmaScript contract in 10 ms!

Temporarily comment out the completeness line on `findContiguous` in `src/allocator.ts`:
```ts
// //@ ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
```
Then run `npm run quint:abstract`:
- `lsc check --backend=quint src/allocator.ts` regenerates `src/allocator.contracts.qnt` cleanly (without completeness, `findContiguous_valid` now includes `-1` even when free seats exist!).
- `quint run specs/quintet_abstract.qnt` **immediately fails `NoWastedCapacityInv` in ~10 ms** — mechanically proving that your LemmaScript contract is no longer strong enough to sustain the system invariant!
- *(Notice: `../LemmaScript/tools/check.sh dafny` still passes because a weaker contract is easier to prove! Only Quint catches that the contract is insufficient for the system.)*

Restore the line and re-run `npm run quint:abstract` to return to 0 violations.

---

## Step 2: Tracing which LemmaScript contract discharges which Quint invariant

This is the core **Assume–Guarantee reasoning step** — how a 5-seat protocol check composes with unbounded function proofs:

| Quint global invariant (`specs/quintet_abstract.qnt`) | What Quint checks (across multi-actor interleavings) | What LemmaScript proves (`src/allocator.ts`, $\forall N, k, M$) |
|---|---|---|
| **`SeatConservationInv`** (`free + held + confirmed == N`) | Every action only mutates `seats` through `holdBlock`, `confirmSeats`, `releaseSeats`. | `seatConservation` (`free + held + confirmed === seats.length`) + exact delta laws (`holdBlock`: `-k / +k / 0`; `confirmSeats`: `0 / -c / +c`; `releaseSeats`: `+c` free). |
| **`SeatOwnershipInv`** (no double-booking, no leaked seats) | `requestHold` / `promoteStep` only call `holdBlock` with a fresh `hid` and a `start` returned by `findContiguous`; `confirmHold` / `cancelHold` / `sweepExpired` always release seats when transitioning to `Expired` / `Cancelled`. | `findContiguous` **soundness** satisfies `holdBlock`’s `requires isFreeBlock`; `holdBlock` **frame** guarantees no other hold’s seats are ever overwritten; `releaseSeats` **zero-leaks** (`countOwnedBy == 0`) & **frame** guarantee zero leaked seats and zero collateral damage. |
| **`NoWastedCapacityInv`** (no eligible waiter left waiting) | Every seat-freeing action (`cancelHold`, `sweepExpired`, expired `confirmHold`) runs `promoteWaitlist` until `pickNextWaitlisted` returns `-1`. | `findContiguous` **completeness** (`-1 ==> no free block exists anywhere`) + `pickNextWaitlisted` **completeness & FIFO no-skipping** (`-1 ==> no waitlisted party fits`; `idx >= 0 ==> no earlier j < idx fits`). |
| **`ConfirmedBeforeExpiryInv`** & **`WaitlistUniqueInv`** | Purely temporal / protocol invariants — checked directly by Quint across `tick`, `confirmHold`, `sweepExpired`, and `requestHold`. | *(Not spatial/combinatorial — lives purely in the protocol layer.)* |

**Why this reasoning step matters when you scale past 5 seats:**
- Without LemmaScript’s contracts, `quint-connect` only tells you that `allocator.ts` agreed with Quint on 5 seats for 60 traces. Nothing justifies trusting `new BoxOffice(50, 5)` or `new BoxOffice(500, 5)`.
- With LemmaScript’s contracts, every spatial/combinatorial lemma that the protocol’s induction step depends on is **machine-checked in Dafny for all $N, k, M$**.

---

## Step 3: Connecting Level 0 / Level 1 to TypeScript via `quint-connect`

Now look closely at the **refinement choice** when bridging Quint to `test/mbt.mjs`:

### Why you can’t naively diff Level 0 (`quintet_abstract.qnt`) with `===`
In `specs/quintet_abstract.qnt`, `requestHold("alice", 2)` on 5 free seats can nondeterministically pick `start = 0`, `1`, `2`, or `3`. Meanwhile, `BoxOffice.requestHold("alice", 2)` calls `findContiguous` and deterministically picks `start = 0`. If `test/mbt.mjs` compared `JSON.stringify(specState) === JSON.stringify(implState)`, it would report a false mismatch whenever Quint picked `start = 2`!

There are **two standard formal-methods solutions** (both straight out of Abrial’s *Modeling in Event-B* and Lamport’s *Specifying Systems*):

#### Pattern A — Deterministic Refinement (Level 1 + Uniquely-Determining LemmaScript Contract) *(what `test/mbt.mjs` uses)*
1. Add one tie-breaking clause (`leftmost`) to both:
   - **Level 1 (`specs/quintet.qnt`):** `findContiguous` picks the leftmost valid block.
   - **Level 2 (`src/allocator.ts`):** `//@ ensures \result >= 0 ==> forall(s, 0 <= s && s < \result ==> !isFreeBlock(seats, s, k))`.
2. Because `(sound ∧ leftmost ∧ complete)` **uniquely determines** the function, Level 1 and Level 2 now compute the exact same next state on every input, so `test/mbt.mjs` can enforce **strict state equality** (`specState === implState`) on every step — zero custom matcher bugs possible!

#### Pattern B — Gluing-Invariant / Simulation Refinement (directly against Level 0)
Alternatively, you can skip Level 1 altogether and drive `BoxOffice` from `specs/quintet_abstract.qnt` by replacing strict equality with a **gluing invariant** $R(\text{specState}, \text{implState})$:
- Same `now`, `nextHoldId`, `waitlist`, and hold statuses/users/partySizes/deadlines;
- Same seat counts (`free`, `held`, `confirmed`);
- Each `impl` hold’s `start` satisfies `isFreeBlock(prevImplSeats, implHold.start, k)` (a valid refinement of Quint’s nondeterministic `validStarts.oneOf()` choice!).

*(Pattern A is stricter and simpler for `quint-connect` when your real algorithm is deterministic; Pattern B shines when the real implementation uses concurrency, hash-map iteration order, or heuristics whose tie-breaking you don’t want to pin down in Quint.)*

---

## Step 4: Concrete payoff — Algorithm Independence Behind the Contract

Here is the clearest proof that **the LemmaScript contract — not just the TypeScript code — is the real abstraction barrier**:

Suppose `findContiguous` in `src/allocator.ts` is too slow for a 10,000-seat stadium because the current recursive scan is $O(N \cdot k)$. You replace the body of `findContiguous` with a single-pass $O(N)$ sliding-window `while` loop tracking the current run length `run`:

```ts
// Conceptual O(N) replacement inside src/allocator.ts (same //@ ensures contract!)
//   - loop maintains: run === number of consecutive free seats ending at i - 1
//   - returns i - k + 1 the first time run === k (still sound + leftmost + complete!)
```

Look at what you have to touch when you make that optimization:
- **`specs/quintet_abstract.qnt` (Level 0):** **0 lines changed.**
- **`specs/quintet.qnt` (Level 1):** **0 lines changed.**
- **`src/boxOffice.ts` (Runtime shell):** **0 lines changed.**
- **`test/mbt.mjs` (`quint-connect`):** **0 lines changed** — and still replays all 1,860 steps with 0 mismatches.
- **`src/allocator.ts` + `src/allocator.dfy`:** re-verify the **exact same `//@ ensures` contract** in Dafny (`../LemmaScript/tools/check.sh dafny`)!

Because the LemmaScript contract did not change, **every single Quint protocol invariant and assume–guarantee obligation remains intact** across the rewrite.

---

## Summary: The full picture across levels of description

```
Level 0: specs/quintet_abstract.qnt
  │  Assumes ONLY LemmaScript contracts (nondeterministic validStarts.oneOf())
  │  Checked by: `npm run quint:abstract` (2,000 traces, 99% non-leftmost)
  ▼  [vertical refinement: add tie-breaker `leftmost`]
Level 1: specs/quintet.qnt
  │  Deterministic protocol blueprint (leftmost + FIFO)
  │  Checked by: `npm run quint:check` (3 tests + 2,000 traces + 3 witnesses)
  ▼  [empirical refinement: `quint-connect` MBT on N=5]
Level 2a: src/boxOffice.ts  ───(test/mbt.mjs: 60 traces / 1,860 steps, 0 diffs)
  │  Imports & calls directly
  ▼
Level 2b: src/allocator.ts  ───(LemmaScript → Dafny: 41 VCs, 0 errors, ∀ N, k, M)
     Proves the EXACT contracts assumed at Level 0 AND the `leftmost` refinement of Level 1!
```

Run the entire stack (including Level 0):

```sh
npm run quint:abstract && npm run verify:all
```
