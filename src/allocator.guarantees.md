# Guarantees: src/allocator.ts

Generated: 2026-12-18

> Verification is **assumed** (run `lsc check` to discharge the proofs). This report vets only that each `//@ contract` faithfully describes its formal `requires`/`ensures`, via claimcheck's blind round-trip.

## Coverage

- **16** backed contracts: 16 confirmed, 0 disputed
- **0** gaps (contract with no formal spec behind it)

## Claimcheck Results

| Function | Contract | Status |
|----------|----------|--------|
| `countFree` | Bounded between 0 and the venue size; that it counts free seats comes from the function body, not the proven contract. | ✅ confirmed |
| `countHeld` | Bounded between 0 and the venue size; that it counts held seats comes from the function body, not the proven contract. | ✅ confirmed |
| `countConfirmed` | Bounded between 0 and the venue size; that it counts confirmed seats comes from the function body, not the proven contract. | ✅ confirmed |
| `countHeldBy` | Bounded between 0 and the total number of held seats; that it counts seats held by this booking comes from the function body, not the proven contract. | ✅ confirmed |
| `countOwnedBy` | Bounded between 0 and the venue size; that it counts seats owned by this booking comes from the function body, not the proven contract. | ✅ confirmed |
| `seatConservation` | Seat conservation: every seat is accounted for as free, held, or confirmed — the three counts always sum to the venue size (the boolean return value itself is unconstrained). | ✅ confirmed |
| `isFreeRun` | True exactly when every seat in the in-bounds slice of length k starting at start is free. | ✅ confirmed |
| `isFreeBlock` | True exactly when a non-empty contiguous block of k seats starting at start lies within the venue and is completely free. | ✅ confirmed |
| `findContiguousFrom` | Leftmost block search from a starting offset: returns the earliest free block of k contiguous seats at or after start, or -1 if none fits. | ✅ confirmed |
| `findContiguous` | Contiguous seat allocation: returns the leftmost block of k adjacent free seats, or -1 if k is non-positive or no such block exists. | ✅ confirmed |
| `makeFreeSeats` | Venue initialization: produces n seats that are all free, with zero held and zero confirmed. | ✅ confirmed |
| `holdBlock` | Disjoint seat hold: marks a contiguous run of k free seats as held by holdId without touching any other seat, shifting exactly k seats from free to held while leaving confirmed seats unchanged. | ✅ confirmed |
| `confirmSeats` | Booking confirmation: converts every seat held by holdId to confirmed without touching any other seat, leaving free seats unchanged and shifting exactly that booking's held count to confirmed. | ✅ confirmed |
| `releaseSeats` | Leak-free release: leaves all other bookings untouched, leaves zero seats held or confirmed by holdId, and returns exactly that booking's owned seat count to the free count. | ✅ confirmed |
| `pickNextWaitlistedFrom` | FIFO waitlist scan from a starting offset: picks the earliest waitlisted party at or after idx that can fit in a contiguous block, or -1 if none fits. | ✅ confirmed |
| `pickNextWaitlisted` | FIFO-fair waitlist selection: picks the earliest waitlisted party that currently fits in a contiguous block, skipping only parties that cannot be seated, or -1 if none fits. | ✅ confirmed |

## Confirmed Guarantees

**Bounded between 0 and the venue size; that it counts free seats comes from the function body, not the proven contract.** — `countFree`
```
countFree(seats: Seat[]): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array, and the only stated guarantee is that the result is between 0 and the number of seats, inclusive.

**Bounded between 0 and the venue size; that it counts held seats comes from the function body, not the proven contract.** — `countHeld`
```
countHeld(seats: Seat[]): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array, and the only stated guarantee is that the result is between 0 and the number of seats, inclusive.

**Bounded between 0 and the venue size; that it counts confirmed seats comes from the function body, not the proven contract.** — `countConfirmed`
```
countConfirmed(seats: Seat[]): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array, and the only stated guarantee is that the result is between 0 and the number of seats, inclusive.

**Bounded between 0 and the total number of held seats; that it counts seats held by this booking comes from the function body, not the proven contract.** — `countHeldBy`
```
countHeldBy(seats: Seat[], holdId: number): number
  ensures 0 <= \result && \result <= countHeld(seats)
