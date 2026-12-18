# Guarantees: src/allocator.ts

Generated: 2026-12-18

> Verification is **assumed** (run `lsc check` to discharge the proofs). This report vets only that each `//@ contract` faithfully describes its formal `requires`/`ensures`, via claimcheck's blind round-trip.

## Coverage

- **16** backed contracts: 16 confirmed, 0 disputed
- **0** gaps (contract with no formal spec behind it)

## Claimcheck Results

| Function | Contract | Status |
|----------|----------|--------|
| `countFree` | Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countHeld` | Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countConfirmed` | Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countHeldBy` | Returns a number between 0 and countHeld(seats), inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `countOwnedBy` | Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause). | ✅ confirmed |
| `seatConservation` | Establishes that countFree, countHeld, and countConfirmed sum to seats.length (the boolean return value itself is not constrained). | ✅ confirmed |
| `isFreeRun` | For an in-bounds range [start, start + k), returns true if and only if every seat in that range has tag "free". | ✅ confirmed |
| `isFreeBlock` | Returns true if and only if k > 0, [start, start + k) is within bounds of seats, and every seat in that range has tag "free". | ✅ confirmed |
| `findContiguousFrom` | For k > 0 and start >= 0, returns the smallest index at or after start where an in-bounds free block of length k begins, or -1 if no such block starts at or after start. | ✅ confirmed |
| `findContiguous` | Returns -1 when k <= 0; otherwise returns the smallest in-bounds index where a free block of length k begins, or -1 if no such block exists. | ✅ confirmed |
| `makeFreeSeats` | For n >= 0, returns a list of n seats all with tag "free", with countFree equal to n and countHeld and countConfirmed both 0. | ✅ confirmed |
| `holdBlock` | Given an in-bounds range [start, start + k) of free seats, returns a same-length seat list where those k seats are held by holdId, all other seats are unchanged, countFree decreases by k, countHeld increases by k, and countConfirmed is unchanged. | ✅ confirmed |
| `confirmSeats` | Returns a same-length seat list where every seat held by holdId becomes confirmed with holdId and all other seats are unchanged, preserving countFree while shifting countHeldBy(seats, holdId) from countHeld to countConfirmed. | ✅ confirmed |
| `releaseSeats` | Returns a same-length seat list leaving all seats not owned (held or confirmed) by holdId unchanged, with no remaining seats held or confirmed by holdId, countOwnedBy(result, holdId) equal to 0, and countFree increased by countOwnedBy(seats, holdId). | ✅ confirmed |
| `pickNextWaitlistedFrom` | Starting at index idx (0 <= idx <= waitlist.length), returns the smallest index at or after idx whose party fits in seats (findContiguous >= 0), or -1 if no party from idx onward fits. | ✅ confirmed |
| `pickNextWaitlisted` | Returns the smallest index in waitlist whose party fits in seats (findContiguous >= 0), or -1 if no waitlisted party fits. | ✅ confirmed |

## Confirmed Guarantees

**Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countFree`
```
countFree(seats: Seat[]): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array, and the contract only guarantees that the result is between 0 and the number of seats, inclusive.

**Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countHeld`
```
countHeld(seats: Seat[]): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array, and the contract only guarantees that the result is between 0 and the number of seats, inclusive.

**Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countConfirmed`
```
countConfirmed(seats: Seat[]): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array, and the contract only guarantees that the result is between 0 and the number of seats, inclusive.

**Returns a number between 0 and countHeld(seats), inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countHeldBy`
```
countHeldBy(seats: Seat[], holdId: number): number
  ensures 0 <= \result && \result <= countHeld(seats)
```
- Back-translation: This function returns a number for the given seat array and hold ID, and the contract only guarantees that the result is between 0 and countHeld(seats), inclusive.

**Returns a number between 0 and seats.length, inclusive (the counting semantics themselves come from the function body, not the ensures clause).** — `countOwnedBy`
```
countOwnedBy(seats: Seat[], holdId: number): number
  ensures 0 <= \result && \result <= seats.length
```
- Back-translation: This function returns a number for the given seat array and hold ID, and the contract only guarantees that the result is between 0 and seats.length, inclusive.

