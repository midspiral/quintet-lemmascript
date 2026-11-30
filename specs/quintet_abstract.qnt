// Quintet — Contract-Driven Protocol Spec Importing Auto-Generated LemmaScript Contracts!
//
// `src/allocator.contracts.qnt` is generated directly from `src/allocator.ts`
// via `lsc check --backend=quint src/allocator.ts` (LemmaScript-quint).
//
// Zero duplicated types (`Seat`, `WaitEntry`), zero hand-written search loops:
//   - `findContiguous_valid(seats, k)` executes the LemmaScript `//@ ensures`
//     contract of `findContiguous` directly as a Quint nondeterministic oracle!
//   - `pickNextWaitlisted_valid(seats, waitlist)` executes the LemmaScript
//     `//@ ensures` contract of `pickNextWaitlisted` directly!
//   - `holdBlock_requires(...)` is checked directly before every seat allocation
//     so Quint verifies the protocol never violates LemmaScript's `//@ requires`!
//   - `holdBlock_ensures`, `confirmSeats_ensures`, `releaseSeats_ensures` are
//     checked against every seat transition!
//
// Try weakening a `//@ ensures` line in `src/allocator.ts` (e.g. removing
// completeness on `findContiguous`), regenerating `src/allocator.contracts.qnt`,
// and re-running `npm run quint:abstract`: Quint immediately catches that your
// LemmaScript contract is no longer strong enough for `NoWastedCapacityInv`!
module quintet_abstract {
  import allocator_contracts.* from "../src/allocator.contracts"

  pure val NUM_SEATS = 5
  pure val HOLD_TTL = 2
  pure val USERS = Set("alice", "bob", "carol")
  pure val PARTY_SIZES = Set(1, 2, 3)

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

  // Concrete seat-list transformers checked directly against LemmaScript's
  // generated `holdBlock_ensures` / `confirmSeats_ensures` / `releaseSeats_ensures`.
  pure def applyHoldBlock(seats: List[Seat], start: int, k: int, holdId: int): List[Seat] =
    range(0, seats.length()).foldl([], (acc, i) =>
      if (start <= i and i < start + k) acc.append(Held({ holdId: holdId }))
      else acc.append(seats[i])
    )

  pure def applyConfirmSeats(seats: List[Seat], holdId: int): List[Seat] =
    seats.foldl([], (acc, s) =>
      if (Seat_is_held(s) and Seat_holdId(s) == holdId) acc.append(Confirmed({ holdId: holdId }))
      else acc.append(s)
    )

  pure def applyReleaseSeats(seats: List[Seat], holdId: int): List[Seat] =
    seats.foldl([], (acc, s) =>
      if ((Seat_is_held(s) or Seat_is_confirmed(s)) and Seat_holdId(s) == holdId) acc.append(Free)
      else acc.append(s)
    )

  pure def removeAt(wl: List[WaitEntry], idx: int): List[WaitEntry] =
    range(0, wl.length()).foldl([], (acc, i) =>
      if (i == idx) acc else acc.append(wl[i])
    )

  pure def seatBelongsTo(s: Seat, holdId: int): bool =
    (Seat_is_held(s) or Seat_is_confirmed(s)) and Seat_holdId(s) == holdId

  pure def userInWaitlist(wl: List[WaitEntry], u: str): bool =
    wl.indices().exists(i => wl[i].user == u)

  // ── Protocol state ──────────────────────────────────────────

  var now: int
  var seats: List[Seat]
  var holds: int -> Hold
  var waitlist: List[WaitEntry]
  var nextHoldId: int
  var promoting: bool
  // Tracks whether every LemmaScript precondition & postcondition held on every step
  var contractsSatisfied: bool

  action init = all {
    now' = 0,
    seats' = [Free, Free, Free, Free, Free],
    holds' = Map(),
    waitlist' = [],
    nextHoldId' = 1,
    promoting' = false,
    contractsSatisfied' = makeFreeSeats_requires(NUM_SEATS) and makeFreeSeats_ensures(NUM_SEATS, [Free, Free, Free, Free, Free]),
  }

