// Model-Based Testing (quint-connect) bridge for Quintet.
//
// Replays Quint `--mbt` ITF traces from specs/quintet.qnt step-by-step against
// the REAL TypeScript BoxOffice (src/boxOffice.ts) backed by the
// LemmaScript-verified unbounded allocator (src/allocator.ts).

import { registerHooks } from "node:module"
import { existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { dirname, resolve } from "node:path"
import { runQuintMBT } from "./quint-connect.mjs"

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

const { BoxOffice } = await import("../src/boxOffice.ts")
const { seatConservation } = await import("../src/allocator.ts")

const STATUS_FROM_QUINT = {
  Active: "active",
  ConfirmedHold: "confirmed",
  Expired: "expired",
  Cancelled: "cancelled",
}

function normSpecSeat(s) {
  if (s.tag === "Free") return { tag: "free" }
  if (s.tag === "Held") return { tag: "held", holdId: s.value.holdId }
  if (s.tag === "Confirmed") return { tag: "confirmed", holdId: s.value.holdId }
  throw new Error(`Unknown Quint seat: ${JSON.stringify(s)}`)
}

function sortKeys(obj) {
  const out = {}
  for (const k of Object.keys(obj).sort((a, b) => Number(a) - Number(b))) {
    out[k] = obj[k]
  }
  return out
}

function getVar(s, name) {
  return s[name] ?? s[`quintet::quintet_protocol::${name}`]
}

function extractSpecState(s) {
  const holds = {}
  for (const [k, h] of Object.entries(getVar(s, "holds"))) {
    holds[k] = {
      id: h.id,
      user: h.user,
      partySize: h.partySize,
      start: h.start,
      expiresAt: h.expiresAt,
      confirmedAt: h.confirmedAt,
      status: STATUS_FROM_QUINT[h.status.tag],
    }
  }
  return {
    now: getVar(s, "now"),
    nextHoldId: getVar(s, "nextHoldId"),
    seats: getVar(s, "seats").map(normSpecSeat),
    holds: sortKeys(holds),
    waitlist: getVar(s, "waitlist").map((w) => ({ user: w.user, partySize: w.partySize })),
  }
}

function createBoxOfficeDriver() {
  let bo = null

  return {
    step(action, picks) {
      if (action === "init") {
        bo = new BoxOffice(5, 2)
        return
      }
      if (action === "requestHold") {
        bo.requestHold(picks.u, picks.k)
        return
      }
      if (action === "confirmHold") {
        bo.confirmHold(picks.hid)
        return
      }
      if (action === "cancelHold") {
        bo.cancelHold(picks.hid)
        return
      }
      if (action === "tick") {
        bo.tick()
        return
      }
      if (action === "sweepExpired") {
        bo.sweepExpired()
        return
      }
      if (action === "leaveWaitlist") {
        bo.leaveWaitlist(picks.u)
        return
      }
      throw new Error(`Unknown Quint action: ${action}`)
    },

    getState() {
      const snap = bo.getSnapshot()
      // Cross-check LemmaScript-verified seat conservation at runtime too
      if (snap.freeCount + snap.heldCount + snap.confirmedCount !== snap.numSeats) {
        throw new Error("Runtime seat conservation violated!")
      }
      seatConservation(snap.seats)
      return {
        now: snap.now,
        nextHoldId: snap.nextHoldId,
        seats: snap.seats,
        holds: sortKeys(snap.holds),
        waitlist: snap.waitlist,
      }
    },
  }
}

const res = await runQuintMBT({
  spec: "specs/quintet.qnt",
  nTraces: 60,
  maxSteps: 30,
  seed: "0x42",
  invariant: "SafetyInv",
  createDriver: createBoxOfficeDriver,
  extractSpecState,
})

console.log(
  `ok   quint-connect MBT: replayed ${res.tracesReplayed} traces (${res.totalSteps} verified steps) against real BoxOffice + verified allocator.ts`,
)
console.log("     action coverage:", res.actionCounts)
