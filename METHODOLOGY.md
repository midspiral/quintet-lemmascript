# Methodology: Combining Quint, LemmaScript, and `quint-connect`

Quintet is designed from the ground up to show a clean, non-overlapping division of labor between **Quint** (temporal logic / multi-actor protocol modeling), **LemmaScript** (Hoare logic / unbounded single-call proofs directly on TypeScript), and **`quint-connect`** (model-based testing linking the two).

## The four-phase workflow

### Phase 1 — Design the protocol in Quint *first* (`specs/quintet.qnt`)
Before writing the stateful runtime, specify the concurrent, time-dependent state machine in Quint on a small finite instance (`NUM_SEATS = 5`, `HOLD_TTL = 2`, 3 shoppers, party sizes `1..3`):
- Model the exact actions users and background jobs perform: `requestHold`, `confirmHold`, `cancelHold`, `tick`, `sweepExpired`, `leaveWaitlist`.
- Model the tricky interleavings explicitly — e.g., `tick` advances wall-clock time *without* running `sweepExpired`, so `confirmHold` can race against hold expiry, and `confirmHold` can be invoked repeatedly on an already-confirmed booking to model network retries.
- State both **invariants** (`SeatConservationInv`, `SeatOwnershipInv`, `ConfirmedBeforeExpiryInv`, `WaitlistUniqueInv`, `NoWastedCapacityInv`) and **non-vacuity witnesses** (`fullHouseWitness`, `cascadedPromotionWitness`, `expiredConfirmRaceWitness`) so you know simulation actually reaches the interesting states.

Why design-first matters: you never have to reverse-engineer an ad-hoc shell into a model. The `.qnt` file *is* the blueprint.

### Phase 2 — Prove the unbounded kernel in LemmaScript (`src/allocator.ts`)
Quint kept the venue tiny (`NUM_SEATS = 5`) to explore interleavings quickly, and its `.qnt` helpers are *not* the code that ships to production. Move the spatial/combinatorial core into real TypeScript annotated with `//@` specs and discharge it to Dafny:
- **`findContiguous(seats, k)`** — sound (`isFreeBlock`), complete (returning `-1` proves *no* contiguous block of size `k` exists anywhere), and leftmost-optimal.
- **`holdBlock` / `confirmSeats` / `releaseSeats`** — frame/disjointness (never mutates another hold's seats), zero leaked seats on release (`countOwnedBy === 0`), exact seat conservation (`countFree + countHeld + countConfirmed === seats.length`), and exact delta laws.
- **`pickNextWaitlisted(seats, waitlist)`** — sound, FIFO-fair (no earlier eligible party is ever skipped), and complete.

All **41 Dafny VCs** hold for **all** `seats.length ≥ 0`, **all** `partySize ≥ 1`, and **all** `waitlist.length ≥ 0` — whether the UI renders a 5-seat quintet row or a 50-seat hall.

### Phase 3 — Build the thin runtime (`src/boxOffice.ts`) and lock it with `quint-connect` (`test/mbt.mjs`)
Implement `BoxOffice` directly following `specs/quintet.qnt` while delegating every spatial/allocation operation to the verified `src/allocator.ts`. Then run `quint run --mbt --out-itf=...` and replay every generated trace step-by-step against `new BoxOffice(5, 2)`, asserting exact equality of `(now, nextHoldId, seats, holds, waitlist)` after **every single step** (60 traces / 1,860 verified steps, 0 mismatches).

### Phase 4 — Keep the UI a pure shell (`src/App.tsx`)
The React UI simply dispatches actions to `BoxOffice` and renders its snapshot (whose seat counts come directly from the LemmaScript-verified `countFree`/`countHeld`/`countConfirmed`).

---

## Why all three layers earn their keep (symmetric bug matrix)

Each layer catches a real, consequential failure mode that slips past the other two:

| Bug class | Concrete example in Quintet | LemmaScript (`allocator.ts`) | Quint (`quintet.qnt`) | `quint-connect` (`mbt.mjs`) |
|---|---|---|---|---|
| **Protocol / temporal race** | `confirmHold` forgets `now < h.expiresAt`, letting a late checkout confirm after expiry before `sweepExpired` runs. | Passes — `confirmSeats` still obeys its single-call contract! | **Catches immediately** (`ConfirmedBeforeExpiryInv` counterexample). | Catches if spec has the guard and code omits it. |
| **Unbounded algorithmic / boundary bug** | Off-by-one in `findContiguous` or `pickNextWaitlisted` that only triggers past Quint's 5-seat / 3-party finite domain (or on edge sizes `k = 0`, `N > 5`). | **Catches statically for all `N, k, M`** (Dafny VC fails). | Passes on 5-seat / `1..3` finite model. | Passes on 5-seat MBT traces. |
| **Model–code drift in the shell** | `BoxOffice.confirmHold` forgets to call `promoteWaitlist()` on `expiredOnConfirm`, leaving freed seats idle while a party waits. | Passes — `allocator.ts` is untouched and verified. | Passes — `quintet.qnt` still promotes on late confirm. | **Catches immediately** at the exact step where `waitlist` / `holds` diverge. |

## Explicit trust boundary

What remains outside formal verification: React DOM rendering (`src/App.tsx`, `src/styles.css`), real-world network transport / persistence if deployed behind a server, and the assumption that the finite Quint model's protocol structure generalizes across venue sizes (which is precisely the gap LemmaScript closes for the allocator & waitlist matcher).