```
- Back-translation: This function returns a number for the given seat array and hold id, and the only stated guarantee is that the result is between 0 and countHeld(seats), inclusive.

**Bounded between 0 and the venue size; that it counts seats owned by this booking comes from the function body, not the proven contract.** — `countOwnedBy`
```
countOwnedBy(seats: Seat[], holdId: number): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array and hold id, and the only stated guarantee is that the result is between 0 and the number of seats, inclusive.

**Seat conservation: every seat is accounted for as free, held, or confirmed — the three counts always sum to the venue size (the boolean return value itself is unconstrained).** — `seatConservation`
```
seatConservation(seats: Seat[]): boolean
  ensures countFree(seats) + countHeld(seats) + countConfirmed(seats) === seats.length
```
- Back-translation: This function returns a boolean, and the contract guarantees that the counts of free, held, and confirmed seats add up exactly to the array length.

**True exactly when every seat in the in-bounds slice of length k starting at start is free.** — `isFreeRun`
```
isFreeRun(seats: Seat[], start: number, k: number): boolean
  requires 0 <= start && 0 <= k && start + k <= seats.length
  ensures \result === forall(j, start <= j && j < start + k ==> seats[j].tag === "free")
```
- Back-translation: Under the stated index bounds, this function returns exactly whether every seat in the half-open range [start, start + k) has tag "free".

**True exactly when a non-empty contiguous block of k seats starting at start lies within the venue and is completely free.** — `isFreeBlock`
```
isFreeBlock(seats: Seat[], start: number, k: number): boolean
  ensures \result === (0 <= start && 0 < k && start + k <= seats.length && forall(j, start <= j && j < start + k ==> seats[j].tag === "free"))
```
- Back-translation: This function returns exactly whether start and k describe a nonempty in-bounds block and every seat in that block has tag "free".

**Leftmost block search from a starting offset: returns the earliest free block of k contiguous seats at or after start, or -1 if none fits.** — `findContiguousFrom`
```
findContiguousFrom(seats: Seat[], k: number, start: number): number
  requires k > 0 && 0 <= start
  ensures \result === -1 || (start <= \result && \result + k <= seats.length)
  ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  ensures \result >= 0 ==> forall(s, start <= s && s < \result ==> !isFreeBlock(seats, s, k))
  ensures \result === -1 ==> forall(s, start <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
```
- Back-translation: Given a positive block size k and a starting search index start, this function either returns -1 or returns an index at or after start where a free block of size k begins. If it returns an index, that block is free and no earlier index in the search range starts such a block. If it returns -1, then no such block exists at or after start within bounds.

**Contiguous seat allocation: returns the leftmost block of k adjacent free seats, or -1 if k is non-positive or no such block exists.** — `findContiguous`
```
findContiguous(seats: Seat[], k: number): number
  ensures k <= 0 ==> \result === -1
  ensures \result === -1 || (0 <= \result && \result + k <= seats.length)
  ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  ensures \result >= 0 ==> forall(s, 0 <= s && s < \result ==> !isFreeBlock(seats, s, k))
  ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
```
- Back-translation: This function searches for a free block of size k starting from index 0. If k is nonpositive, it guarantees only that the result is -1. Otherwise, it either returns -1 or returns the earliest index where a free block of size k begins; and if it returns -1 for positive k, then no such block exists anywhere in bounds.

**Venue initialization: produces n seats that are all free, with zero held and zero confirmed.** — `makeFreeSeats`
```
makeFreeSeats(n: number): Seat[]
  requires n >= 0
  ensures \result.length === n
  ensures forall(i, 0 <= i && i < n ==> \result[i].tag === "free")
  ensures countFree(\result) === n
  ensures countHeld(\result) === 0
  ensures countConfirmed(\result) === 0
```
- Back-translation: Given a nonnegative n, this function returns an array of length n in which every seat is tagged "free". It also guarantees that the free count is n, the held count is 0, and the confirmed count is 0.

**Disjoint seat hold: marks a contiguous run of k free seats as held by holdId without touching any other seat, shifting exactly k seats from free to held while leaving confirmed seats unchanged.** — `holdBlock`
```
holdBlock(seats: Seat[], start: number, k: number, holdId: number): Seat[]
  requires 0 <= start && 0 <= k && start + k <= seats.length
  requires forall(j, start <= j && j < start + k ==> seats[j].tag === "free")
  ensures \result.length === seats.length
  ensures forall(i, start <= i && i < start + k ==> \result[i].tag === "held" && \result[i].holdId === holdId)
  ensures forall(i, (0 <= i && i < start) || (start + k <= i && i < seats.length) ==> \result[i] === seats[i])
  ensures countFree(\result) === countFree(seats) - k
  ensures countHeld(\result) === countHeld(seats) + k
  ensures countConfirmed(\result) === countConfirmed(seats)
```
- Back-translation: Given an in-bounds range [start, start + k) whose seats are all free, this function returns an array of the same length where exactly that range is changed so that each seat there is tagged "held" with the given holdId, all seats outside the range are unchanged, the free count decreases by k, the held count increases by k, and the confirmed count stays the same.

