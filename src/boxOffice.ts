// Quintet — Stateful BoxOffice Runtime
//
// Phase 3 of the Quint + LemmaScript methodology:
//   Implements the multi-actor protocol blueprinted in specs/quintet.qnt
//   by calling the LemmaScript-verified unbounded kernel in src/allocator.ts.
//   Model-to-code conformance is checked step-by-step by test/mbt.mjs
//   (quint-connect ITF trace replay).

import {
  makeFreeSeats,
  findContiguous,
  holdBlock,
  confirmSeats,
  releaseSeats,
  pickNextWaitlisted,
  countFree,
  countHeld,
  countConfirmed,
  type Seat,
  type WaitEntry,
} from "./allocator"

export type HoldStatus = "active" | "confirmed" | "expired" | "cancelled"

export interface Hold {
  id: number
  user: string
  partySize: number
  start: number
  expiresAt: number
  confirmedAt: number // -1 until confirmed
  status: HoldStatus
}

export interface BoxOfficeEvent {
  at: number
  message: string
  kind: "info" | "ok" | "warn" | "promote"
}

export interface BoxOfficeSnapshot {
  numSeats: number
  holdTtl: number
  now: number
  seats: Seat[]
  holds: Record<number, Hold>
  waitlist: WaitEntry[]
  nextHoldId: number
  freeCount: number
  heldCount: number
  confirmedCount: number
}

export type RequestHoldResult =
  | { kind: "held"; hold: Hold }
  | { kind: "waitlisted"; entry: WaitEntry }
  | { kind: "alreadyWaitlisted" }

export type ConfirmHoldResult =
  | { kind: "confirmed"; hold: Hold }
  | { kind: "alreadyConfirmed"; hold: Hold }
  | { kind: "expiredOnConfirm"; hold: Hold; promoted: Hold[] }
  | { kind: "rejected"; reason: "unknown" | "expired" | "cancelled" }

export type CancelHoldResult =
  | { kind: "cancelled"; hold: Hold; promoted: Hold[] }
  | { kind: "rejected" }

export class BoxOffice {
  numSeats: number
  holdTtl: number
  private now = 0
  private seats: Seat[]
  private holds: Map<number, Hold> = new Map()
  private waitlist: WaitEntry[] = []
  private nextHoldId = 1

  constructor(numSeats = 5, holdTtl = 2) {
    this.numSeats = numSeats
    this.holdTtl = holdTtl
    this.seats = makeFreeSeats(numSeats) // VERIFIED
  }

  restoreSnapshot(snap: BoxOfficeSnapshot): void {
    this.numSeats = snap.numSeats
    this.holdTtl = snap.holdTtl
    this.now = snap.now
    this.seats = snap.seats.map((s) => ({ ...s }))
    this.holds = new Map()
    for (const [k, h] of Object.entries(snap.holds)) {
      this.holds.set(Number(k), { ...h })
    }
    this.waitlist = snap.waitlist.map((w) => ({ ...w }))
    this.nextHoldId = snap.nextHoldId
  }

  getSnapshot(): BoxOfficeSnapshot {
    const holdsObj: Record<number, Hold> = {}
    for (const [id, h] of this.holds) {
      holdsObj[id] = { ...h }
    }
    return {
      numSeats: this.numSeats,
      holdTtl: this.holdTtl,
      now: this.now,
      seats: this.seats.map((s) => ({ ...s })),
      holds: holdsObj,
      waitlist: this.waitlist.map((w) => ({ ...w })),
      nextHoldId: this.nextHoldId,
      freeCount: countFree(this.seats),           // VERIFIED
      heldCount: countHeld(this.seats),           // VERIFIED
      confirmedCount: countConfirmed(this.seats), // VERIFIED
    }
  }

