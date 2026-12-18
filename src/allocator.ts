//@ backend dafny

// ═══════════════════════════════════════════════════════════════
// Quintet — Verified Unbounded Seat Allocator & Waitlist Matcher
//
// Phase 2 of the Quint + LemmaScript methodology:
//   While specs/quintet.qnt verifies the multi-actor temporal protocol on a
//   5-seat chamber row, this file proves the spatial and combinatorial core
//   directly on the production TypeScript for ALL venue sizes N >= 0, ALL
//   party sizes k >= 1, and ALL waitlist lengths M >= 0:
//
//   1. Contiguous block search (`findContiguous`):
//      soundness, completeness, and leftmost optimality.
//   2. Seat transitions (`holdBlock`, `confirmSeats`, `releaseSeats`):
//      frame / disjointness (no other booking is ever touched), zero leaked
//      seats on release, exact seat conservation (`free + held + confirmed == N`),
//      and exact seat-count deltas.
//   3. Waitlist matcher (`pickNextWaitlisted`):
//      soundness, FIFO fairness (no earlier eligible party is ever skipped),
//      and completeness.
// ═══════════════════════════════════════════════════════════════

export type Seat =
  | { tag: "free" }
  | { tag: "held"; holdId: number }
  | { tag: "confirmed"; holdId: number }

export interface WaitEntry {
  user: string
  partySize: number
}

// ── Pure counting helpers (spec-usable) ───────────────────────

export function countFree(seats: Seat[]): number {
  //@ verify
  //@ contract Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases seats.length
  //@ ensures 0 <= \result && \result <= seats.length
  if (seats.length === 0) return 0
  return (seats[0].tag === "free" ? 1 : 0) + countFree(seats.slice(1))
}

export function countHeld(seats: Seat[]): number {
  //@ verify
  //@ contract Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases seats.length
  //@ ensures 0 <= \result && \result <= seats.length
  if (seats.length === 0) return 0
  return (seats[0].tag === "held" ? 1 : 0) + countHeld(seats.slice(1))
}

export function countConfirmed(seats: Seat[]): number {
  //@ verify
  //@ contract Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases seats.length
  //@ ensures 0 <= \result && \result <= seats.length
  if (seats.length === 0) return 0
  return (seats[0].tag === "confirmed" ? 1 : 0) + countConfirmed(seats.slice(1))
}

export function countHeldBy(seats: Seat[], holdId: number): number {
  //@ verify
  //@ contract Returns a number between 0 and countHeld(seats), inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases seats.length
  //@ ensures 0 <= \result && \result <= countHeld(seats)
  if (seats.length === 0) return 0
  const s = seats[0]
  const here = s.tag === "held" && s.holdId === holdId ? 1 : 0
  return here + countHeldBy(seats.slice(1), holdId)
}

export function countOwnedBy(seats: Seat[], holdId: number): number {
  //@ verify
  //@ contract Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).
  //@ decreases seats.length
  //@ ensures 0 <= \result && \result <= seats.length
  if (seats.length === 0) return 0
  const s = seats[0]
  const here = (s.tag === "held" || s.tag === "confirmed") && s.holdId === holdId ? 1 : 0
  return here + countOwnedBy(seats.slice(1), holdId)
}

// Exact seat conservation for any venue of any size: every seat is in
// exactly one of {free, held, confirmed}.
export function seatConservation(seats: Seat[]): boolean {
  //@ verify
  //@ contract Establishes that countFree, countHeld, and countConfirmed sum to seats.length (the boolean return value itself is not constrained).
  //@ decreases seats.length
  //@ ensures countFree(seats) + countHeld(seats) + countConfirmed(seats) === seats.length
  if (seats.length === 0) return true
  return seatConservation(seats.slice(1))
}

// ── Contiguous block search (sound + complete + leftmost) ─────

