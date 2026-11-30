// Quintet — Level 0 Abstract Protocol Spec (Contract-Driven / Assume-Guarantee)
//
// Compare this with specs/quintet.qnt (Level 1 deterministic spec):
//   Here, Quint does NOT implement a search algorithm for `findContiguous` at all!
//   Instead, `requestHold` and `promoteWaitlist` assume ONLY the LemmaScript
//   contract of `findContiguous` from src/allocator.ts:
//
//     - Soundness:    chosen `start` satisfies `isFreeBlock(seats, start, k)`
//     - Completeness: waitlist only when NO `start` satisfies `isFreeBlock(seats, start, k)`
//
//   Because `validStarts.oneOf()` picks ANY valid contiguous block
//   nondeterministically, verifying `SafetyInv` here proves that the protocol
//   works for *every* sound-and-complete allocator (leftmost, rightmost,
//   best-fit, O(N) sliding window, segment tree) — without duplicating the
//   allocator algorithm in Quint.
module quintet_abstract {
  pure val NUM_SEATS = 5
  pure val HOLD_TTL = 2
  pure val USERS = Set("alice", "bob", "carol")
  pure val PARTY_SIZES = Set(1, 2, 3)

  type Seat =
    | Free
    | Held(int)
    | Confirmed(int)

  type HoldStatus =
    | Active
    | ConfirmedHold
    | Expired
    | Cancelled

  type Hold = {
    id: int,
    user: str,
    partySize: int,
    start: int,
    expiresAt: int,
    confirmedAt: int,
    status: HoldStatus,
  }

  type WaitEntry = {
    user: str,
    partySize: int,
  }

  // ── Declarative contract predicates (NO search algorithm!) ──

  // Mirrors LemmaScript's `isFreeBlock` specification predicate.
  pure def isFreeBlock(seats: List[Seat], start: int, k: int): bool =
    start >= 0 and
    k > 0 and
    start + k <= seats.length() and
    0.to(k - 1).forall(offset => seats[start + offset] == Free)

  // The set of ALL valid starting indices permitted by LemmaScript's contract:
  //   soundness:    start.in(validStarts(seats, k))  <==>  isFreeBlock(seats, start, k)
  //   completeness: validStarts(seats, k).size() == 0 <==> no free block of size k exists
  pure def validStarts(seats: List[Seat], k: int): Set[int] =
    seats.indices().filter(i => isFreeBlock(seats, i, k))

  pure def hasFreeBlock(seats: List[Seat], k: int): bool =
    validStarts(seats, k).size() > 0

  // Mirrors LemmaScript's pointwise + frame contracts for seat updates.
  pure def holdBlock(seats: List[Seat], start: int, k: int, holdId: int): List[Seat] =
    range(0, seats.length()).foldl([], (acc, i) =>
      if (start <= i and i < start + k) acc.append(Held(holdId))
      else acc.append(seats[i])
    )

  pure def confirmSeats(seats: List[Seat], holdId: int): List[Seat] =
    seats.foldl([], (acc, s) =>
      if (s == Held(holdId)) acc.append(Confirmed(holdId))
      else acc.append(s)
    )

  pure def releaseSeats(seats: List[Seat], holdId: int): List[Seat] =
    seats.foldl([], (acc, s) =>
      if (s == Held(holdId) or s == Confirmed(holdId)) acc.append(Free)
      else acc.append(s)
    )

  // Declarative FIFO contract for pickNextWaitlisted:
  //   idx is the unique index where entry fits AND no earlier entry fits.
  pure def isFifoNext(seats: List[Seat], wl: List[WaitEntry], idx: int): bool =
    0 <= idx and idx < wl.length() and
    hasFreeBlock(seats, wl[idx].partySize) and
    0.to(idx - 1).forall(j => not(hasFreeBlock(seats, wl[j].partySize)))

  pure def eligibleFifoIndices(seats: List[Seat], wl: List[WaitEntry]): Set[int] =
    wl.indices().filter(idx => isFifoNext(seats, wl, idx))

  pure def removeAt(wl: List[WaitEntry], idx: int): List[WaitEntry] =
    range(0, wl.length()).foldl([], (acc, i) =>
      if (i == idx) acc else acc.append(wl[i])
    )

  pure def countFree(seats: List[Seat]): int =
    seats.foldl(0, (acc, s) => if (s == Free) acc + 1 else acc)