  // Shopper requests k seats: queries the AUTO-GENERATED LemmaScript contract
  // oracle `findContiguous_valid(seats, k)`!
  action requestHold(u: str, k: int): bool = {
    val valid = findContiguous_valid(seats, k)
    all {
      not(promoting),
      not(userInWaitlist(waitlist, u)),
      valid.size() > 0,
      nondet start = valid.oneOf()
      if (start >= 0) {
        val hid = nextHoldId
        val reqOk = holdBlock_requires(seats, start, k, hid)
        val nextSeats = applyHoldBlock(seats, start, k, hid)
        val ensOk = holdBlock_ensures(seats, start, k, hid, nextSeats)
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
          seats' = nextSeats,
          holds' = holds.put(hid, h),
          waitlist' = waitlist,
          nextHoldId' = hid + 1,
          now' = now,
          promoting' = false,
          contractsSatisfied' = contractsSatisfied and reqOk and ensOk,
        }
      } else all {
        seats' = seats,
        holds' = holds,
        waitlist' = waitlist.append({ user: u, partySize: k }),
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = false,
        contractsSatisfied' = contractsSatisfied,
      },
    }
  }

  // One step of cascading FIFO promotion using the AUTO-GENERATED LemmaScript
  // contract oracles `pickNextWaitlisted_valid` and `findContiguous_valid`!
  action promoteStep: bool = {
    val validIdxs = pickNextWaitlisted_valid(seats, waitlist)
    all {
      promoting,
      validIdxs.size() > 0,
      nondet idx = validIdxs.oneOf()
      if (idx >= 0) {
        val entry = waitlist[idx]
        val validStarts = findContiguous_valid(seats, entry.partySize).filter(s => s >= 0)
        all {
          validStarts.size() > 0,
          nondet start = validStarts.oneOf()
          val hid = nextHoldId
          val reqOk = holdBlock_requires(seats, start, entry.partySize, hid)
          val nextSeats = applyHoldBlock(seats, start, entry.partySize, hid)
          val ensOk = holdBlock_ensures(seats, start, entry.partySize, hid, nextSeats)
          val h = {
            id: hid,
            user: entry.user,
            partySize: entry.partySize,
            start: start,
            expiresAt: now + HOLD_TTL,
            confirmedAt: -1,
            status: Active,
          }
          val nextWl = removeAt(waitlist, idx)
          all {
            seats' = nextSeats,
            holds' = holds.put(hid, h),
            waitlist' = nextWl,
            nextHoldId' = hid + 1,
            now' = now,
            promoting' = pickNextWaitlisted(nextSeats, nextWl) >= 0,
            contractsSatisfied' = contractsSatisfied and reqOk and ensOk,
          },
        }
      } else all {
        seats' = seats,
        holds' = holds,
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = false,
        contractsSatisfied' = contractsSatisfied,
      },
    }
  }

  action confirmHold(hid: int): bool = all {
    not(promoting),
    hid.in(holds.keys()),
    val h = holds.get(hid)
    if (h.status == Active and now < h.expiresAt) {
      val nextSeats = applyConfirmSeats(seats, hid)
      val ensOk = confirmSeats_ensures(seats, hid, nextSeats)
      all {
        seats' = nextSeats,
        holds' = holds.set(hid, { ...h, status: ConfirmedHold, confirmedAt: now }),
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = false,
        contractsSatisfied' = contractsSatisfied and ensOk,
      }
    } else if (h.status == Active and now >= h.expiresAt) {
      val freed = applyReleaseSeats(seats, hid)
      val ensOk = releaseSeats_ensures(seats, hid, freed)
      all {
        seats' = freed,
        holds' = holds.set(hid, { ...h, status: Expired }),
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = pickNextWaitlisted(freed, waitlist) >= 0,
        contractsSatisfied' = contractsSatisfied and ensOk,
      }
    } else all {
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      promoting' = false,
      contractsSatisfied' = contractsSatisfied,
    },
  }

  action cancelHold(hid: int): bool = all {
    not(promoting),
    hid.in(holds.keys()),
    val h = holds.get(hid)
    all {
      h.status == Active or h.status == ConfirmedHold,
      val freed = applyReleaseSeats(seats, hid)
      val ensOk = releaseSeats_ensures(seats, hid, freed)
      all {
        seats' = freed,
        holds' = holds.set(hid, { ...h, status: Cancelled }),
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        promoting' = pickNextWaitlisted(freed, waitlist) >= 0,
        contractsSatisfied' = contractsSatisfied and ensOk,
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
    contractsSatisfied' = contractsSatisfied,
  }

  action sweepExpired: bool = {
    val expiredIds = holds.keys().filter(hid => {
      val h = holds.get(hid)
      h.status == Active and now >= h.expiresAt
    })
    val swept = expiredIds.fold({ seats: seats, holds: holds, ok: true }, (acc, hid) => {
      val h = acc.holds.get(hid)
      val freed = applyReleaseSeats(acc.seats, hid)
      {
        seats: freed,
        holds: acc.holds.set(hid, { ...h, status: Expired }),
        ok: acc.ok and releaseSeats_ensures(acc.seats, hid, freed),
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
      promoting' = pickNextWaitlisted(swept.seats, waitlist) >= 0,
      contractsSatisfied' = contractsSatisfied and swept.ok,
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
      contractsSatisfied' = contractsSatisfied,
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

  // ── Safety Invariants (using generated LemmaScript contracts!) ──

  // 1. Every LemmaScript precondition (requires) & postcondition (ensures) held
  val LemmaScriptContractsInv =
    contractsSatisfied and seatConservation_ensures(seats, true)

  // 2. Exact seat ownership (no double-booking, no leaked seats)
  val SeatOwnershipInv =
    seats.indices().forall(i =>
      if (Seat_is_free(seats[i])) true
      else if (Seat_is_held(seats[i])) {
        val hid = Seat_holdId(seats[i])
        hid.in(holds.keys()) and {
          val h = holds.get(hid)
          h.status == Active and h.start <= i and i < h.start + h.partySize
        }
      } else {
        val hid = Seat_holdId(seats[i])
        hid.in(holds.keys()) and {
          val h = holds.get(hid)
          h.status == ConfirmedHold and h.start <= i and i < h.start + h.partySize
        }
      }
    ) and
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      h.start >= 0 and h.partySize > 0 and h.start + h.partySize <= NUM_SEATS and
      match h.status {
        | Active =>
            seats.indices().forall(i =>
              (h.start <= i and i < h.start + h.partySize) implies (seats[i] == Held({ holdId: hid }))
            )
        | ConfirmedHold =>
            seats.indices().forall(i =>
              (h.start <= i and i < h.start + h.partySize) implies (seats[i] == Confirmed({ holdId: hid }))
            )
        | Expired =>
            seats.indices().forall(i => not(seatBelongsTo(seats[i], hid)))
        | Cancelled =>
            seats.indices().forall(i => not(seatBelongsTo(seats[i], hid)))
      }
    })

  // 3. No expired hold ever confirmed
  val ConfirmedBeforeExpiryInv =
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      (h.status == ConfirmedHold) implies (h.confirmedAt >= 0 and h.confirmedAt < h.expiresAt)
    })

  // 4. Waitlist contains each user at most once
  val WaitlistUniqueInv =
    waitlist.indices().forall(i =>
      waitlist.indices().forall(j => i == j or waitlist[i].user != waitlist[j].user)
    )

  // 5. No wasted capacity: whenever no un-swept expired holds exist and
  //    promotion has settled, NO waitlisted party fits in ANY free block!
  //    (Uses ground-truth `isFreeBlock` directly so weakening `findContiguous`'s
  //     completeness contract in `src/allocator.ts` IMMEDIATELY trips this!)
  val noUnsweptExpired =
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      not(h.status == Active and now >= h.expiresAt)
    })

  val NoWastedCapacityInv =
    promoting or not(noUnsweptExpired) or
    waitlist.indices().forall(j =>
      seats.indices().forall(s => not(isFreeBlock(seats, s, waitlist[j].partySize)))
    )

  val SafetyInv =
    LemmaScriptContractsInv and
    SeatOwnershipInv and
    ConfirmedBeforeExpiryInv and
    WaitlistUniqueInv and
    NoWastedCapacityInv

  // Witness: full house & waitlist activity reached using generated contracts
  val fullHouseWitness = countConfirmed(seats) == NUM_SEATS
}