export function isFreeRun(seats: Seat[], start: number, k: number): boolean {
  //@ verify
  //@ contract For an in-bounds range [start, start + k), returns true if and only if every seat in that range has tag "free".
  //@ requires 0 <= start && 0 <= k && start + k <= seats.length
  //@ decreases k
  //@ ensures \result === forall(j, start <= j && j < start + k ==> seats[j].tag === "free")
  if (k === 0) return true
  if (seats[start].tag !== "free") return false
  return isFreeRun(seats, start + 1, k - 1)
}

export function isFreeBlock(seats: Seat[], start: number, k: number): boolean {
  //@ verify
  //@ contract Returns true if and only if k > 0, [start, start + k) is within bounds of seats, and every seat in that range has tag "free".
  //@ ensures \result === (0 <= start && 0 < k && start + k <= seats.length && forall(j, start <= j && j < start + k ==> seats[j].tag === "free"))
  if (start < 0 || k <= 0 || start + k > seats.length) return false
  return isFreeRun(seats, start, k)
}

export function findContiguousFrom(seats: Seat[], k: number, start: number): number {
  //@ verify
  //@ contract For k > 0 and start >= 0, returns the smallest index at or after start where an in-bounds free block of length k begins, or -1 if no such block starts at or after start.
  //@ requires k > 0 && 0 <= start
  //@ decreases seats.length - start
  //@ ensures \result === -1 || (start <= \result && \result + k <= seats.length)
  //@ ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  //@ ensures \result >= 0 ==> forall(s, start <= s && s < \result ==> !isFreeBlock(seats, s, k))
  //@ ensures \result === -1 ==> forall(s, start <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
  if (start + k > seats.length) return -1
  if (isFreeBlock(seats, start, k)) return start
  return findContiguousFrom(seats, k, start + 1)
}

// Finds the leftmost contiguous block of k free seats, or -1 if none exists.
export function findContiguous(seats: Seat[], k: number): number {
  //@ verify
  //@ contract Returns -1 when k <= 0; otherwise returns the smallest in-bounds index where a free block of length k begins, or -1 if no such block exists.
  //@ ensures k <= 0 ==> \result === -1
  //@ ensures \result === -1 || (0 <= \result && \result + k <= seats.length)
  //@ ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  //@ ensures \result >= 0 ==> forall(s, 0 <= s && s < \result ==> !isFreeBlock(seats, s, k))
  //@ ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
  if (k <= 0) return -1
  return findContiguousFrom(seats, k, 0)
}

// ── Seat transitions (frame + disjointness + exact deltas) ────

export function makeFreeSeats(n: number): Seat[] {
  //@ verify
  //@ contract For n >= 0, returns a list of n seats all with tag "free", with countFree equal to n and countHeld and countConfirmed both 0.
  //@ requires n >= 0
  //@ decreases n
  //@ ensures \result.length === n
  //@ ensures forall(i, 0 <= i && i < n ==> \result[i].tag === "free")
  //@ ensures countFree(\result) === n
  //@ ensures countHeld(\result) === 0
  //@ ensures countConfirmed(\result) === 0
  if (n === 0) return []
  return [{ tag: "free" }, ...makeFreeSeats(n - 1)]
}

// Marks seats [start, start + k) as held by holdId.
// Requires those seats to be free, leaves every other seat untouched, and
// shifts exactly k seats from Free to Held.
export function holdBlock(seats: Seat[], start: number, k: number, holdId: number): Seat[] {
  //@ verify
  //@ contract Given an in-bounds range [start, start + k) of free seats, returns a same-length seat list where those k seats are held by holdId, all other seats are unchanged, countFree decreases by k, countHeld increases by k, and countConfirmed is unchanged.
  //@ requires 0 <= start && 0 <= k && start + k <= seats.length
  //@ requires forall(j, start <= j && j < start + k ==> seats[j].tag === "free")
  //@ decreases seats.length
  //@ ensures \result.length === seats.length
  //@ ensures forall(i, start <= i && i < start + k ==> \result[i].tag === "held" && \result[i].holdId === holdId)
  //@ ensures forall(i, (0 <= i && i < start) || (start + k <= i && i < seats.length) ==> \result[i] === seats[i])
  //@ ensures countFree(\result) === countFree(seats) - k
  //@ ensures countHeld(\result) === countHeld(seats) + k
  //@ ensures countConfirmed(\result) === countConfirmed(seats)
  if (seats.length === 0) return []
  if (start === 0) {
    if (k === 0) return seats
    return [{ tag: "held", holdId }, ...holdBlock(seats.slice(1), 0, k - 1, holdId)]
  }
  return [seats[0], ...holdBlock(seats.slice(1), start - 1, k, holdId)]
}