  pure def countHeld(seats: List[Seat]): int =
    seats.foldl(0, (acc, s) => match s { | Held(_) => acc + 1 | _ => acc })

  pure def countConfirmed(seats: List[Seat]): int =
    seats.foldl(0, (acc, s) => match s { | Confirmed(_) => acc + 1 | _ => acc })

  pure def seatBelongsTo(s: Seat, holdId: int): bool =
    s == Held(holdId) or s == Confirmed(holdId)

  pure def userInWaitlist(wl: List[WaitEntry], u: str): bool =
    wl.indices().exists(i => wl[i].user == u)

  // ── Protocol state ──────────────────────────────────────────

  var now: int
  var seats: List[Seat]
  var holds: int -> Hold
  var waitlist: List[WaitEntry]
  var nextHoldId: int
  // Explicit promotion phase so each promoted party can ALSO pick
  // ANY valid free block nondeterministically!
  var promoting: bool

  action init = all {
    now' = 0,
    seats' = [Free, Free, Free, Free, Free],
    holds' = Map(),
    waitlist' = [],
    nextHoldId' = 1,
    promoting' = false,
  }

  // Shopper requests k seats: picks ANY valid block permitted by LemmaScript's
  // `(sound ∧ complete)` contract — NOT hardcoded to leftmost!
  action requestHold(u: str, k: int): bool = {
    val starts = validStarts(seats, k)
    all {
      not(promoting),
      not(userInWaitlist(waitlist, u)),
      if (starts.size() > 0) {
        nondet start = starts.oneOf()
        val hid = nextHoldId
        val h = {
          id: hid,
          user: u,
          partySize: k,
          start: start,
          expiresAt: now + HOLD_TTL,
          confirmedAt: -1,
          status: Active,
        }
        all {
          seats' = holdBlock(seats, start, k, hid),
          holds' = holds.put(hid, h),
          waitlist' = waitlist,
          nextHoldId' = hid + 1,
          now' = now,
          promoting' = false,
        }
      } else all {
        seats' = seats,
        holds' = holds,
        waitlist' = waitlist.append({ user: u, partySize: k }),
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = false,
      },
    }
  }

  // One step of cascading FIFO promotion, picking ANY valid free block for
  // the FIFO-earliest eligible waitlisted party!
  action promoteStep: bool = {
    val fifo = eligibleFifoIndices(seats, waitlist)
    all {
      promoting,
      if (fifo.size() > 0) {
        nondet idx = fifo.oneOf()
        val entry = waitlist[idx]
        nondet start = validStarts(seats, entry.partySize).oneOf()
        val hid = nextHoldId
        val h = {
          id: hid,
          user: entry.user,
          partySize: entry.partySize,
          start: start,
          expiresAt: now + HOLD_TTL,
          confirmedAt: -1,
          status: Active,
        }
        val nextSeats = holdBlock(seats, start, entry.partySize, hid)
        val nextWl = removeAt(waitlist, idx)
        all {
          seats' = nextSeats,
          holds' = holds.put(hid, h),
          waitlist' = nextWl,
          nextHoldId' = hid + 1,
          now' = now,
          promoting' = eligibleFifoIndices(nextSeats, nextWl).size() > 0,
        }
      } else all {
        seats' = seats,
        holds' = holds,
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = false,
      },
    }
  }

  action confirmHold(hid: int): bool = all {
    not(promoting),
    hid.in(holds.keys()),
    val h = holds.get(hid)
    if (h.status == Active and now < h.expiresAt) all {
      seats' = confirmSeats(seats, hid),
      holds' = holds.set(hid, { ...h, status: ConfirmedHold, confirmedAt: now }),
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      promoting' = false,
    } else if (h.status == Active and now >= h.expiresAt) {
      val freed = releaseSeats(seats, hid)
      all {
        seats' = freed,
        holds' = holds.set(hid, { ...h, status: Expired }),
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = eligibleFifoIndices(freed, waitlist).size() > 0,
      }
    } else all {
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      promoting' = false,
    },
  }

  action cancelHold(hid: int): bool = all {
    not(promoting),
    hid.in(holds.keys()),
    val h = holds.get(hid)
    all {
      h.status == Active or h.status == ConfirmedHold,
      val freed = releaseSeats(seats, hid)
      all {
        seats' = freed,
        holds' = holds.set(hid, { ...h, status: Cancelled }),
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = eligibleFifoIndices(freed, waitlist).size() > 0,
      },
    },
  }

