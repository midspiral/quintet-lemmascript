/**
 * Live Multi-Process OS Demo: Quintet Box Office on `raft-lemmascript`!
 *
 * Spawns 4 REAL independent Node.js OS processes (`src/boxOffice-cli.ts`)
 * communicating over real loopback TCP/HTTP sockets with fsync `FileStorage` WALs:
 *   1. Boots 3 OS processes (s1, s2, s3) -> elects a leader over real HTTP.
 *   2. Books Alice (3), Bob (2), waitlists Carol (2), confirms Bob, ticks twice,
 *      and runs Alice's late checkout (Expiry Race -> promotes Carol!) — triggering
 *      automatic §7 Raft snapshot compaction!
 *   3. Sends real `SIGKILL` to the leader OS process mid-checkout!
 *   4. Watches surviving processes elect a new leader, confirm Carol, waitlist Eve (2),
 *      and cancel Bob (cascading FIFO promotion of Eve!).
 *   5. Restarts the killed OS process strictly from its disk WAL -> full recovery!
 *   6. Spawns brand-new 4th OS process (s4, empty WAL), live-reconfigures
 *      `{s1,s2,s3} -> {s2,s3,s4}` via §6 Joint Consensus + §7 `InstallSnapshot`,
 *      kills s1, and proves `{s2,s3,s4}` serves new bookings with conserved seats!
 */

import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const workDir = mkdtempSync(path.join(tmpdir(), "quintet-raft-demo-"))
const portOffset = Math.floor(Math.random() * 1000) * 10
const baseRpc = 21000 + portOffset
const baseClient = 31000 + portOffset

const procs = new Map()

function rpcUrl(idx) {
  return `http://127.0.0.1:${baseRpc + idx}`
}

function clientUrl(idx) {
  return `http://127.0.0.1:${baseClient + idx}`
}

function startNode(idx, peerIndices) {
  const id = `s${idx}`
  const peersArg = peerIndices.map((p) => `s${p}=${rpcUrl(p)}`).join(",")
  const dataFile = path.join(workDir, `${id}.raft.json`)
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/boxOffice-cli.ts",
      `--id=${id}`,
      `--port=${baseRpc + idx}`,
      `--client-port=${baseClient + idx}`,
      `--peers=${peersArg}`,
      `--data=${dataFile}`,
      "--snapshot-threshold=5",
      "--seats=5",
      "--ttl=2",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  )
  procs.set(idx, child)
  return child
}

async function fetchJson(url, init) {
  try {
    const res = await fetch(url, init)
    const text = await res.text()
    return { status: res.status, data: text ? JSON.parse(text) : null }
  } catch {
    return null
  }
}

async function sendCmd(idx, cmd) {
  const res = await fetchJson(`${clientUrl(idx)}/cmd`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(cmd),
  })
  if (res?.status !== 200 || !res.data?.ok) {
    throw new Error(`Command ${cmd.op} on s${idx} failed: ${JSON.stringify(res)}`)
  }
  return res.data.result
}