// Flips every seat held by holdId to confirmed; leaves all other seats unchanged.
export function confirmSeats(seats: Seat[], holdId: number): Seat[] {
  //@ verify
  //@ contract Returns a same-length seat list where every seat held by holdId becomes confirmed with holdId and all other seats are unchanged, preserving countFree while shifting countHeldBy(seats, holdId) from countHeld to countConfirmed.
  //@ decreases seats.length
  //@ ensures \result.length === seats.length
  //@ ensures forall(i, 0 <= i && i < seats.length ==> (seats[i].tag === "held" && seats[i].holdId === holdId ? (\result[i].tag === "confirmed" && \result[i].holdId === holdId) : \result[i] === seats[i]))
  //@ ensures countFree(\result) === countFree(seats)
  //@ ensures countHeld(\result) === countHeld(seats) - countHeldBy(seats, holdId)
  //@ ensures countConfirmed(\result) === countConfirmed(seats) + countHeldBy(seats, holdId)
  if (seats.length === 0) return []
  const s = seats[0]
  const rest = confirmSeats(seats.slice(1), holdId)
  if (s.tag === "held" && s.holdId === holdId) {
    return [{ tag: "confirmed", holdId }, ...rest]
  }
  return [s, ...rest]
}

// Releases every seat held or confirmed by holdId back to Free; leaves all other
// bookings untouched and guarantees zero leaked seats for holdId.
export function releaseSeats(seats: Seat[], holdId: number): Seat[] {
  //@ verify
  //@ contract Returns a same-length seat list leaving all seats not owned (held or confirmed) by holdId unchanged, with no remaining seats held or confirmed by holdId, countOwnedBy(result, holdId) equal to 0, and countFree increased by countOwnedBy(seats, holdId).
  //@ decreases seats.length
  //@ ensures \result.length === seats.length
  //@ ensures forall(i, 0 <= i && i < \result.length ==> !(( \result[i].tag === "held" || \result[i].tag === "confirmed") && \result[i].holdId === holdId))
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

// ── FIFO Waitlist Matcher (sound + FIFO-fair + complete) ──────

export function pickNextWaitlistedFrom(seats: Seat[], waitlist: WaitEntry[], idx: number): number {
  //@ verify
  //@ contract Starting at index idx (0 <= idx <= waitlist.length), returns the smallest index at or after idx whose party fits in seats (findContiguous >= 0), or -1 if no party from idx onward fits.
  //@ requires 0 <= idx && idx <= waitlist.length
  //@ decreases waitlist.length - idx
  //@ ensures \result === -1 || (idx <= \result && \result < waitlist.length)
  //@ ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  //@ ensures \result >= 0 ==> forall(j, idx <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  //@ ensures \result === -1 ==> forall(j, idx <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
  if (idx === waitlist.length) return -1
  if (findContiguous(seats, waitlist[idx].partySize) >= 0) return idx
  return pickNextWaitlistedFrom(seats, waitlist, idx + 1)
}

// Returns the index of the FIFO-earliest waitlisted party that fits in seats,
// or -1 if no waitlisted party currently fits.
export function pickNextWaitlisted(seats: Seat[], waitlist: WaitEntry[]): number {
  //@ verify
  //@ contract Returns the smallest index in waitlist whose party fits in seats (findContiguous >= 0), or -1 if no waitlisted party fits.
  //@ ensures \result === -1 || (0 <= \result && \result < waitlist.length)
  //@ ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  //@ ensures \result >= 0 ==> forall(j, 0 <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  //@ ensures \result === -1 ==> forall(j, 0 <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
  return pickNextWaitlistedFrom(seats, waitlist, 0)
}