  action tick: bool = all {
    not(promoting),
    now' = now + 1,
    seats' = seats,
    holds' = holds,
    waitlist' = waitlist,
    nextHoldId' = nextHoldId,
    promoting' = false,
  }

  action sweepExpired: bool = {
    val expiredIds = holds.keys().filter(hid => {
      val h = holds.get(hid)
      h.status == Active and now >= h.expiresAt
    })
    val swept = expiredIds.fold({ seats: seats, holds: holds }, (acc, hid) => {
      val h = acc.holds.get(hid)
      {
        seats: releaseSeats(acc.seats, hid),
        holds: acc.holds.set(hid, { ...h, status: Expired }),
      }
    })
    all {
      not(promoting),
      expiredIds.size() > 0,
      seats' = swept.seats,
      holds' = swept.holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      promoting' = eligibleFifoIndices(swept.seats, waitlist).size() > 0,
    }
  }

  action leaveWaitlist(u: str): bool = {
    val idx = waitlist.indices().fold(-1, (acc, i) =>
      if (acc == -1 and waitlist[i].user == u) i else acc
    )
    all {
      not(promoting),
      idx != -1,
      waitlist' = removeAt(waitlist, idx),
      seats' = seats,
      holds' = holds,
      nextHoldId' = nextHoldId,
      now' = now,
      promoting' = false,
    }
  }

  action step = any {
    promoteStep,
    nondet u = USERS.oneOf()
    nondet k = PARTY_SIZES.oneOf()
    requestHold(u, k),
    all {
      holds.keys().size() > 0,
      nondet hid = holds.keys().oneOf()
      confirmHold(hid),
    },
    all {
      holds.keys().size() > 0,
      nondet hid = holds.keys().oneOf()
      cancelHold(hid),
    },
    tick,
    sweepExpired,
    nondet u = USERS.oneOf()
    leaveWaitlist(u),
  }

  // ── Safety Invariants (hold for ANY sound & complete allocator!) ──

  val SeatConservationInv =
    seats.length() == NUM_SEATS and
    countFree(seats) + countHeld(seats) + countConfirmed(seats) == NUM_SEATS

  val SeatOwnershipInv =
    seats.indices().forall(i => match seats[i] {
      | Free => true
      | Held(hid) =>
          hid.in(holds.keys()) and {
            val h = holds.get(hid)
            h.status == Active and h.start <= i and i < h.start + h.partySize
          }
      | Confirmed(hid) =>
          hid.in(holds.keys()) and {
            val h = holds.get(hid)
            h.status == ConfirmedHold and h.start <= i and i < h.start + h.partySize
          }
    }) and
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      h.start >= 0 and h.partySize > 0 and h.start + h.partySize <= NUM_SEATS and
      match h.status {
        | Active =>
            seats.indices().forall(i =>
              (h.start <= i and i < h.start + h.partySize) implies (seats[i] == Held(hid))
            )
        | ConfirmedHold =>
            seats.indices().forall(i =>
              (h.start <= i and i < h.start + h.partySize) implies (seats[i] == Confirmed(hid))
            )
        | Expired =>
            seats.indices().forall(i => not(seatBelongsTo(seats[i], hid)))
        | Cancelled =>
            seats.indices().forall(i => not(seatBelongsTo(seats[i], hid)))
      }
    })

  val ConfirmedBeforeExpiryInv =
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      (h.status == ConfirmedHold) implies (h.confirmedAt >= 0 and h.confirmedAt < h.expiresAt)
    })

  val WaitlistUniqueInv =
    waitlist.indices().forall(i =>
      waitlist.indices().forall(j => i == j or waitlist[i].user != waitlist[j].user)
    )

  val noUnsweptExpired =
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      not(h.status == Active and now >= h.expiresAt)
    })

  val NoWastedCapacityInv =
    promoting or not(noUnsweptExpired) or (eligibleFifoIndices(seats, waitlist).size() == 0)

  val SafetyInv =
    SeatConservationInv and
    SeatOwnershipInv and
    ConfirmedBeforeExpiryInv and
    WaitlistUniqueInv and
    NoWastedCapacityInv

  // Witness: a non-leftmost block was actually chosen by nondeterminism!
  val nonLeftmostPlacementWitness =
    holds.keys().exists(hid => {
      val h = holds.get(hid)
      h.status == Active and h.start > 0 and isFreeBlock(seats, 0, 1)
    })
}
