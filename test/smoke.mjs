// Runtime smoke tests exercising BOTH small (5-seat) and large (50-seat)
// venues — demonstrating unbounded scaling beyond Quint's 5-seat model.
import { registerHooks } from "node:module"
import { existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { dirname, resolve } from "node:path"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs") &&
      !specifier.endsWith(".js") &&
      context.parentURL
    ) {
      const base = dirname(fileURLToPath(context.parentURL))
      const candidate = resolve(base, `${specifier}.ts`)
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context)
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  makeFreeSeats,
  findContiguous,
  hasHoldId,
  holdBlock,
  confirmSeats,
  expireHold,
  releaseSeats,
  countFree,
  countHeld,
  countConfirmed,
  countHeldBy,
  countOwnedBy,
  pickNextWaitlisted,
} = await import("../src/allocator.ts")
const { BoxOffice } = await import("../src/boxOffice.ts")

const eq = (a, b, msg) => {
  const ok = JSON.stringify(a) === JSON.stringify(b)
  console.log(ok ? "ok  " : "FAIL", msg, ok ? "" : `=> got ${JSON.stringify(a)} want ${JSON.stringify(b)}`)
  if (!ok) process.exitCode = 1
}

// 1. Checkout-vs-expiry race + automatic waitlist promotion
const bo = new BoxOffice(5, 2)
const h1 = bo.requestHold("alice", 3)
eq(h1.kind, "held", "alice holds 3 seats [0,1,2]")
const h2 = bo.requestHold("bob", 2)
eq(h2.kind, "held", "bob holds 2 seats [3,4]")
const w1 = bo.requestHold("carol", 3)
eq(w1.kind, "waitlisted", "carol waitlisted when full")

eq(bo.confirmHold(h2.hold.id).kind, "confirmed", "bob confirms before deadline")
eq(bo.confirmHold(h2.hold.id).kind, "alreadyConfirmed", "bob retry confirm is idempotent")

bo.tick()
bo.tick() // now == 2 == alice.expiresAt
const late = bo.confirmHold(h1.hold.id)
eq(late.kind, "expiredOnConfirm", "alice late confirm loses race to expiry")
eq(late.promoted.length, 1, "carol automatically promoted on alice expiry")
eq(late.promoted[0].user, "carol", "promoted user is carol")

// 2. Large-venue test (50 seats — far beyond Quint's 5-seat model, still proved by LemmaScript!)
const hall = new BoxOffice(50, 5)
const blocks = []
for (let i = 0; i < 10; i++) {
  const r = hall.requestHold(`guest-${i}`, 5)
  blocks.push(r.hold.id)
  hall.confirmHold(r.hold.id)
}
eq(hall.getSnapshot().confirmedCount, 50, "50-seat hall full")
hall.requestHold("party-6", 6) // doesn't fit in 5
hall.requestHold("party-3", 3) // fits in 5
hall.requestHold("party-2", 2) // fits in remaining 2!
const can = hall.cancelHold(blocks[4]) // frees seats [20..24]
eq(can.promoted.map((h) => h.user), ["party-3", "party-2"], "cascading FIFO promotion on 50-seat hall skips ineligible party-6, promotes party-3 and party-2")
eq(findContiguous(hall.getSnapshot().seats, 1), -1, "no free seat left")
eq(pickNextWaitlisted(hall.getSnapshot().seats, hall.getSnapshot().waitlist), -1, "no waitlisted party fits")

// 3. Regression: expireHold frees only held seats and never cancels confirmed bookings
{
  let seats = makeFreeSeats(5)
  seats = holdBlock(seats, 0, 3, 1)
  const confirmed1 = confirmSeats(seats, 1)
  const mixed = holdBlock(confirmed1, 3, 2, 2)

  // Stale expiry targeting confirmed booking #1 is a complete no-op
  const afterStaleExpire = expireHold(mixed, 1)
  eq(afterStaleExpire, mixed, "expireHold never cancels confirmed booking #1")
  eq(countConfirmed(afterStaleExpire), 3, "confirmed count unchanged after stale expireHold")
  eq(countHeld(afterStaleExpire), 2, "other held booking untouched after stale expireHold")

  // Stale expiry immediately after confirmSeats is a no-op
  eq(expireHold(confirmSeats(seats, 1), 1), confirmed1, "expireHold(confirmSeats(s, id), id) == confirmSeats(s, id)")

  // Expiring active hold #2 frees only #2 while keeping confirmed #1 intact
  const afterExpire2 = expireHold(mixed, 2)
  eq(countFree(afterExpire2), 2, "expireHold frees held seats of hold #2")
  eq(countHeld(afterExpire2), 0, "no held seats remain after expiring hold #2")
  eq(countConfirmed(afterExpire2), 3, "confirmed booking #1 remains intact when hold #2 expires")
  eq(countHeldBy(afterExpire2, 2), 0, "zero leaked held seats for expired hold #2")

  // Explicit cancellation via releaseSeats still frees confirmed booking #1
  const afterCancel1 = releaseSeats(afterExpire2, 1)
  eq(countFree(afterCancel1), 5, "releaseSeats frees confirmed booking on explicit cancel")
  eq(countConfirmed(afterCancel1), 0, "confirmed count drops to 0 after explicit releaseSeats")

  // BoxOffice expiry sweep & late confirm never affect already-confirmed bookings
  const raceBo = new BoxOffice(5, 2)
  const r1 = raceBo.requestHold("alice", 3)
  const r2 = raceBo.requestHold("bob", 2)
  eq(raceBo.confirmHold(r1.hold.id).kind, "confirmed", "alice confirms hold #1")
  raceBo.tick()
  raceBo.tick()
  const swept = raceBo.sweepExpired()
  eq(swept.expiredIds, [r2.hold.id], "sweepExpired expires only unconfirmed hold #2")
  eq(raceBo.getSnapshot().confirmedCount, 3, "alice's confirmed seats preserved across sweepExpired")
  eq(raceBo.getSnapshot().freeCount, 2, "bob's expired seats freed across sweepExpired")
}

// 4. Regression: hasHoldId tracks active (held/confirmed) holdIds for unique-holdId enforcement
{
  const empty = makeFreeSeats(5)
  eq(hasHoldId(empty, 1), false, "hasHoldId is false on fresh venue")

  const held1 = holdBlock(empty, 0, 2, 1)
  eq(hasHoldId(held1, 1), true, "hasHoldId is true while hold #1 is active")
  eq(hasHoldId(held1, 2), false, "hasHoldId is false for unused hold #2")
  eq(countHeldBy(held1, 1), 2, "holdBlock gives unique holdId exact held count k")
  eq(countOwnedBy(held1, 1), 2, "holdBlock gives unique holdId exact owned count k")

  const confirmed1 = confirmSeats(held1, 1)
  eq(hasHoldId(confirmed1, 1), true, "hasHoldId stays true when hold #1 is confirmed")
  eq(hasHoldId(expireHold(confirmed1, 1), 1), true, "hasHoldId stays true after expireHold on confirmed booking")

  const freedHeld = expireHold(held1, 1)
  eq(hasHoldId(freedHeld, 1), false, "hasHoldId becomes false after expiring active hold #1")

  const freedConfirmed = releaseSeats(confirmed1, 1)
  eq(hasHoldId(freedConfirmed, 1), false, "hasHoldId becomes false after releasing confirmed booking #1")
}

console.log("done")