**Establishes that countFree, countHeld, and countConfirmed sum to seats.length (the boolean return value itself is not constrained).** — `seatConservation`
```
seatConservation(seats: Seat[]): boolean
  ensures countFree(seats) + countHeld(seats) + countConfirmed(seats) === seats.length
```
- Back-translation: This boolean-valued function is guaranteed to satisfy that the number of free seats plus the number of held seats plus the number of confirmed seats equals the array length.

**For an in-bounds range [start, start + k), returns true if and only if every seat in that range has tag "free".** — `isFreeRun`
```
isFreeRun(seats: Seat[], start: number, k: number): boolean
  requires 0 <= start && 0 <= k && start + k <= seats.length
  ensures \result === forall(j, start <= j && j < start + k ==> seats[j].tag === "free")
```
- Back-translation: For a valid start index and length k, this boolean result is exactly equivalent to saying that every seat at indices start through start + k - 1 has tag "free".

**Returns true if and only if k > 0, [start, start + k) is within bounds of seats, and every seat in that range has tag "free".** — `isFreeBlock`
```
isFreeBlock(seats: Seat[], start: number, k: number): boolean
  ensures \result === (0 <= start && 0 < k && start + k <= seats.length && forall(j, start <= j && j < start + k ==> seats[j].tag === "free"))
```
- Back-translation: This boolean result is exactly equivalent to the conjunction that start is nonnegative, k is positive, start + k is within the array bounds, and every seat in that range has tag "free".

**For k > 0 and start >= 0, returns the smallest index at or after start where an in-bounds free block of length k begins, or -1 if no such block starts at or after start.** — `findContiguousFrom`
```
findContiguousFrom(seats: Seat[], k: number, start: number): number
  requires k > 0 && 0 <= start
  ensures \result === -1 || (start <= \result && \result + k <= seats.length)
  ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  ensures \result >= 0 ==> forall(s, start <= s && s < \result ==> !isFreeBlock(seats, s, k))
  ensures \result === -1 ==> forall(s, start <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
```
- Back-translation: Given a positive block size k and a nonnegative start index, this function either returns -1 or returns an index at or after start where a length-k free block begins. If it returns an index, that index is within bounds, that position is a free block, and there is no earlier free block of size k starting between start and the returned index. If it returns -1, then there is no free block of size k starting at any position s >= start that still fits within the array.

**Returns -1 when k <= 0; otherwise returns the smallest in-bounds index where a free block of length k begins, or -1 if no such block exists.** — `findContiguous`
```
findContiguous(seats: Seat[], k: number): number
  ensures k <= 0 ==> \result === -1
  ensures \result === -1 || (0 <= \result && \result + k <= seats.length)
  ensures \result >= 0 ==> isFreeBlock(seats, \result, k)
  ensures \result >= 0 ==> forall(s, 0 <= s && s < \result ==> !isFreeBlock(seats, s, k))
  ensures k > 0 && \result === -1 ==> forall(s, 0 <= s && s + k <= seats.length ==> !isFreeBlock(seats, s, k))
```
- Back-translation: This function searches from the beginning of the array for a free block of size k. If k is nonpositive, it must return -1. Otherwise it either returns -1 or a valid starting index for a free block of size k. If it returns an index, that index is within bounds, that position is a free block, and there is no earlier free block of size k. If k is positive and it returns -1, then no free block of size k exists anywhere in the array.

**For n >= 0, returns a list of n seats all with tag "free", with countFree equal to n and countHeld and countConfirmed both 0.** — `makeFreeSeats`
```
makeFreeSeats(n: number): Seat[]
  requires n >= 0
  ensures \result.length === n
  ensures forall(i, 0 <= i && i < n ==> \result[i].tag === "free")
  ensures countFree(\result) === n
  ensures countHeld(\result) === 0
  ensures countConfirmed(\result) === 0
```
- Back-translation: Given a nonnegative n, this function returns a seat array of length n in which every entry has tag "free". Its counted free seats equal n, and its counted held and confirmed seats are both 0.

**Given an in-bounds range [start, start + k) of free seats, returns a same-length seat list where those k seats are held by holdId, all other seats are unchanged, countFree decreases by k, countHeld increases by k, and countConfirmed is unchanged.** — `holdBlock`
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
- Back-translation: Given a valid range [start, start + k) that lies within the array and is entirely free, this function returns a new seat array of the same length where exactly that range is replaced by held seats with the given holdId, and all positions outside the range are unchanged. The free count decreases by k, the held count increases by k, and the confirmed count stays the same.