  // Cascading FIFO waitlist promotion using the LemmaScript-verified
  // pickNextWaitlisted, findContiguous, and holdBlock.
  private promoteWaitlist(): Hold[] {
    const promoted: Hold[] = []
    while (true) {
      const idx = pickNextWaitlisted(this.seats, this.waitlist) // VERIFIED FIFO + complete
      if (idx === -1) break
      const entry = this.waitlist[idx]
      const start = findContiguous(this.seats, entry.partySize) // VERIFIED sound + leftmost
      if (start < 0) break
      const hid = this.nextHoldId++
      const hold: Hold = {
        id: hid,
        user: entry.user,
        partySize: entry.partySize,
        start,
        expiresAt: this.now + this.holdTtl,
        confirmedAt: -1,
        status: "active",
      }
      this.seats = holdBlock(this.seats, start, entry.partySize, hid) // VERIFIED frame + conservation
      this.holds.set(hid, hold)
      this.waitlist.splice(idx, 1)
      promoted.push({ ...hold })
    }
    return promoted
  }

  requestHold(user: string, partySize: number): RequestHoldResult {
    if (this.waitlist.some((w) => w.user === user)) {
      return { kind: "alreadyWaitlisted" }
    }
    const start = findContiguous(this.seats, partySize) // VERIFIED
    if (start >= 0) {
      const hid = this.nextHoldId++
      const hold: Hold = {
        id: hid,
        user,
        partySize,
        start,
        expiresAt: this.now + this.holdTtl,
        confirmedAt: -1,
        status: "active",
      }
      this.seats = holdBlock(this.seats, start, partySize, hid) // VERIFIED
      this.holds.set(hid, hold)
      return { kind: "held", hold: { ...hold } }
    }
    const entry: WaitEntry = { user, partySize }
    this.waitlist.push(entry)
    return { kind: "waitlisted", entry: { ...entry } }
  }

  confirmHold(holdId: number): ConfirmHoldResult {
    const h = this.holds.get(holdId)
    if (!h) return { kind: "rejected", reason: "unknown" }

    if (h.status === "confirmed") {
      // Idempotent retry on already-confirmed booking
      return { kind: "alreadyConfirmed", hold: { ...h } }
    }
    if (h.status === "expired") return { kind: "rejected", reason: "expired" }
    if (h.status === "cancelled") return { kind: "rejected", reason: "cancelled" }

    // h.status === "active": check deadline before confirming!
    if (this.now >= h.expiresAt) {
      const expired: Hold = { ...h, status: "expired" }
      this.holds.set(holdId, expired)
      this.seats = releaseSeats(this.seats, holdId) // VERIFIED zero leaks
      const promoted = this.promoteWaitlist()
      return { kind: "expiredOnConfirm", hold: { ...expired }, promoted }
    }

    const confirmed: Hold = { ...h, status: "confirmed", confirmedAt: this.now }
    this.holds.set(holdId, confirmed)
    this.seats = confirmSeats(this.seats, holdId) // VERIFIED exact deltas
    return { kind: "confirmed", hold: { ...confirmed } }
  }

  cancelHold(holdId: number): CancelHoldResult {
    const h = this.holds.get(holdId)
    if (!h || (h.status !== "active" && h.status !== "confirmed")) {
      return { kind: "rejected" }
    }
    const cancelled: Hold = { ...h, status: "cancelled" }
    this.holds.set(holdId, cancelled)
    this.seats = releaseSeats(this.seats, holdId) // VERIFIED zero leaks
    const promoted = this.promoteWaitlist()
    return { kind: "cancelled", hold: { ...cancelled }, promoted }
  }

  tick(): number {
    this.now += 1
    return this.now
  }

  sweepExpired(): { expiredIds: number[]; promoted: Hold[] } {
    const expiredIds: number[] = []
    for (const [id, h] of this.holds) {
      if (h.status === "active" && this.now >= h.expiresAt) {
        expiredIds.push(id)
      }
    }
    if (expiredIds.length === 0) return { expiredIds: [], promoted: [] }

    for (const id of expiredIds) {
      const h = this.holds.get(id)!
      this.holds.set(id, { ...h, status: "expired" })
      this.seats = releaseSeats(this.seats, id) // VERIFIED zero leaks
    }
    const promoted = this.promoteWaitlist()
    return { expiredIds, promoted }
  }

  leaveWaitlist(user: string): boolean {
    const idx = this.waitlist.findIndex((w) => w.user === user)
    if (idx === -1) return false
    this.waitlist.splice(idx, 1)
    return true
  }
}
