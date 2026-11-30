// Quintet — Protocol Blueprint (Quint)
//
// Phase 1 of the Quint + LemmaScript methodology:
//   Design and verify the multi-actor, time-dependent reservation protocol
//   BEFORE writing the TypeScript runtime shell.
//
// Domain split:
//   - Quint (this file) models a 5-seat ("quintet") chamber row with multiple
//     contending shoppers, timed checkout holds, clock ticks, checkout-vs-expiry
//     races, idempotent confirmation retries, cancellations, and cascading FIFO
//     waitlist promotion.
//   - LemmaScript (src/allocator.ts) proves the unbounded spatial/combinatorial
//     kernel for ALL venue sizes N, party sizes k, and waitlist lengths M:
//     findContiguous (sound + complete + leftmost), holdBlock / confirmHold /
//     releaseHold (frame + exact seat conservation), and pickNextWaitlisted
//     (FIFO no-skipping fairness + completeness).
//   - quint-connect (test/mbt.mjs) replays `--mbt` ITF traces from this spec
//     directly against the real TypeScript BoxOffice + verified allocator.
module quintet {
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
    confirmedAt: int, // -1 until confirmed
    status: HoldStatus,
  }

  type WaitEntry = {
    user: str,
    partySize: int,
  }

  // ── Mirror of the unbounded kernel proved in src/allocator.ts ──

  pure def isFreeBlock(seats: List[Seat], start: int, k: int): bool =
    start >= 0 and
    start + k <= seats.length() and
    0.to(k - 1).forall(offset => seats[start + offset] == Free)

  // Leftmost contiguous run of k Free seats, or -1 if none exists.
  pure def findContiguous(seats: List[Seat], k: int): int =
    if (k <= 0 or k > seats.length()) -1
    else range(0, seats.length() - k + 1).foldl(-1, (acc, i) =>
      if (acc != -1) acc
      else if (isFreeBlock(seats, i, k)) i
      else -1
    )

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

  // FIFO-earliest waitlisted entry whose partySize fits in seats, or -1.
  pure def pickNextWaitlisted(seats: List[Seat], wl: List[WaitEntry]): int =
    range(0, wl.length()).foldl(-1, (acc, i) =>
      if (acc != -1) acc
      else if (findContiguous(seats, wl[i].partySize) >= 0) i
      else -1
    )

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

  // Cascading FIFO waitlist promotion: repeatedly promote the earliest eligible
  // waitlisted party until no one left in the queue fits.
  // Bounded by NUM_SEATS iterations (each promotion consumes >= 1 seat).
  pure def promoteWaitlist(
    initSeats: List[Seat],
    initHolds: int -> Hold,
    initWl: List[WaitEntry],
    initNextId: int,
    t: int
  ): { seats: List[Seat], holds: int -> Hold, waitlist: List[WaitEntry], nextHoldId: int, promoted: int } = {
    range(0, NUM_SEATS).foldl(
      { seats: initSeats, holds: initHolds, waitlist: initWl, nextHoldId: initNextId, promoted: 0 },
      (acc, _iter) => {
        val idx = pickNextWaitlisted(acc.seats, acc.waitlist)
        if (idx == -1) acc
        else {
          val entry = acc.waitlist[idx]
          val start = findContiguous(acc.seats, entry.partySize)
          val hid = acc.nextHoldId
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
            seats: holdBlock(acc.seats, start, entry.partySize, hid),
            holds: acc.holds.put(hid, newHold),
            waitlist: removeAt(acc.waitlist, idx),
            nextHoldId: hid + 1,
            promoted: acc.promoted + 1,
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
  // Ghost telemetry for non-vacuity witnesses
  var maxCascadedPromotions: int
  var expiredConfirmRaces: int
  var idempotentRetries: int

  action init = all {
    now' = 0,
    seats' = [Free, Free, Free, Free, Free],
    holds' = Map(),
    waitlist' = [],
    nextHoldId' = 1,
    maxCascadedPromotions' = 0,
    expiredConfirmRaces' = 0,
    idempotentRetries' = 0,
  }

  // Shopper requests `k` contiguous seats.
  // If available, receives an Active hold; otherwise joins the FIFO waitlist.
  action requestHold(u: str, k: int): bool = {
    val start = findContiguous(seats, k)
    if (start >= 0) {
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
        not(userInWaitlist(waitlist, u)),
        seats' = holdBlock(seats, start, k, hid),
        holds' = holds.put(hid, h),
        waitlist' = waitlist,
        nextHoldId' = hid + 1,
        now' = now,
        maxCascadedPromotions' = maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces,
        idempotentRetries' = idempotentRetries,
      }
    } else all {
      not(userInWaitlist(waitlist, u)),
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist.append({ user: u, partySize: k }),
      nextHoldId' = nextHoldId,
      now' = now,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    }
  }

  // Shopper completes checkout for `hid` (also models duplicate network retries
  // and checkout racing against hold expiration before sweepExpired runs!).
  action confirmHold(hid: int): bool = all {
    hid.in(holds.keys()),
    val h = holds.get(hid)
    if (h.status == Active and now < h.expiresAt) all {
      // Normal confirmation before deadline
      seats' = confirmSeats(seats, hid),
      holds' = holds.set(hid, { ...h, status: ConfirmedHold, confirmedAt: now }),
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    } else if (h.status == Active and now >= h.expiresAt) {
      // Checkout lost the race to hold expiry: reject, release seats, promote waitlist!
      val freed = releaseSeats(seats, hid)
      val holdsExp = holds.set(hid, { ...h, status: Expired })
      val res = promoteWaitlist(freed, holdsExp, waitlist, nextHoldId, now)
      all {
        seats' = res.seats,
        holds' = res.holds,
        waitlist' = res.waitlist,
        nextHoldId' = res.nextHoldId,
        now' = now,
        maxCascadedPromotions' = if (res.promoted > maxCascadedPromotions) res.promoted else maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces + 1,
        idempotentRetries' = idempotentRetries,
      }
    } else if (h.status == ConfirmedHold) all {
      // Idempotent retry on an already-confirmed booking: clean no-op success
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries + 1,
    } else all {
      // Confirm on an already Expired or Cancelled hold: cleanly rejected (no-op)
      seats' = seats,
      holds' = holds,
      waitlist' = waitlist,
      nextHoldId' = nextHoldId,
      now' = now,
      maxCascadedPromotions' = maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    },
  }

  // Shopper releases an Active hold or cancels a Confirmed booking ->
  // immediately frees seats and cascades FIFO waitlist promotions.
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
        maxCascadedPromotions' = if (res.promoted > maxCascadedPromotions) res.promoted else maxCascadedPromotions,
        expiredConfirmRaces' = expiredConfirmRaces,
        idempotentRetries' = idempotentRetries,
      },
    },
  }

  // Wall clock advances by 1 tick (does NOT auto-sweep; models real latency
  // between deadline passing and the background sweeper running).
  action tick: bool = all {
    now' = now + 1,
    seats' = seats,
    holds' = holds,
    waitlist' = waitlist,
    nextHoldId' = nextHoldId,
    maxCascadedPromotions' = maxCascadedPromotions,
    expiredConfirmRaces' = expiredConfirmRaces,
    idempotentRetries' = idempotentRetries,
  }

  // Background sweeper expires all Active holds with now >= expiresAt
  // and cascades FIFO waitlist promotions.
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
    val res = promoteWaitlist(swept.seats, swept.holds, waitlist, nextHoldId, now)
    all {
      expiredIds.size() > 0,
      seats' = res.seats,
      holds' = res.holds,
      waitlist' = res.waitlist,
      nextHoldId' = res.nextHoldId,
      now' = now,
      maxCascadedPromotions' = if (res.promoted > maxCascadedPromotions) res.promoted else maxCascadedPromotions,
      expiredConfirmRaces' = expiredConfirmRaces,
      idempotentRetries' = idempotentRetries,
    }
  }

  // Waitlisted shopper leaves the queue.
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

  // 1. Exact seat conservation at every state
  val SeatConservationInv =
    seats.length() == NUM_SEATS and
    countFree(seats) + countHeld(seats) + countConfirmed(seats) == NUM_SEATS

  // 2. Exact bidirectional ownership (no double-booking, no ghost/leaked seats!)
  val SeatOwnershipInv =
    // Forward: every non-Free seat points to a valid hold covering that exact index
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
    // Backward: every hold's status matches the exact seats it owns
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

  // 3. No expired hold ever confirmed!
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

  // 5. No wasted capacity: whenever no un-swept expired holds exist,
  //    no waitlisted party can currently fit in seats!
  val noUnsweptExpired =
    holds.keys().forall(hid => {
      val h = holds.get(hid)
      not(h.status == Active and now >= h.expiresAt)
    })

  val NoWastedCapacityInv =
    not(noUnsweptExpired) or (pickNextWaitlisted(seats, waitlist) == -1)

  val SafetyInv =
    SeatConservationInv and
    SeatOwnershipInv and
    ConfirmedBeforeExpiryInv and
    WaitlistUniqueInv and
    NoWastedCapacityInv

  // ── Non-vacuity Witnesses ───────────────────────────────────
  val fullHouseWitness = countConfirmed(seats) == NUM_SEATS
  val cascadedPromotionWitness = maxCascadedPromotions >= 2
  val expiredConfirmRaceWitness = expiredConfirmRaces >= 1 and idempotentRetries >= 1

  // ── Executable Protocol Scenarios (quint test) ──────────────

  // Scenario 1: Checkout loses race to expiry -> seats freed & waitlisted user promoted!
  run checkoutVsExpiryPromotesWaitlistTest = {
    init
      .then(requestHold("alice", 3)) // hid 1: seats [0,1,2], expiresAt=2
      .then(requestHold("bob", 2))   // hid 2: seats [3,4], expiresAt=2
      .then(requestHold("carol", 3)) // full -> carol joins waitlist
      .then(confirmHold(2))          // bob confirms [3,4] at now=0
      .then(tick)                    // now=1
      .then(tick)                    // now=2: alice's hold is now expired, sweeper hasn't run!
      .then(confirmHold(1))          // alice tries to confirm late -> REJECTED, seats freed, carol promoted to hid 3!
      .expect(SafetyInv)
      .expect(holds.get(1).status == Expired)
      .expect(holds.get(3).user == "carol" and holds.get(3).status == Active)
      .expect(waitlist.length() == 0)
  }

  // Scenario 2: Cancelling a 3-seat confirmed booking cascades into TWO waitlist promotions!
  run cascadingWaitlistPromotionTest = {
    init
      .then(requestHold("alice", 3)) // hid 1: [0,1,2]
      .then(confirmHold(1))
      .then(requestHold("bob", 2))   // hid 2: [3,4]
      .then(confirmHold(2))
      // Row is full (5/5 confirmed). Carol wants 2, alice wants 1 (different users -> use bob/carol)
      .then(requestHold("carol", 2)) // waitlisted (needs 2)
      .then(requestHold("alice", 1)) // waitlisted (needs 1)
      .then(cancelHold(1))           // frees [0,1,2] -> promotes carol [0,1] AND alice [2]!
      .expect(SafetyInv)
      .expect(maxCascadedPromotions == 2)
      .expect(waitlist.length() == 0)
      .expect(countFree(seats) == 0)
  }

  // Scenario 3: Idempotent confirm retry after confirmation succeeds without double-booking
  run idempotentConfirmRetryTest = {
    init
      .then(requestHold("alice", 2)) // hid 1: [0,1]
      .then(confirmHold(1))          // confirms [0,1]
      .then(confirmHold(1))          // duplicate retry -> clean no-op
      .then(tick)
      .then(tick)
      .then(confirmHold(1))          // late duplicate retry after original expiresAt -> STILL Confirmed!
      .expect(SafetyInv)
      .expect(holds.get(1).status == ConfirmedHold)
      .expect(idempotentRetries == 2)
      .expect(countConfirmed(seats) == 2)
  }
}
