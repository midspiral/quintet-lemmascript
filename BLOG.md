# Proving the Functions *and* the Protocol: Combining Quint, LemmaScript, and `quint-connect` in One TypeScript Codebase

*A design-first methodology for pairing single-call proofs (LemmaScript) with multi-actor protocol specs (Quint), locked together by model-based testing — built around **Quintet**, a verified concert-hall seat-hold and waitlist app.*

---

A great [post by @uehaj](https://x.com/uehaj/status/2118974865512558881) recently summarized the difference between **LemmaScript** and **Quint** in one crisp line:

> **LemmaScript** proves whether a *single function* computes correctly.  
> **Quint** checks whether the *entire system* behaves correctly.  
> The dividing line is **a single call** versus **the system’s entire execution**.

Community projects have already started experimenting with combining the two (e.g., [Companion-Scan#319](https://github.com/companionintelligence/Companion-Scan/pull/319), [CI-Agent-Sync#45](https://github.com/companionintelligence/CI-Agent-Sync/pull/45), and [SlopDotCash](https://github.com/SlopDotCash/slopdotcash)). I wanted to build my own focused case study from scratch with one specific goal: **iron out a clean, repeatable methodology** for using Quint and LemmaScript in the same TypeScript codebase — without duplicating work, without bolting awkward complexity onto a simple app, and without letting the formal model drift away from the code that actually ships.

The result is [**Quintet**](README.md) (`quintet-lemmascript`): a concert-hall seat reservation app with contiguous party seating, timed checkout holds, idempotent confirmation retries, and automatic FIFO waitlist promotion.

---

## Why a *new* app (and how to pick the seam)

Before landing on Quintet, I first tried retrofitting Quint onto an existing LemmaScript case study (`quorum-lemmascript`, a login-free when2meet-style group scheduler). That detour taught me the single most important lesson of this exercise:

> **Only bring Quint when the multi-actor protocol actually has consequential stakes.**

Quorum was deliberately architected so the distributed protocol barely matters — there is no contention, no scarce inventory, and the user is staring right at their own availability grid with instant visual feedback. Adding heavyweight sequence-number / ack machinery to a forgiving UI app just complicated clean code.

For Quint and LemmaScript to both pull undeniable weight, you want a domain with **two genuinely hard halves**:

1. **Consequential temporal / multi-actor stakes (Quint’s home turf):** multiple contending actors, clocks and deadlines, retries, and races where visual feedback cannot save you (overselling a seat, confirming an expired hold after someone else was promoted, or leaking inventory).
2. **Consequential unbounded spatial / algorithmic logic (LemmaScript’s home turf):** nontrivial search, conservation, and fairness invariants over arbitrary input sizes that a finite model checker cannot exhaustively cover.

A **timed seat-hold & FIFO waitlist box office** hits both halves cleanly:

- **Quint** models a 5-seat chamber row (*a quintet*) with contending shoppers, a ticking clock, a background expiry sweeper, checkout-vs-expiry races, duplicate confirmation retries, cancellations, and cascading FIFO waitlist promotions.
- **LemmaScript** proves the *actual* TypeScript seat allocator and waitlist matcher (`src/allocator.ts`) in Dafny for **every** venue size $N \ge 0$, **every** party size $k \ge 1$, and **every** waitlist length $M \ge 0$.
- **`quint-connect`** (model-based testing) replays Quint’s execution traces directly against the real TypeScript runtime (`src/boxOffice.ts` + `src/allocator.ts`) and checks state equality at every single step.

---

## The four-phase workflow

One recurring objection to TLA+ / Quint from developers used to code-level verifiers like LemmaScript is:

> *"In LemmaScript, `lsc` compiles my actual TypeScript directly into Dafny — the code **is** the model. With Quint, I write a separate `.qnt` file by hand. How do I know I’m modeling the right thing in the first place?"*

Going **design-first** answers that question cleanly:

1. **Phase 1 — Blueprint in Quint (`specs/quintet.qnt`):** design the multi-actor protocol *before* writing the stateful runtime, verify its invariants, and check non-vacuity witnesses.
2. **Phase 2 — Prove the unbounded kernel in LemmaScript (`src/allocator.ts`):** implement the pure spatial/combinatorial functions in production TypeScript with `//@` specs and discharge them to Dafny.
3. **Phase 3 — Build the thin runtime (`src/boxOffice.ts`) and lock it with `quint-connect` (`test/mbt.mjs`):** write the stateful shell following the Quint blueprint while calling the verified allocator, then replay Quint’s `--mbt` traces step-by-step against the real TypeScript.
4. **Phase 4 — Keep the UI a pure shell (`src/App.tsx`):** dispatch actions to `BoxOffice` and render its snapshot.

Let’s walk through each phase.

---

## Phase 1: Designing the protocol blueprint in Quint

In [`specs/quintet.qnt`](specs/quintet.qnt), we shrink the venue to `NUM_SEATS = 5`, `HOLD_TTL = 2`, 3 shoppers (`alice`, `bob`, `carol`), and party sizes `1..3`. That’s large enough for every interesting protocol interaction — a party of 3 plus a party of 2 fills the row, and cancelling a party of 3 can cascade-promote a party of 2 *and* a party of 1 — while staying tiny enough for Quint to explore thousands of traces in seconds.

The protocol exposes six actions:

- `requestHold(u, k)` — allocate the leftmost contiguous run of `k` free seats with `expiresAt = now + HOLD_TTL`, or append `(u, k)` to the FIFO waitlist if no block fits.
- `tick` — advance the wall clock (`now' = now + 1`) **without** running the sweeper.
- `sweepExpired` — background job that expires active holds with `now >= expiresAt`, releases their seats, and runs cascading FIFO waitlist promotion.
- `confirmHold(hid)` — shopper checkout. Because `tick` and `sweepExpired` are decoupled, `confirmHold` can arrive *after* `now >= expiresAt` while the hold is still marked `Active`:
  - `Active` and `now < expiresAt` → transitions to `ConfirmedHold`.
  - `Active` and `now >= expiresAt` → **checkout loses the race to expiry!** Marks the hold `Expired`, frees its seats, and immediately promotes eligible waitlisted parties.
  - `ConfirmedHold` → **idempotent network retry!** Clean no-op success.
  - `Expired` / `Cancelled` → cleanly rejected.
- `cancelHold(hid)` — releases an active hold or confirmed booking and cascades FIFO waitlist promotions.
- `leaveWaitlist(u)` — waitlisted shopper drops out of the queue.

### Five protocol invariants

Every step of every trace must preserve `SafetyInv`, the conjunction of:

1. **`SeatConservationInv`**: `countFree(seats) + countHeld(seats) + countConfirmed(seats) == NUM_SEATS`.
2. **`SeatOwnershipInv`**: bidirectional exactness between seats and holds — every `Held(hid)` / `Confirmed(hid)` seat lies inside `[h.start, h.start + h.partySize)` for an `Active` / `ConfirmedHold` hold; conversely, every `Expired` or `Cancelled` hold owns **zero** seats anywhere (no double-booking, no leaked seats).
3. **`ConfirmedBeforeExpiryInv`**: no hold is ever confirmed at or after its deadline (`confirmedAt < expiresAt`).
4. **`WaitlistUniqueInv`**: no duplicate users in the waitlist.
5. **`NoWastedCapacityInv`**: whenever no un-swept expired holds exist, no waitlisted party can currently fit in `seats` (`pickNextWaitlisted(seats, waitlist) == -1`).

### A small bonus catch from Quint’s typechecker

In my first draft of `specs/quintet.qnt`, I wrote `0.to(seats.length() - k).fold(...)` and `wl.indices().foldl(...)`. Quint’s typechecker rejected `foldl` on a `Set[int]` — and forced me to pause: `Set.fold` is **unordered**! Switching to `range(0, n).foldl(...)` (which operates on an ordered `List[int]`) guaranteed strict left-to-right scanning for `findContiguous` and strict FIFO ordering for `pickNextWaitlisted`.

### Non-vacuity witnesses

Invariants alone can pass vacuously if interesting states are unreachable. Quint’s `--witnesses` flag reports how often key behaviors actually happen during simulation:

```sh
$ npm run quint:check
  quintet
    ok checkoutVsExpiryPromotesWaitlistTest passed 1 test(s)
    ok cascadingWaitlistPromotionTest passed 1 test(s)
    ok idempotentConfirmRetryTest passed 1 test(s)
  3 passing (14ms)

[ok] No violation found (6136ms at 326 traces/second).
Witnesses:
  fullHouseWitness          was witnessed in 121 trace(s) out of 2000 explored (6.05%)
  cascadedPromotionWitness  was witnessed in  82 trace(s) out of 2000 explored (4.10%)
  expiredConfirmRaceWitness was witnessed in 107 trace(s) out of 2000 explored (5.35%)
```

2,000 traces × 30 steps, 0 violations, and all three tricky scenarios — full houses, multi-party cascading waitlist promotions, and checkout-vs-expiry races paired with idempotent retries — occur naturally in 4–6% of traces.

---

## Phase 2: Proving the unbounded core in LemmaScript

Quint checked the protocol on **5 seats and 3 shoppers**. It did *not* prove that our production TypeScript seat allocator works on 15, 50, or 5,000 seats, nor did it touch a single line of TypeScript.

That’s LemmaScript’s job. [`src/allocator.ts`](src/allocator.ts) is plain TypeScript annotated with `//@` contracts, compiled directly to Dafny via `../LemmaScript/tools/check.sh dafny`.

### 1. Contiguous block search: sound, complete, and leftmost

```ts
export function findContiguous(seats: Seat[], k: number): number {
  //@ verify
  //@ ensures k <= 0 ==> \result === -1
  //@ ensures \result === -1 || (0 <= \result && \result + k <= seats.length)
  //@ ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  //@ ensures \result >= 0 ==> forall(s, 0 <= s && s < \result ==> !isFreeBlock(seats, s, k))
  //@ ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
  if (k <= 0) return -1
  return findContiguousFrom(seats, k, 0)
}
```

Every part of this contract holds for *all* arrays `seats` and *all* integers `k`:
- **Soundness:** a non-negative result is genuinely a contiguous run of `k` free seats in bounds.
- **Leftmost optimality:** no earlier index `s < \result` has `k` contiguous free seats.
- **Completeness:** returning `-1` is a mathematical proof that *no* contiguous block of size `k` exists anywhere in the venue.

### 2. Seat transitions: frame, zero leaks, and exact conservation

`seatConservation` proves `countFree(seats) + countHeld(seats) + countConfirmed(seats) === seats.length` for any seat array. Each transition (`holdBlock`, `confirmSeats`, `releaseSeats`) proves both **frame/disjointness** (seats belonging to other holds are byte-for-byte untouched) and **exact delta laws**:

```ts
export function releaseSeats(seats: Seat[], holdId: number): Seat[] {
  //@ verify
  //@ decreases seats.length
  //@ ensures \result.length === seats.length
  //@ ensures forall(i, 0 <= i && i < \result.length ==> !((\result[i].tag === "held" || \result[i].tag === "confirmed") && \result[i].holdId === holdId))
  //@ ensures forall(i, 0 <= i && i < seats.length ==> !((seats[i].tag === "held" || seats[i].tag === "confirmed") && seats[i].holdId === holdId) ==> \result[i] === seats[i])
  //@ ensures countFree(\result) === countFree(seats) + countOwnedBy(seats, holdId)
  //@ ensures countOwnedBy(\result, holdId) === 0
  if (seats.length === 0) return []
  const s = seats[0]
  const rest = releaseSeats(seats.slice(1), holdId)
  if ((s.tag === "held" || s.tag === "confirmed") && s.holdId === holdId) {
    return [{ tag: "free" }, ...rest]
  }
  return [s, ...rest]
}
```

### 3. FIFO waitlist matcher: no-skipping fairness + completeness

```ts
export function pickNextWaitlisted(seats: Seat[], waitlist: WaitEntry[]): number {
  //@ verify
  //@ ensures \result === -1 || (0 <= \result && \result < waitlist.length)
  //@ ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  //@ ensures \result >= 0 ==> forall(j, 0 <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  //@ ensures \result === -1 ==> forall(j, 0 <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
  return pickNextWaitlistedFrom(seats, waitlist, 0)
}
```

If `pickNextWaitlisted` picks index `idx`, every earlier waitlisted party `j < idx` is **proven** not to fit; if it returns `-1`, **no** waitlisted party fits.

Most of `src/allocator.ts` verified automatically on the first run; the 6 pure-function reflection lemmas needed ~20 lines of textbook structural induction in [`src/allocator.dfy`](src/allocator.dfy) (checked against `.dfy.gen` by LemmaScript’s additions-only diff guard):

```sh
$ ../LemmaScript/tools/check.sh dafny
Generated: .../src/allocator.dfy.gen
Running dafny verify...
Dafny program verifier finished with 41 verified, 0 errors
```

Three seconds, zero `assume`, zero axioms.

---

## Phase 3: Locking model and code together with `quint-connect`

Now we build [`src/boxOffice.ts`](src/boxOffice.ts) — a ~150-line TypeScript class implementing the 6 actions from `specs/quintet.qnt` by calling the LemmaScript-verified functions in `src/allocator.ts`.

How do we verify that `BoxOffice` actually matches `specs/quintet.qnt`?

The official [`quint-co/quint-connect`](https://github.com/quint-co/quint-connect) crate does this for Rust, and its core idea translates cleanly to ~100 lines of zero-dependency ESM in [`test/quint-connect.mjs`](test/quint-connect.mjs):

1. Spawn `quint run specs/quintet.qnt --mbt --out-itf=...` to generate Informal Trace Format (ITF) JSON traces containing `mbt::actionTaken` and `mbt::nondetPicks` at every state.
2. Decode ITF values (`#bigint`, `#map`, `Some`/`None`) into plain JavaScript objects.
3. Replay each trace step-by-step against a `Driver` wrapping `new BoxOffice(5, 2)` in [`test/mbt.mjs`](test/mbt.mjs).
4. After **every single step**, compare `(now, nextHoldId, seats, holds, waitlist)` between Quint’s trace state and `BoxOffice.getSnapshot()`, throwing an immediate step-level diff on any divergence.

```sh
$ npm run test:mbt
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

1,860 real TypeScript state transitions, 0 mismatches. And because `BoxOffice` takes `(numSeats, holdTtl)` as constructor parameters, [`test/smoke.mjs`](test/smoke.mjs) and the React playground ([`src/App.tsx`](src/App.tsx)) run the exact same `BoxOffice` + `allocator.ts` on 5, 15, 30, and 50 seats.

---

## Why all three layers earn their keep

The best test of a combined methodology is asking: *can each layer catch a realistic, consequential bug that slips right past the other two?*

| Bug class | Concrete example in Quintet | LemmaScript (`allocator.ts`) | Quint (`quintet.qnt`) | `quint-connect` (`mbt.mjs`) |
|---|---|---|---|---|
| **Protocol / temporal race** | `confirmHold` forgets to check `now < h.expiresAt`, allowing a late checkout to confirm after expiry before `sweepExpired` runs. | Passes — `confirmSeats` still obeys its single-call spec. | **Catches immediately** (`ConfirmedBeforeExpiryInv` counterexample). | Catches if the spec has the guard and the code omits it. |
| **Unbounded algorithmic bug** | Off-by-one in `findContiguous` or `pickNextWaitlisted` that only manifests past 5 seats / party size 3 (or at edge sizes `k = 0`, `N > 5`). | **Catches statically for all $N, k, M$** (Dafny VC fails). | Passes on the 5-seat / `1..3` finite model. | Passes on 5-seat MBT traces. |
| **Model–code drift** | `BoxOffice.confirmHold` forgets to call `promoteWaitlist()` on `expiredOnConfirm`, leaving freed seats idle while a party waits. | Passes — `allocator.ts` is untouched and verified. | Passes — `quintet.qnt` still promotes on late confirm. | **Catches immediately** on the exact step where `waitlist` and `holds` diverge. |

Neither tool overshadows the other:
- **Quint** owns the *horizontal* axis (time, interleavings, races, retries, cascading state transitions).
- **LemmaScript** owns the *vertical* axis (unbounded inputs, search completeness, conservation, frame reasoning, FIFO fairness — directly on the TypeScript that ships).
- **`quint-connect`** rivets the two axes together so the runtime shell cannot silently drift from the blueprint.

---

## Trust boundary (stated plainly)

Even with all three layers green, it’s worth naming what is *not* formally verified:
- The React DOM shell (`src/App.tsx`, `src/styles.css`).
- Real network transport, authentication, and durable storage if `BoxOffice` is placed behind an HTTP/WebSocket server.
- Model-based testing checks *finitely many* traces (here, 60 traces / 1,860 steps on 5 seats) — it gives strong empirical confidence in model–code conformance, not a deductive refinement proof of `src/boxOffice.ts`.

---

## Five takeaways for your own codebase

1. **Pick a seam where both tools have real stakes.** If the protocol has no contention or recovery risk, LemmaScript alone is cleaner; if the pure logic is just `x + 1`, Quint + MBT alone is plenty.
2. **Write the Quint spec *first* on the smallest non-trivial domain.** Five seats and three shoppers were enough to trigger full houses, cascading multi-party promotions, and expiry races without bogging down simulation.
3. **Always pair Quint invariants with `--witnesses`.** Make sure your simulation actually visits the scary states (expiry races, retries, cascading promotions) at a healthy rate.
4. **Push every unbounded data-structure and arithmetic decision into a LemmaScript-verified module.** Let Quint assume small-domain mirrors of those helpers, and let LemmaScript prove them universally on the actual TypeScript.
5. **Run `quint-connect` in CI alongside `lsc check` and `quint run`.** A 100-line ITF trace runner is all it takes to keep your `.qnt` spec honest as the TypeScript evolves.

You can run the whole stack — Quint typecheck, `quint test`, 2,000-trace simulation, 41 Dafny VCs via LemmaScript, 1,860-step `quint-connect` MBT replay, and smoke tests — in one command:

```sh
npm run verify:all
```
