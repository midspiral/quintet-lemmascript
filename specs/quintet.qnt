// Quintet — Unified Protocol Specification (Quint + Auto-Generated LemmaScript Contracts)
//
// `src/allocator.contracts.qnt` is auto-generated from `src/allocator.ts` via
// `lsc check --backend=quint src/allocator.ts` (LemmaScript-quint).
//
// Zero duplicated allocator types, counters, search loops, or list transforms:
//   - Types (`Seat`, `WaitEntry`), counters (`countFree`/`countHeld`/`countConfirmed`),
//     predicates (`isFreeBlock`), list transforms (`makeFreeSeats`, `holdBlock`,
//     `confirmSeats`, `releaseSeats`), and contract oracles (`findContiguous_valid`,
//     `pickNextWaitlisted_valid`, `holdBlock_requires`, `*_ensures`) all come
//     directly from `allocator_contracts`.
//
// Because `findContiguous_valid` executes `findContiguous_ensures` directly:
//   - With `leftmost` in `src/allocator.ts`, it is deterministic (size 1) and
//     feeds strict-equality `quint-connect` MBT (`test/mbt.mjs`).
//   - Without `leftmost`, it automatically becomes nondeterministic over all
//     valid free blocks.
//   - Without `completeness`, `quint run` immediately catches `NoWastedCapacityInv`
//     (proving the LemmaScript contract is too weak for the protocol!).
module quintet {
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

  // ── Tiny protocol-only helpers (not in allocator.ts) ────────

  pure def removeAt(wl: List[WaitEntry], idx: int): List[WaitEntry] =
    range(0, wl.length()).foldl([], (acc, i) =>
      if (i == idx) acc else acc.append(wl[i])
    )

  pure def seatBelongsTo(s: Seat, holdId: int): bool =
    (Seat_is_held(s) or Seat_is_confirmed(s)) and Seat_holdId(s) == holdId

  pure def userInWaitlist(wl: List[WaitEntry], u: str): bool =
    wl.indices().exists(i => wl[i].user == u)

  // Cascading FIFO waitlist promotion using generated `pickNextWaitlisted`,
  // `findContiguous`, `holdBlock`, and checking `holdBlock_requires`/`_ensures`.
  pure def promoteWaitlist(
    initSeats: List[Seat],
    initHolds: int -> Hold,
    initWl: List[WaitEntry],
    initNextId: int,
    t: int
  ): { seats: List[Seat], holds: int -> Hold, waitlist: List[WaitEntry], nextHoldId: int, promoted: int, ok: bool } = {
    range(0, NUM_SEATS).foldl(
      { seats: initSeats, holds: initHolds, waitlist: initWl, nextHoldId: initNextId, promoted: 0, ok: true },
      (acc, _iter) => {
        val idx = pickNextWaitlisted(acc.seats, acc.waitlist)
        if (idx == -1) acc
        else {
          val entry = acc.waitlist[idx]
          val start = findContiguous(acc.seats, entry.partySize)
          val hid = acc.nextHoldId
          val reqOk = holdBlock_requires(acc.seats, start, entry.partySize, hid)
          val nextSeats = holdBlock(acc.seats, start, entry.partySize, hid)
          val ensOk = holdBlock_ensures(acc.seats, start, entry.partySize, hid, nextSeats)
          val newHold = {
            id: hid,
            user: entry.user,
            partySize: entry.partySize,
            start: start,
            expiresAt: t + HOLD_TTL,
            confirmedAt: -1,
            status: Active,
          }
          {
            seats: nextSeats,
            holds: acc.holds.put(hid, newHold),
            waitlist: removeAt(acc.waitlist, idx),
            nextHoldId: hid + 1,
            promoted: acc.promoted + 1,
            ok: acc.ok and reqOk and ensOk,
          }
        }
      }
    )
  }

  // ── Protocol state ──────────────────────────────────────────

  var now: int
  var seats: List[Seat]
  var holds: int -> Hold
  var waitlist: List[WaitEntry]
  var nextHoldId: int
  var contractsOk: bool
  // Ghost telemetry for non-vacuity witnesses
  var maxCascadedPromotions: int
  var expiredConfirmRaces: int
  var idempotentRetries: int

