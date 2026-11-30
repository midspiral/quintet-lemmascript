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

const { findContiguous, pickNextWaitlisted } = await import("../src/allocator.ts")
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

console.log("done")
