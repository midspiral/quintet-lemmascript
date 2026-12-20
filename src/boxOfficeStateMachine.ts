/**
 * Raft-replicated `BoxOfficeStateMachine` combining:
 *   - `quintet-lemmascript`'s Dafny-verified `src/allocator.ts` + `BoxOffice` (41 VCs)
 *   - `raft-lemmascript`'s Dafny-verified §5/§6/§7 Raft consensus engine (107 VCs)
 *
 * Every booking mutation (`requestHold`, `confirmHold`, `cancelHold`, `tick`,
 * `sweepExpired`, `leaveWaitlist`, `reset`) is serialized as a deterministic
 * JSON command, replicated through Raft's linearizable log, applied identically
 * across every replica, and compacted cleanly into §7 Raft snapshots.
 */

import type { StateMachine } from "raft-lemmascript/browser"
import {
  BoxOffice,
  type BoxOfficeSnapshot,
  type CancelHoldResult,
  type ConfirmHoldResult,
  type Hold,
  type RequestHoldResult,
} from "./boxOffice"

export type BoxOfficeCommand =
  | { op: "requestHold"; user: string; partySize: number }
  | { op: "confirmHold"; holdId: number }
  | { op: "cancelHold"; holdId: number }
  | { op: "tick" }
  | { op: "sweepExpired" }
  | { op: "leaveWaitlist"; user: string }
  | { op: "reset"; numSeats: number; holdTtl: number }

export type BoxOfficeCommandResult =
  | { op: "requestHold"; res: RequestHoldResult }
  | { op: "confirmHold"; res: ConfirmHoldResult }
  | { op: "cancelHold"; res: CancelHoldResult }
  | { op: "tick"; now: number }
  | { op: "sweepExpired"; expiredIds: number[]; promoted: Hold[] }
  | { op: "leaveWaitlist"; removed: boolean }
  | { op: "reset"; numSeats: number; holdTtl: number }

export class BoxOfficeStateMachine implements StateMachine<BoxOfficeCommandResult> {
  private office: BoxOffice
  lastAppliedIndex = 0

  constructor(numSeats = 5, holdTtl = 2) {
    this.office = new BoxOffice(numSeats, holdTtl)
  }

  getSnapshot(): BoxOfficeSnapshot {
    return this.office.getSnapshot()
  }

  apply(command: string, index: number): BoxOfficeCommandResult {
    this.lastAppliedIndex = index
    const cmd = JSON.parse(command) as BoxOfficeCommand
    switch (cmd.op) {
      case "requestHold":
        return { op: "requestHold", res: this.office.requestHold(cmd.user, cmd.partySize) }
      case "confirmHold":
        return { op: "confirmHold", res: this.office.confirmHold(cmd.holdId) }
      case "cancelHold":
        return { op: "cancelHold", res: this.office.cancelHold(cmd.holdId) }
      case "tick":
        return { op: "tick", now: this.office.tick() }
      case "sweepExpired": {
        const { expiredIds, promoted } = this.office.sweepExpired()
        return { op: "sweepExpired", expiredIds, promoted }
      }
      case "leaveWaitlist":
        return { op: "leaveWaitlist", removed: this.office.leaveWaitlist(cmd.user) }
      case "reset":
        this.office = new BoxOffice(cmd.numSeats, cmd.holdTtl)
        return { op: "reset", numSeats: cmd.numSeats, holdTtl: cmd.holdTtl }
    }
  }

  snapshot(): string {
    return JSON.stringify({
      lastAppliedIndex: this.lastAppliedIndex,
      state: this.office.getSnapshot(),
    })
  }

  restore(data: string): void {
    if (!data) return
    const parsed = JSON.parse(data) as {
      lastAppliedIndex?: number
      state: BoxOfficeSnapshot
    }
    this.office.restoreSnapshot(parsed.state)
    this.lastAppliedIndex = parsed.lastAppliedIndex ?? 0
  }
}