  action init = {
    val s0 = makeFreeSeats(NUM_SEATS)
    all {
      now' = 0,
      seats' = s0,
      holds' = Map(),
      waitlist' = [],
      nextHoldId' = 1,
      contractsOk' = makeFreeSeats_requires(NUM_SEATS) and makeFreeSeats_ensures(NUM_SEATS, s0),
      maxCascadedPromotions' = 0,
      expiredConfirmRaces' = 0,
      idempotentRetries' = 0,
    }
  }

  // Shopper requests k contiguous seats via the generated contract oracle `findContiguous_valid`.
  action requestHold(u: str, k: int): bool = {
    val valid = findContiguous_valid(seats, k)
    all {
      not(userInWaitlist(waitlist, u)),
      valid.size() > 0,
      nondet start = valid.oneOf()
      if (start >= 0) {
        val hid = nextHoldId
        val reqOk = holdBlock_requires(seats, start, k, hid)
        val nextSeats = holdBlock(seats, start, k, hid)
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
          contractsOk' = contractsOk and reqOk and ensOk,
          maxCascadedPromotions' = maxCascadedPromotions,
          expiredConfirmRaces' = expiredConfirmRaces,
          idempotentRetries' = idempotentRetries,
        }
      } else all {
        seats' = seats,
        holds' = holds,
        waitlist' = waitlist.append({ user: u, partySize: k }),
        nextHoldId' = nextHoldId,
        now' = now,
        contractsOk' = contractsOk,
        maxCascadedPromotions' = maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces,
        idempotentRetries' = idempotentRetries,
      },
    }
  }

  action confirmHold(hid: int): bool = all {
    hid.in(holds.keys()),
    val h = holds.get(hid)
    if (h.status == Active and now < h.expiresAt) {
      val nextSeats = confirmSeats(seats, hid)
      all {
        seats' = nextSeats,
        holds' = holds.set(hid, { ...h, status: ConfirmedHold, confirmedAt: now }),
        waitlist' = waitlist,
        nextHoldId' = nextHoldId,
        now' = now,
        contractsOk' = contractsOk and confirmSeats_ensures(seats, hid, nextSeats),
        maxCascadedPromotions' = maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces,
        idempotentRetries' = idempotentRetries,
      }
    } else if (h.status == Active and now >= h.expiresAt) {
      val freed = releaseSeats(seats, hid)
      val holdsExp = holds.set(hid, { ...h, status: Expired })
      val res = promoteWaitlist(freed, holdsExp, waitlist, nextHoldId, now)
      all {
        seats' = res.seats,
        holds' = res.holds,
        waitlist' = res.waitlist,
        nextHoldId' = res.nextHoldId,
        now' = now,
        contractsOk' = contractsOk and releaseSeats_ensures(seats, hid, freed) and res.ok,
        maxCascadedPromotions' = if (res.promoted > maxCascadedPromotions) res.promoted else maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces + 1,
        idempotentRetries' = idempotentRetries,
      }
    } else if (h.status == ConfirmedHold) all {
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      contractsOk' = contractsOk,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries + 1,
    } else all {
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      contractsOk' = contractsOk,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    },
  }

  action cancelHold(hid: int): bool = all {
    hid.in(holds.keys()),
    val h = holds.get(hid)
    all {
      h.status == Active or h.status == ConfirmedHold,
      val freed = releaseSeats(seats, hid)
      val holdsCan = holds.set(hid, { ...h, status: Cancelled })
      val res = promoteWaitlist(freed, holdsCan, waitlist, nextHoldId, now)
      all {
        seats' = res.seats,
        holds' = res.holds,
        waitlist' = res.waitlist,
        nextHoldId' = res.nextHoldId,
        now' = now,
        contractsOk' = contractsOk and releaseSeats_ensures(seats, hid, freed) and res.ok,
        maxCascadedPromotions' = if (res.promoted > maxCascadedPromotions) res.promoted else maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces,
        idempotentRetries' = idempotentRetries,
      },
    },
  }

  action tick: bool = all {
    now' = now + 1,
    seats' = seats,
    holds' = holds,
    waitlist' = waitlist,
    nextHoldId' = nextHoldId,
    contractsOk' = contractsOk,
    maxCascadedPromotions' = maxCascadedPromotions,
    expiredConfirmRaces' = expiredConfirmRaces,
    idempotentRetries' = idempotentRetries,
  }

  action sweepExpired: bool = {
    val expiredIds = holds.keys().filter(hid => {
      val h = holds.get(hid)
      h.status == Active and now >= h.expiresAt
    })
    val swept = expiredIds.fold({ seats: seats, holds: holds, ok: true }, (acc, hid) => {
      val h = acc.holds.get(hid)
      val freed = releaseSeats(acc.seats, hid)
      {
        seats: freed,
        holds: acc.holds.set(hid, { ...h, status: Expired }),
        ok: acc.ok and releaseSeats_ensures(acc.seats, hid, freed),
      }
    })
    val res = promoteWaitlist(swept.seats, swept.holds, waitlist, nextHoldId, now)
    all {
      expiredIds.size() > 0,
      seats' = res.seats,
      holds' = res.holds,
      waitlist' = res.waitlist,
      nextHoldId' = res.nextHoldId,
      now' = now,
      contractsOk' = contractsOk and swept.ok and res.ok,
      maxCascadedPromotions' = if (res.promoted > maxCascadedPromotions) res.promoted else maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    }
  }

  action leaveWaitlist(u: str): bool = {
    val idx = waitlist.indices().fold(-1, (acc, i) =>
      if (acc == -1 and waitlist[i].user == u) i else acc
    )
    all {
      idx != -1,
      waitlist' = removeAt(waitlist, idx),
      seats' = seats,
      holds' = holds,
      nextHoldId' = nextHoldId,
      now' = now,
      contractsOk' = contractsOk,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    }
  }

  action step = any {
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

  // ── Safety Invariants ───────────────────────────────────────

  // 1. Every LemmaScript requires/ensures contract + seat conservation held
  val LemmaScriptContractsInv =
    contractsOk and seats.length() == NUM_SEATS and seatConservation_ensures(seats, true)

  // 2. Exact bidirectional seat ownership (no double-booking, no leaked seats)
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

  // 5. No wasted capacity (uses ground-truth `isFreeBlock` so weakening
  //    `findContiguous`'s completeness contract in `src/allocator.ts` trips this!)
  val noUnsweptExpired =
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      not(h.status == Active and now >= h.expiresAt)
    })

  val NoWastedCapacityInv =
    not(noUnsweptExpired) or
    waitlist.indices().forall(j =>
      seats.indices().forall(s => not(isFreeBlock(seats, s, waitlist[j].partySize)))
    )

  val SafetyInv =
    LemmaScriptContractsInv and
    SeatOwnershipInv and
    ConfirmedBeforeExpiryInv and
    WaitlistUniqueInv and
    NoWastedCapacityInv

  // ── Non-vacuity Witnesses ───────────────────────────────────
  val fullHouseWitness = countConfirmed(seats) == NUM_SEATS
  val cascadedPromotionWitness = maxCascadedPromotions >= 2
  val expiredConfirmRaceWitness = expiredConfirmRaces >= 1 and idempotentRetries >= 1

  // ── Executable Protocol Scenarios (quint test) ──────────────

  run checkoutVsExpiryPromotesWaitlistTest = {
    init
      .then(requestHold("alice", 3))
      .then(requestHold("bob", 2))
      .then(requestHold("carol", 3))
      .then(confirmHold(2))
      .then(tick)
      .then(tick)
      .then(confirmHold(1))
      .expect(SafetyInv)
      .expect(holds.get(1).status == Expired)
      .expect(holds.get(3).user == "carol" and holds.get(3).status == Active)
      .expect(waitlist.length() == 0)
  }

  run cascadingWaitlistPromotionTest = {
    init
      .then(requestHold("alice", 3))
      .then(confirmHold(1))
      .then(requestHold("bob", 2))
      .then(confirmHold(2))
      .then(requestHold("carol", 2))
      .then(requestHold("alice", 1))
      .then(cancelHold(1))
      .expect(SafetyInv)
      .expect(maxCascadedPromotions == 2)
      .expect(waitlist.length() == 0)
      .expect(countFree(seats) == 0)
  }

  run idempotentConfirmRetryTest = {
    init
      .then(requestHold("alice", 2))
      .then(confirmHold(1))
      .then(confirmHold(1))
      .then(tick)
      .then(tick)
      .then(confirmHold(1))
      .expect(SafetyInv)
      .expect(holds.get(1).status == ConfirmedHold)
      .expect(idempotentRetries == 2)
      .expect(countConfirmed(seats) == 2)
  }
}
