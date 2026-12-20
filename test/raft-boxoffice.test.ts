/**
 * Multi-Node Integration Tests for Quintet (`BoxOffice` + `allocator.ts`, 41 Dafny VCs)
 * running as a replicated state machine on `raft-lemmascript` (107 Dafny VCs).
 *
 * Tests:
 *   1. 3-node FileStorage + InMemoryTransport:
 *      - Leader election, holds, confirmations, Expiry Race (tick + tick + late confirm -> Carol promoted)
 *      - Leader crash mid-checkout, surviving majority re-election + Cascading Waitlist promotion
 *      - Crashed leader reload strictly from disk FileStorage WAL + full snapshot convergence
 *      - Stale-leader partition isolation (minority rejects booking!) + partition heal
 *      - Automatic §7 snapshot compaction + InstallSnapshot
 *      - Live §6 Joint-Consensus membership change {s1,s2,s3} -> {s2,s3,s4} with full seat-map transfer
 *   2. Real HttpTransport (node:http TCP sockets) + FileStorage 3-node BoxOffice cluster
 *      (auto-skips only when loopback TCP connect is blocked by a sandbox).
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  FileStorage,
  HttpTransport,
  InMemoryNetwork,
  InMemoryTransport,
  RaftServer,
} from "raft-lemmascript"
import {
  BoxOfficeStateMachine,
  type BoxOfficeCommand,
  type BoxOfficeCommandResult,
} from "../src/boxOfficeStateMachine"
import type { BoxOfficeSnapshot } from "../src/boxOffice"

async function waitUntil(cond: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

function findLeader(
  servers: RaftServer<BoxOfficeCommandResult>[],
): RaftServer<BoxOfficeCommandResult> | undefined {
  const leaders = servers.filter((s) => s.isRunning && s.node.role === "leader")
  if (leaders.length === 0) return undefined
  return leaders.sort((a, b) => b.node.currentTerm - a.node.currentTerm)[0]
}

async function proposeCmd(
  leader: RaftServer<BoxOfficeCommandResult>,
  cmd: BoxOfficeCommand,
): Promise<BoxOfficeCommandResult> {
  const res = await leader.propose(JSON.stringify(cmd))
  assert.equal(res.ok, true, `propose ${cmd.op} failed: ${res.error}`)
  assert.ok(res.result, `missing state-machine result for ${cmd.op}`)
  return res.result
}

function assertBoxOfficeInvariants(snap: BoxOfficeSnapshot, label: string): void {
  assert.equal(
    snap.freeCount + snap.heldCount + snap.confirmedCount,
    snap.numSeats,
    `${label}: seat conservation violated (${snap.freeCount}+${snap.heldCount}+${snap.confirmedCount} != ${snap.numSeats})`,
  )
  assert.equal(snap.seats.length, snap.numSeats, `${label}: seat array length mismatch`)
  const seenWait = new Set<string>()
  for (const w of snap.waitlist) {
    assert.equal(seenWait.has(w.user), false, `${label}: duplicate waitlisted user ${w.user}`)
    seenWait.add(w.user)
  }
  for (const s of snap.seats) {
    if (s.tag === "free") continue
    const h = snap.holds[s.holdId]
    assert.ok(h, `${label}: seat references unknown holdId ${s.holdId}`)
    if (s.tag === "held") assert.equal(h.status, "active", `${label}: held seat hold not active`)
    if (s.tag === "confirmed") assert.equal(h.status, "confirmed", `${label}: confirmed seat hold not confirmed`)
  }
}

test("3-node FileStorage + InMemoryTransport: replicated Quintet bookings, expiry race, crash/WAL reload, partition rejection, §7 snapshots, and §6 membership change", async () => {
  const workDir = mkdtempSync(path.join(tmpdir(), "quintet-raft-"))
  const net = new InMemoryNetwork()
  const servers = new Map<string, RaftServer<BoxOfficeCommandResult>>()
  const sms = new Map<string, BoxOfficeStateMachine>()

  function makeServer(
    id: string,
    peers: string[],
    snapshotThreshold = 6,
  ): RaftServer<BoxOfficeCommandResult> {
    const sm = new BoxOfficeStateMachine(5, 2)
    sms.set(id, sm)
    const storage = new FileStorage(path.join(workDir, `${id}.raft.json`))
    const transport = new InMemoryTransport(id, net)
    const srv = new RaftServer<BoxOfficeCommandResult>({
      id,
      peers,
      storage,
      transport,
      stateMachine: sm,
      tickIntervalMs: 12,
      electionTimeoutMin: 4,
      electionTimeoutMax: 9,
      heartbeatInterval: 2,
      snapshotThreshold,
    })
    servers.set(id, srv)
    return srv
  }

  try {
    // ── Phase 1: Boot 3-node cluster & replicate Expiry Race scenario ──
    const s1 = makeServer("s1", ["s2", "s3"], 6)
    const s2 = makeServer("s2", ["s1", "s3"], 6)
    const s3 = makeServer("s3", ["s1", "s2"], 6)
    await Promise.all([s1.start(), s2.start(), s3.start()])

    await waitUntil(() => findLeader([s1, s2, s3]) !== undefined, "initial leader election")
    const leader1 = findLeader([s1, s2, s3])!

    // Alice holds 3 seats, Bob holds 2 (row full), Carol joins waitlist for 2 seats
    const rAlice = await proposeCmd(leader1, { op: "requestHold", user: "Alice", partySize: 3 })
    assert.equal(rAlice.op, "requestHold")
    assert.equal(rAlice.res.kind, "held")
    const aliceId = rAlice.res.hold.id

    const rBob = await proposeCmd(leader1, { op: "requestHold", user: "Bob", partySize: 2 })
    assert.equal(rBob.op, "requestHold")
    assert.equal(rBob.res.kind, "held")
    const bobId = rBob.res.hold.id

    const rCarol = await proposeCmd(leader1, { op: "requestHold", user: "Carol", partySize: 2 })
    assert.equal(rCarol.op, "requestHold")
    assert.equal(rCarol.res.kind, "waitlisted")

    // Confirm Bob before expiry, then tick twice so Alice's hold expires (holdTtl = 2)
    const cBob = await proposeCmd(leader1, { op: "confirmHold", holdId: bobId })
    assert.equal(cBob.op, "confirmHold")
    assert.equal(cBob.res.kind, "confirmed")

    await proposeCmd(leader1, { op: "tick" })
    await proposeCmd(leader1, { op: "tick" })

    // Late confirm for Alice -> must fail with expiredOnConfirm & promote Carol!
    const lateAlice = await proposeCmd(leader1, { op: "confirmHold", holdId: aliceId })
    assert.equal(lateAlice.op, "confirmHold")
    assert.equal(lateAlice.res.kind, "expiredOnConfirm")
    assert.equal(lateAlice.res.promoted.length, 1)
    assert.equal(lateAlice.res.promoted[0].user, "Carol")
    const carolId = lateAlice.res.promoted[0].id

    // Wait for all 3 replicas to converge and trigger automatic §7 compaction (7 commands > threshold 6)
    await waitUntil(
      () =>
        ["s1", "s2", "s3"].every((id) => {
          const snap = sms.get(id)!.getSnapshot()
          return snap.holds[carolId]?.status === "active" && snap.holds[aliceId]?.status === "expired"
        }),
      "all 3 replicas converge on Expiry Race",
    )

    const refSnap1 = sms.get("s1")!.getSnapshot()
    assertBoxOfficeInvariants(refSnap1, "phase1-s1")
    for (const id of ["s1", "s2", "s3"]) {
      assert.deepEqual(sms.get(id)!.getSnapshot(), refSnap1, `${id} snapshot matches s1`)
      assert.equal(existsSync(path.join(workDir, `${id}.raft.json`)), true)
      assert.ok(
        servers.get(id)!.node.snapshotIndex >= 5,
        `${id} compacted log via §7 snapshot (got snapshotIndex=${servers.get(id)!.node.snapshotIndex})`,
      )
    }

    // ── Phase 2: Crash leader mid-checkout, confirm Carol & cascade waitlist on majority ──
    const crashedId = leader1.id
    const survivors = [s1, s2, s3].filter((s) => s.id !== crashedId)
    await leader1.stop()

    await waitUntil(() => findLeader(survivors) !== undefined, "new leader after crash")
    const leader2 = findLeader(survivors)!
    assert.notEqual(leader2.id, crashedId)

    // Confirm Carol, fill last seat with Dave, waitlist Eve (2) and Frank (1), then cancel Carol -> Eve promoted!
    const cCarol = await proposeCmd(leader2, { op: "confirmHold", holdId: carolId })
    assert.equal(cCarol.op, "confirmHold")
    assert.equal(cCarol.res.kind, "confirmed")

    const rDave = await proposeCmd(leader2, { op: "requestHold", user: "Dave", partySize: 1 })
    assert.equal(rDave.op, "requestHold")
    assert.equal(rDave.res.kind, "held")

    const rEve = await proposeCmd(leader2, { op: "requestHold", user: "Eve", partySize: 2 })
    assert.equal(rEve.op, "requestHold")
    assert.equal(rEve.res.kind, "waitlisted")

    const rFrank = await proposeCmd(leader2, { op: "requestHold", user: "Frank", partySize: 1 })
    assert.equal(rFrank.op, "requestHold")
    assert.equal(rFrank.res.kind, "waitlisted")

    // Cancel Bob (2 confirmed seats) -> Eve (2) must be promoted FIFO!
    const cancelBob = await proposeCmd(leader2, { op: "cancelHold", holdId: bobId })
    assert.equal(cancelBob.op, "cancelHold")
    assert.equal(cancelBob.res.kind, "cancelled")
    assert.equal(cancelBob.res.promoted.length, 1)
    assert.equal(cancelBob.res.promoted[0].user, "Eve")

    // Reload crashed leader strictly from its FileStorage WAL (fresh BoxOfficeStateMachine!)
    const restarted = makeServer(
      crashedId,
      ["s1", "s2", "s3"].filter((x) => x !== crashedId),
      6,
    )
    await restarted.start()

    await waitUntil(
      () =>
        ["s1", "s2", "s3"].every((id) => {
          const snap = sms.get(id)!.getSnapshot()
          return snap.holds[bobId]?.status === "cancelled" && snap.waitlist.length === 1 && snap.waitlist[0].user === "Frank"
        }),
      "restarted leader recovers from FileStorage WAL and catches up",
    )

    const refSnap2 = sms.get(leader2.id)!.getSnapshot()
    assertBoxOfficeInvariants(refSnap2, "phase2")
    for (const id of ["s1", "s2", "s3"]) {
      assert.deepEqual(sms.get(id)!.getSnapshot(), refSnap2, `${id} matches after crash recovery`)
    }

    // ── Phase 3: Isolate leader (network partition) -> minority cannot commit booking! ──
    const all3 = ["s1", "s2", "s3"].map((id) => servers.get(id)!)
    const leader3 = findLeader(all3)!
    const isolatedId = leader3.id
    const majority = all3.filter((s) => s.id !== isolatedId)
    net.isolate(isolatedId)

    // Proposing a booking on the isolated minority leader must NOT commit
    const staleProposal = leader3.propose(
      JSON.stringify({ op: "requestHold", user: "Ghost", partySize: 1 } satisfies BoxOfficeCommand),
      300,
    )

    await waitUntil(() => findLeader(majority) !== undefined, "majority elects new leader during partition")
    const majorityLeader = findLeader(majority)!
    const leaveRes = await proposeCmd(majorityLeader, { op: "leaveWaitlist", user: "Frank" })
    assert.equal(leaveRes.op, "leaveWaitlist")
    assert.equal(leaveRes.removed, true)

    const staleOutcome = await staleProposal
    assert.equal(staleOutcome.ok, false, "isolated minority leader must not commit bookings")

    // Heal partition -> isolated node steps down, drops uncommitted Ghost, and converges!
    net.heal(isolatedId)
    await waitUntil(
      () => sms.get(isolatedId)!.getSnapshot().waitlist.length === 0,
      "healed node converges with majority",
    )
    assert.deepEqual(
      sms.get(isolatedId)!.getSnapshot(),
      sms.get(majorityLeader.id)!.getSnapshot(),
      "healed node has identical BoxOfficeSnapshot (no Ghost booking)",
    )

    // ── Phase 4: Live §6 Joint-Consensus membership change {s1,s2,s3} -> {s2,s3,s4} ──
    const s4 = makeServer("s4", ["s1", "s2", "s3"], 6)
    await s4.start()

    const leader4 = findLeader(all3)!
    const cfgRes = await leader4.proposeConfigChange(["s2", "s3", "s4"], 4000)
    assert.equal(cfgRes.ok, true, `reconfigure failed: ${cfgRes.error}`)

    // Brand-new s4 receives §7 InstallSnapshot + C_new = {s2,s3,s4}
    await waitUntil(() => {
      const n4 = s4.node
      return (
        !n4.config.inJoint &&
        n4.config.oldMembers.join(",") === "s2,s3,s4" &&
        sms.get("s4")!.getSnapshot().holds[carolId]?.status === "confirmed"
      )
    }, "s4 joins via InstallSnapshot and commits C_new")

    // Stop removed s1 and verify {s2, s3, s4} continues serving BoxOffice mutations
    await servers.get("s1")!.stop()
    const newCluster = [servers.get("s2")!, servers.get("s3")!, s4]
    await waitUntil(() => findLeader(newCluster) !== undefined, "leader in C_new = {s2,s3,s4}")
    const leader5 = findLeader(newCluster)!

    const rGrace = await proposeCmd(leader5, { op: "requestHold", user: "Grace", partySize: 1 })
    assert.equal(rGrace.op, "requestHold")
    assert.equal(rGrace.res.kind, "waitlisted")

    await waitUntil(
      () =>
        ["s2", "s3", "s4"].every(
          (id) => sms.get(id)!.getSnapshot().waitlist.some((w) => w.user === "Grace"),
        ),
      "C_new = {s2,s3,s4} replicates Grace waitlist entry",
    )

    const finalRef = sms.get("s4")!.getSnapshot()
    assertBoxOfficeInvariants(finalRef, "phase4-s4")
    for (const id of ["s2", "s3", "s4"]) {
      assert.deepEqual(sms.get(id)!.getSnapshot(), finalRef, `${id} matches final C_new snapshot`)
    }
  } finally {
    for (const srv of servers.values()) {
      await srv.stop().catch(() => {})
    }
    rmSync(workDir, { recursive: true, force: true })
  }
})

test("real HttpTransport (node:http TCP sockets) + FileStorage 3-node Quintet BoxOffice cluster", async (t) => {
  const workDir = mkdtempSync(path.join(tmpdir(), "quintet-raft-http-"))
  const t1 = new HttpTransport({ id: "s1", peers: {} })
  const t2 = new HttpTransport({ id: "s2", peers: {} })
  const t3 = new HttpTransport({ id: "s3", peers: {} })

  // Probe whether loopback TCP listen + connect is permitted in this environment
  try {
    let probed = false
    await t1.start(() => {
      probed = true
    })
    t1.setPeerAddress("self", t1.address)
    await t1.send({
      type: "RequestVoteReq",
      term: 1,
      from: "s1",
      to: "self",
      lastLogIdx: 0,
      lastLogTerm: 0,
    })
    await new Promise((r) => setTimeout(r, 40))
    await t1.stop()
    if (!probed) {
      rmSync(workDir, { recursive: true, force: true })
      t.skip("loopback TCP connect restricted in sandboxed environment")
      return
    }
  } catch (err) {
    await t1.stop().catch(() => {})
    rmSync(workDir, { recursive: true, force: true })
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === "EPERM" || code === "EACCES") {
      t.skip("loopback TCP socket bind restricted in sandboxed environment")
      return
    }
    throw err
  }

  const sm1 = new BoxOfficeStateMachine(5, 2)
  const sm2 = new BoxOfficeStateMachine(5, 2)
  const sm3 = new BoxOfficeStateMachine(5, 2)

  const s1 = new RaftServer<BoxOfficeCommandResult>({
    id: "s1",
    peers: ["s2", "s3"],
    storage: new FileStorage(path.join(workDir, "s1.raft.json")),
    transport: t1,
    stateMachine: sm1,
    tickIntervalMs: 20,
    electionTimeoutMin: 5,
    electionTimeoutMax: 10,
    heartbeatInterval: 2,
  })
  const s2 = new RaftServer<BoxOfficeCommandResult>({
    id: "s2",
    peers: ["s1", "s3"],
    storage: new FileStorage(path.join(workDir, "s2.raft.json")),
    transport: t2,
    stateMachine: sm2,
    tickIntervalMs: 20,
    electionTimeoutMin: 5,
    electionTimeoutMax: 10,
    heartbeatInterval: 2,
  })
  const s3 = new RaftServer<BoxOfficeCommandResult>({
    id: "s3",
    peers: ["s1", "s2"],
    storage: new FileStorage(path.join(workDir, "s3.raft.json")),
    transport: t3,
    stateMachine: sm3,
    tickIntervalMs: 20,
    electionTimeoutMin: 5,
    electionTimeoutMax: 10,
    heartbeatInterval: 2,
  })

  try {
    await Promise.all([s1.start(), s2.start(), s3.start()])
    t1.setPeerAddress("s2", t2.address)
    t1.setPeerAddress("s3", t3.address)
    t2.setPeerAddress("s1", t1.address)
    t2.setPeerAddress("s3", t3.address)
    t3.setPeerAddress("s1", t1.address)
    t3.setPeerAddress("s2", t2.address)

    await waitUntil(() => findLeader([s1, s2, s3]) !== undefined, "HTTP leader election", 6000)
    const leader = findLeader([s1, s2, s3])!

    const r1 = await proposeCmd(leader, { op: "requestHold", user: "Alice", partySize: 3 })
    assert.equal(r1.op, "requestHold")
    assert.equal(r1.res.kind, "held")
    await proposeCmd(leader, { op: "confirmHold", holdId: r1.res.hold.id })
    await proposeCmd(leader, { op: "requestHold", user: "Bob", partySize: 2 })

    await waitUntil(
      () =>
        [sm1, sm2, sm3].every(
          (sm) => sm.getSnapshot().confirmedCount === 3 && sm.getSnapshot().heldCount === 2,
        ),
      "all 3 HTTP nodes converge on full Quintet row",
      6000,
    )

    assertBoxOfficeInvariants(sm1.getSnapshot(), "http-s1")
    assert.deepEqual(sm2.getSnapshot(), sm1.getSnapshot())
    assert.deepEqual(sm3.getSnapshot(), sm1.getSnapshot())
  } finally {
    await Promise.all([s1.stop(), s2.stop(), s3.stop()])
    rmSync(workDir, { recursive: true, force: true })
  }
})