**Booking confirmation: converts every seat held by holdId to confirmed without touching any other seat, leaving free seats unchanged and shifting exactly that booking's held count to confirmed.** — `confirmSeats`
```
confirmSeats(seats: Seat[], holdId: number): Seat[]
  ensures \result.length === seats.length
  ensures forall(i, 0 <= i && i < seats.length ==> (seats[i].tag === "held" && seats[i].holdId === holdId ? (\result[i].tag === "confirmed" && \result[i].holdId === holdId) : \result[i] === seats[i]))
  ensures countFree(\result) === countFree(seats)
  ensures countHeld(\result) === countHeld(seats) - countHeldBy(seats, holdId)
  ensures countConfirmed(\result) === countConfirmed(seats) + countHeldBy(seats, holdId)
```
- Back-translation: This function returns an array of the same length where every seat that was tagged "held" with the given holdId becomes tagged "confirmed" with the same holdId, and every other seat is unchanged. It also guarantees that the free count is unchanged, the held count decreases by countHeldBy(seats, holdId), and the confirmed count increases by countHeldBy(seats, holdId).

**Leak-free release: leaves all other bookings untouched, leaves zero seats held or confirmed by holdId, and returns exactly that booking's owned seat count to the free count.** — `releaseSeats`
```
releaseSeats(seats: Seat[], holdId: number): Seat[]
  ensures \result.length === seats.length
  ensures forall(i, 0 <= i && i < \result.length ==> !(( \result[i].tag === "held" || \result[i].tag === "confirmed") && \result[i].holdId === holdId))
  ensures forall(i, 0 <= i && i < seats.length ==> !((seats[i].tag === "held" || seats[i].tag === "confirmed") && seats[i].holdId === holdId) ==> \result[i] === seats[i])
  ensures countFree(\result) === countFree(seats) + countOwnedBy(seats, holdId)
  ensures countOwnedBy(\result, holdId) === 0
```
- Back-translation: This function returns an array of the same length in which no seat is held or confirmed with the given holdId. Any seat that did not originally have tag "held" or "confirmed" with that holdId is unchanged. It also guarantees that the free-seat count increases by countOwnedBy(seats, holdId), and that afterwards countOwnedBy(result, holdId) is 0.

**FIFO waitlist scan from a starting offset: picks the earliest waitlisted party at or after idx that can fit in a contiguous block, or -1 if none fits.** — `pickNextWaitlistedFrom`
```
pickNextWaitlistedFrom(seats: Seat[], waitlist: WaitEntry[], idx: number): number
  requires 0 <= idx && idx <= waitlist.length
  ensures \result === -1 || (idx <= \result && \result < waitlist.length)
  ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  ensures \result >= 0 ==> forall(j, idx <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  ensures \result === -1 ==> forall(j, idx <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
```
- Back-translation: Starting from waitlist index idx, this function either returns -1 or returns an index in the waitlist at or after idx. If it returns an index, that waitlist entry's party size has some contiguous placement in seats, and every earlier waitlist entry from idx up to just before the result has no contiguous placement. If it returns -1, then no waitlist entry from idx onward has any contiguous placement.

**FIFO-fair waitlist selection: picks the earliest waitlisted party that currently fits in a contiguous block, skipping only parties that cannot be seated, or -1 if none fits.** — `pickNextWaitlisted`
```
pickNextWaitlisted(seats: Seat[], waitlist: WaitEntry[]): number
  ensures \result === -1 || (0 <= \result && \result < waitlist.length)
  ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  ensures \result >= 0 ==> forall(j, 0 <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  ensures \result === -1 ==> forall(j, 0 <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
```
- Back-translation: This function either returns -1 or returns a waitlist index. If it returns an index, that waitlist entry's party size has some contiguous placement in seats, and every earlier waitlist entry has no contiguous placement. If it returns -1, then no waitlist entry has any contiguous placement.