**Returns a same-length seat list where every seat held by holdId becomes confirmed with holdId and all other seats are unchanged, preserving countFree while shifting countHeldBy(seats, holdId) from countHeld to countConfirmed.** — `confirmSeats`
```
confirmSeats(seats: Seat[], holdId: number): Seat[]
  ensures \result.length === seats.length
  ensures forall(i, 0 <= i && i < seats.length ==> (seats[i].tag === "held" && seats[i].holdId === holdId ? (\result[i].tag === "confirmed" && \result[i].holdId === holdId) : \result[i] === seats[i]))
  ensures countFree(\result) === countFree(seats)
  ensures countHeld(\result) === countHeld(seats) - countHeldBy(seats, holdId)
  ensures countConfirmed(\result) === countConfirmed(seats) + countHeldBy(seats, holdId)
```
- Back-translation: This function returns a same-length seat array where each seat that was held with the given holdId becomes confirmed with that same holdId, and every other seat is unchanged. The free count stays the same, the held count decreases by the number of seats held by that holdId, and the confirmed count increases by that same number.

**Returns a same-length seat list leaving all seats not owned (held or confirmed) by holdId unchanged, with no remaining seats held or confirmed by holdId, countOwnedBy(result, holdId) equal to 0, and countFree increased by countOwnedBy(seats, holdId).** — `releaseSeats`
```
releaseSeats(seats: Seat[], holdId: number): Seat[]
  ensures \result.length === seats.length
  ensures forall(i, 0 <= i && i < \result.length ==> !(( \result[i].tag === "held" || \result[i].tag === "confirmed") && \result[i].holdId === holdId))
  ensures forall(i, 0 <= i && i < seats.length ==> !((seats[i].tag === "held" || seats[i].tag === "confirmed") && seats[i].holdId === holdId) ==> \result[i] === seats[i])
  ensures countFree(\result) === countFree(seats) + countOwnedBy(seats, holdId)
  ensures countOwnedBy(\result, holdId) === 0
```
- Back-translation: This function returns a same-length seat array with no held or confirmed seat carrying the given holdId. Any seat that did not originally have tag "held" or "confirmed" with that holdId is left unchanged. The free count increases by countOwnedBy(seats, holdId), and afterward countOwnedBy(result, holdId) is 0.

**Starting at index idx (0 <= idx <= waitlist.length), returns the smallest index at or after idx whose party fits in seats (findContiguous >= 0), or -1 if no party from idx onward fits.** — `pickNextWaitlistedFrom`
```
pickNextWaitlistedFrom(seats: Seat[], waitlist: WaitEntry[], idx: number): number
  requires 0 <= idx && idx <= waitlist.length
  ensures \result === -1 || (idx <= \result && \result < waitlist.length)
  ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  ensures \result >= 0 ==> forall(j, idx <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  ensures \result === -1 ==> forall(j, idx <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
```
- Back-translation: Given a valid starting waitlist index idx, this function either returns -1 or returns a waitlist index at or after idx. If it returns an index, that waitlist entry's party size has some contiguous placement in seats, and every earlier waitlist entry from idx up to but not including the returned index has no contiguous placement. If it returns -1, then no waitlist entry from idx onward has a contiguous placement.

**Returns the smallest index in waitlist whose party fits in seats (findContiguous >= 0), or -1 if no waitlisted party fits.** — `pickNextWaitlisted`
```
pickNextWaitlisted(seats: Seat[], waitlist: WaitEntry[]): number
  ensures \result === -1 || (0 <= \result && \result < waitlist.length)
  ensures \result >= 0 ==> findContiguous(seats, waitlist[\result].partySize) >= 0
  ensures \result >= 0 ==> forall(j, 0 <= j && j < \result ==> findContiguous(seats, waitlist[j].partySize) === -1)
  ensures \result === -1 ==> forall(j, 0 <= j && j < waitlist.length ==> findContiguous(seats, waitlist[j].partySize) === -1)
```
- Back-translation: This function either returns -1 or returns a valid waitlist index. If it returns an index, that waitlist entry's party size has some contiguous placement in seats, and every earlier waitlist entry has no contiguous placement. If it returns -1, then no waitlist entry in the waitlist has a contiguous placement.