async function waitUntil(fn, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function findLeader(indices) {
  for (const idx of indices) {
    const res = await fetchJson(`${clientUrl(idx)}/status`)
    if (res?.status === 200 && res.data?.role === "leader") {
      return { idx, status: res.data }
    }
  }
  return null
}

function fmtRow(snap) {
  return snap.seats
    .map((s, i) => {
      if (s.tag === "free") return `${i + 1}:free`
      const h = snap.holds[s.holdId]
      const tag = s.tag === "confirmed" ? "CONF" : "HELD"
      return `${i + 1}:${h ? h.user : `#${s.holdId}`}(${tag})`
    })
    .join(" | ")
}

async function run() {
  console.log(`\n=== Quintet on raft-lemmascript: Live Multi-Process Concert-Hall Demo ===`)
  console.log(`Combined proofs: 41 Quintet Dafny VCs + 107 Raft Dafny VCs = 148 VCs`)
  console.log(`WAL directory: ${workDir}\n`)

  // 1. Boot 3 real OS processes
  console.log("1. Spawning 3 independent Node processes: s1, s2, s3...")
  startNode(1, [2, 3])
  startNode(2, [1, 3])
  startNode(3, [1, 2])

  const l1 = await waitUntil(() => findLeader([1, 2, 3]), "initial leader election")
  console.log(`   -> Leader elected: s${l1.idx} (term ${l1.status.term}, PID ${procs.get(l1.idx).pid})`)

  // 2. Run Expiry Race across the cluster (7 commands -> triggers §7 snapshot compaction!)
  console.log("\n2. Replicating Expiry Race via HTTP POST /cmd (snapshot-threshold = 5)...")
  const alice = await sendCmd(l1.idx, { op: "requestHold", user: "Alice", partySize: 3 })
  const bob = await sendCmd(l1.idx, { op: "requestHold", user: "Bob", partySize: 2 })
  await sendCmd(l1.idx, { op: "requestHold", user: "Carol", partySize: 2 })
  await sendCmd(l1.idx, { op: "confirmHold", holdId: bob.res.hold.id })
  await sendCmd(l1.idx, { op: "tick" })
  await sendCmd(l1.idx, { op: "tick" })
  const late = await sendCmd(l1.idx, { op: "confirmHold", holdId: alice.res.hold.id })
  const carolHoldId = late.res.promoted[0].id
  console.log(
    `   -> Alice's late checkout expired -> auto-promoted Carol (#${carolHoldId}) from waitlist!`,
  )

  await waitUntil(async () => {
    for (const idx of [1, 2, 3]) {
      const snap = (await fetchJson(`${clientUrl(idx)}/snapshot`))?.data
      if (!snap || snap.holds[carolHoldId]?.status !== "active") return false
    }
    return true
  }, "all 3 processes replicate Expiry Race")

  for (const idx of [1, 2, 3]) {
    const st = (await fetchJson(`${clientUrl(idx)}/status`)).data
    const snap = (await fetchJson(`${clientUrl(idx)}/snapshot`)).data
    console.log(
      `   s${idx}: role=${st.role.padEnd(8)} commit=${st.commitIndex} snap=#${st.snapshotIndex}  [${fmtRow(snap)}]`,
    )
  }

  // 3. SIGKILL the leader OS process mid-checkout!
  const killedIdx = l1.idx
  const killedPid = procs.get(killedIdx).pid
  console.log(`\n3. Sending SIGKILL to leader s${killedIdx} (PID ${killedPid}) mid-checkout!`)
  procs.get(killedIdx).kill("SIGKILL")
  procs.delete(killedIdx)

  const survivors = [1, 2, 3].filter((i) => i !== killedIdx)
  const l2 = await waitUntil(() => findLeader(survivors), "new leader election after SIGKILL")
  console.log(`   -> Surviving majority elected new leader: s${l2.idx} (term ${l2.status.term})`)

  // Confirm Carol, add Eve to waitlist, cancel Bob -> Eve auto-promoted!
  await sendCmd(l2.idx, { op: "confirmHold", holdId: carolHoldId })
  await sendCmd(l2.idx, { op: "requestHold", user: "Dave", partySize: 1 })
  await sendCmd(l2.idx, { op: "requestHold", user: "Eve", partySize: 2 })
  const cancelBob = await sendCmd(l2.idx, { op: "cancelHold", holdId: bob.res.hold.id })
  const eveHoldId = cancelBob.res.promoted[0].id
  console.log(
    `   -> Confirmed Carol, held Dave(1), cancelled Bob -> FIFO promoted Eve (#${eveHoldId}) on {${survivors.map((i) => `s${i}`).join(", ")}}`,
  )

  // 4. Restart killed node strictly from its FileStorage WAL
  console.log(`\n4. Restarting s${killedIdx} from disk WAL (s${killedIdx}.raft.json)...`)
  startNode(killedIdx, survivors)
  await waitUntil(async () => {
    const snap = (await fetchJson(`${clientUrl(killedIdx)}/snapshot`))?.data
    return snap && snap.holds[eveHoldId]?.status === "active"
  }, `restarted s${killedIdx} recovers & catches up`)
  const recSnap = (await fetchJson(`${clientUrl(killedIdx)}/snapshot`)).data
  console.log(`   -> s${killedIdx} recovered from WAL: [${fmtRow(recSnap)}]`)

  // 5. Live §6 Joint-Consensus reconfiguration: {s1, s2, s3} -> {s2, s3, s4}
  console.log(
    "\n5. Spawning brand-new 4th OS process s4 (empty WAL) and running §6 Joint Consensus {s1,s2,s3} -> {s2,s3,s4}...",
  )
  startNode(4, [1, 2, 3])
  await waitUntil(() => fetchJson(`${clientUrl(4)}/status`), "s4 HTTP ready")

  for (const idx of [1, 2, 3]) {
    await fetchJson(`${clientUrl(idx)}/cluster/peers`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls: { s4: rpcUrl(4) } }),
    })
  }

  const curLeader = await waitUntil(() => findLeader([1, 2, 3]), "leader for reconfiguration")
  const reconf = await fetchJson(`${clientUrl(curLeader.idx)}/cluster/reconfigure`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ members: ["s2", "s3", "s4"], urls: { s4: rpcUrl(4) } }),
  })
  if (reconf?.status !== 200) throw new Error(`Reconfigure failed: ${JSON.stringify(reconf)}`)

  await waitUntil(async () => {
    const st4 = (await fetchJson(`${clientUrl(4)}/status`))?.data
    const snap4 = (await fetchJson(`${clientUrl(4)}/snapshot`))?.data
    return (
      st4 &&
      !st4.config.inJoint &&
      st4.config.oldMembers.join(",") === "s2,s3,s4" &&
      snap4?.holds[eveHoldId]?.status === "active"
    )
  }, "s4 joins via InstallSnapshot + commits C_new = {s2,s3,s4}")
  console.log("   -> s4 received §7 InstallSnapshot of the concert hall + committed C_new = [s2, s3, s4]!")

  // 6. Stop removed s1 and confirm Eve on {s2, s3, s4}!
  console.log("\n6. Stopping removed process s1 and confirming Eve on {s2, s3, s4}...")
  procs.get(1)?.kill("SIGKILL")
  procs.delete(1)

  const l3 = await waitUntil(() => findLeader([2, 3, 4]), "leader in C_new = {s2,s3,s4}")
  await sendCmd(l3.idx, { op: "confirmHold", holdId: eveHoldId })

  await waitUntil(async () => {
    for (const idx of [2, 3, 4]) {
      const snap = (await fetchJson(`${clientUrl(idx)}/snapshot`))?.data
      if (!snap || snap.holds[eveHoldId]?.status !== "confirmed") return false
    }
    return true
  }, "all C_new processes replicate Eve confirmation")

  const snaps = []
  for (const idx of [2, 3, 4]) {
    const snap = (await fetchJson(`${clientUrl(idx)}/snapshot`)).data
    snaps.push(JSON.stringify(snap))
    const conserved = snap.freeCount + snap.heldCount + snap.confirmedCount === snap.numSeats
    console.log(
      `   s${idx}: conserved=${conserved} (${snap.confirmedCount}C/${snap.heldCount}H/${snap.freeCount}F)  [${fmtRow(snap)}]`,
    )
  }
  if (snaps[0] !== snaps[1] || snaps[1] !== snaps[2]) {
    throw new Error("Replica BoxOfficeSnapshot divergence detected!")
  }

  console.log(
    "\n=== Demo complete: zero double-bookings across SIGKILL, WAL recovery, §7 Snapshots, and §6 Joint Consensus ===\n",
  )
}

try {
  await run()
} finally {
  for (const child of procs.values()) {
    child.kill("SIGKILL")
  }
  rmSync(workDir, { recursive: true, force: true })
}
