import { useEffect, useRef, useState } from "react"
import {
  InMemoryNetwork,
  InMemoryTransport,
  MemoryStorage,
  RaftServer,
  type RaftMessage,
} from "raft-lemmascript/browser"
import { pickNextWaitlisted } from "./allocator"
import { type BoxOfficeEvent, type BoxOfficeSnapshot, type Hold } from "./boxOffice"
import {
  BoxOfficeStateMachine,
  type BoxOfficeCommand,
  type BoxOfficeCommandResult,
} from "./boxOfficeStateMachine"

const SHOPPERS = ["alice", "bob", "carol", "dana", "eli"] as const

const USER_COLORS: Record<string, string> = {
  alice: "#6366f1",
  bob: "#0ea5e9",
  carol: "#ec4899",
  dana: "#14b8a6",
  eli: "#f97316",
}

const PRESETS = [
  { id: "quintet", label: "Quintet Row (5 seats · TTL 2)", seats: 5, ttl: 2 },
  { id: "chamber", label: "Chamber Hall (15 seats · TTL 4)", seats: 15, ttl: 4 },
  { id: "recital", label: "Recital Hall (30 seats · TTL 5)", seats: 30, ttl: 5 },
] as const

interface ManagedReplica {
  id: string
  storage: MemoryStorage
  sm: BoxOfficeStateMachine
  server: RaftServer<BoxOfficeCommandResult>
  crashed: boolean
}

interface ReplicaView {
  id: string
  crashed: boolean
  isolated: boolean
  role: string
  term: number
  commitIndex: number
  snapshotIndex: number
  logLen: number
  configText: string
  inJoint: boolean
  snapshot: BoxOfficeSnapshot
}

function seatRange(start: number, size: number): string {
  return size === 1 ? `seat #${start + 1}` : `seats #${start + 1}–#${start + size}`
}

function formatCfg(cfg: { oldMembers: string[]; newMembers: string[]; inJoint: boolean }): string {
  return cfg.inJoint ? `JOINT(${cfg.newMembers.join(",")})` : `[${cfg.oldMembers.join(",")}]`
}

export default function App() {
  const [theme, setTheme] = useState<"light" | "dark">("light")
  const [presetIdx, setPresetIdx] = useState(0)
  const [user, setUser] = useState<string>("alice")
  const [partySize, setPartySize] = useState<number>(2)
  const [hoverHoldId, setHoverHoldId] = useState<number | null>(null)
  const [replicas, setReplicas] = useState<ReplicaView[]>([])
  const [inspectId, setInspectId] = useState<string>("auto")
  const [rpcStats, setRpcStats] = useState({ total: 0, snapshots: 0, dropped: 0 })
  const rpcStatsRef = useRef({ total: 0, snapshots: 0, dropped: 0 })
  const [log, setLog] = useState<BoxOfficeEvent[]>([
    {
      at: 0,
      kind: "info",
      message: "3-node Raft cluster booting (S1, S2, S3). Every booking commits through consensus!",
    },
  ])

  const netRef = useRef<InMemoryNetwork | null>(null)
  const nodesRef = useRef<Map<string, ManagedReplica>>(new Map())

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  const appendLog = (entries: BoxOfficeEvent[]) => {
    if (entries.length === 0) return
    setLog((prev) => [...entries.reverse(), ...prev].slice(0, 35))
  }

  const refresh = () => {
    const net = netRef.current
    if (!net) return
    const views: ReplicaView[] = []
    for (const m of nodesRef.current.values()) {
      const n = m.server.isRunning ? m.server.node : null
      views.push({
        id: m.id,
        crashed: m.crashed,
        isolated: net.isIsolated(m.id),
        role: n ? n.role : "crashed",
        term: n ? n.currentTerm : 0,
        commitIndex: n ? n.commitIndex : 0,
        snapshotIndex: n ? n.snapshotIndex : 0,
        logLen: n ? n.log.length : 0,
        configText: n ? formatCfg(n.config) : "offline",
        inJoint: n ? n.config.inJoint : false,
        snapshot: m.sm.getSnapshot(),
      })
    }
    setReplicas(views)
    setRpcStats({ ...rpcStatsRef.current })
  }

  const spawnReplica = async (
    id: string,
    peers: string[],
    seats: number,
    ttl: number,
    existingStorage?: MemoryStorage,
  ) => {
    const net = netRef.current!
    const storage = existingStorage ?? new MemoryStorage()
    const sm = new BoxOfficeStateMachine(seats, ttl)
    const transport = new InMemoryTransport(id, net)
    const server = new RaftServer<BoxOfficeCommandResult>({
      id,
      peers,
      storage,
      transport,
      stateMachine: sm,
      tickIntervalMs: 30,
      electionTimeoutMin: 5,
      electionTimeoutMax: 10,
      heartbeatInterval: 2,
      snapshotThreshold: 6,
    })
    const managed: ManagedReplica = { id, storage, sm, server, crashed: false }
    nodesRef.current.set(id, managed)
    await server.start()
    return managed
  }

  const bootCluster = async (seats: number, ttl: number) => {
    await Promise.all([...nodesRef.current.values()].map((m) => m.server.stop()))
    nodesRef.current.clear()
    rpcStatsRef.current = { total: 0, snapshots: 0, dropped: 0 }

    const net = new InMemoryNetwork()
    net.onMessage = (msg: RaftMessage, dropped: boolean) => {
      if (dropped) {
        rpcStatsRef.current.dropped += 1
        return
      }
      rpcStatsRef.current.total += 1
      if (msg.type === "InstallSnapshotReq") {
        rpcStatsRef.current.snapshots += 1
        appendLog([
          {
            at: 0,
            kind: "promote",
            message: `Raft §7 InstallSnapshot ${msg.from.toUpperCase()} → ${msg.to.toUpperCase()} (index #${msg.lastIncludedIndex}, term ${msg.lastIncludedTerm}).`,
          },
        ])
      }
    }
    netRef.current = net

    await Promise.all([
      spawnReplica("s1", ["s2", "s3"], seats, ttl),
      spawnReplica("s2", ["s1", "s3"], seats, ttl),
      spawnReplica("s3", ["s1", "s2"], seats, ttl),
    ])
    setInspectId("auto")
    refresh()
  }

  useEffect(() => {
    void bootCluster(PRESETS[0].seats, PRESETS[0].ttl)
    const poll = setInterval(refresh, 110)
    return () => {
      clearInterval(poll)
      void Promise.all([...nodesRef.current.values()].map((m) => m.server.stop()))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const getActiveLeader = (): ManagedReplica | undefined => {
    const leaders = [...nodesRef.current.values()].filter(
      (m) => !m.crashed && m.server.isRunning && m.server.node.role === "leader",
    )
    if (leaders.length === 0) return undefined
    return leaders.sort((a, b) => b.server.node.currentTerm - a.server.node.currentTerm)[0]
  }

  const proposeCmd = async (
    cmd: BoxOfficeCommand,
    targetOverride?: string,
  ): Promise<{ ok: boolean; index?: number; leaderId?: string; result?: BoxOfficeCommandResult; error?: string }> => {
    const target = targetOverride ? nodesRef.current.get(targetOverride) : getActiveLeader()
    if (!target || target.crashed) {
      return { ok: false, error: "No Raft leader available (electing or no quorum)" }
    }
    const res = await target.server.propose(JSON.stringify(cmd), 1200)
    refresh()
    if (!res.ok) {
      return { ok: false, leaderId: target.id, error: res.error ?? "Commit failed (no majority quorum)" }
    }
    return { ok: true, index: res.index, leaderId: target.id, result: res.result }
  }

  const switchPreset = async (idx: number) => {
    const p = PRESETS[idx]
    setPresetIdx(idx)
    setHoverHoldId(null)
    setPartySize((k) => Math.min(k, Math.min(5, p.seats)))
    const r = await proposeCmd({ op: "reset", numSeats: p.seats, holdTtl: p.ttl })
    if (r.ok) {
      appendLog([
        {
          at: 0,
          kind: "info",
          message: `[Raft #${r.index} via ${r.leaderId?.toUpperCase()}] Switched hall to ${p.label}.`,
        },
      ])
    } else {
      appendLog([{ at: 0, kind: "warn", message: `Reset rejected: ${r.error}` }])
    }
  }

  const onRequest = async (targetNode?: string) => {
    const r = await proposeCmd({ op: "requestHold", user, partySize }, targetNode)
    if (!r.ok || !r.result || r.result.op !== "requestHold") {
      appendLog([
        {
          at: snap.now,
          kind: "warn",
          message: `Booking rejected by ${targetNode?.toUpperCase() ?? "cluster"}: ${r.error}`,
        },
      ])
      return
    }
    const res = r.result.res
    const tag = `[Raft #${r.index} · ${r.leaderId?.toUpperCase()}]`
    if (res.kind === "held") {
      appendLog([
        {
          at: snap.now,
          kind: "ok",
          message: `${tag} ${user} held ${seatRange(res.hold.start, res.hold.partySize)} (hold #${res.hold.id}, expires t=${res.hold.expiresAt}).`,
        },
      ])
    } else if (res.kind === "waitlisted") {
      appendLog([
        {
          at: snap.now,
          kind: "info",
          message: `${tag} No contiguous block of ${partySize} free — ${user} joined FIFO waitlist.`,
        },
      ])
    } else {
      appendLog([{ at: snap.now, kind: "warn", message: `${tag} ${user} is already on the waitlist.` }])
    }
  }

  const onConfirm = async (hid: number) => {
    const r = await proposeCmd({ op: "confirmHold", holdId: hid })
    if (!r.ok || !r.result || r.result.op !== "confirmHold") {
      appendLog([{ at: snap.now, kind: "warn", message: `Confirm failed: ${r.error}` }])
      return
    }
    const res = r.result.res
    const tag = `[Raft #${r.index} · ${r.leaderId?.toUpperCase()}]`
    if (res.kind === "confirmed") {
      appendLog([
        {
          at: snap.now,
          kind: "ok",
          message: `${tag} ${res.hold.user} confirmed hold #${hid} (${seatRange(res.hold.start, res.hold.partySize)}).`,
        },
      ])
    } else if (res.kind === "alreadyConfirmed") {
      appendLog([
        {
          at: snap.now,
          kind: "info",
          message: `${tag} Idempotent retry: hold #${hid} (${res.hold.user}) already confirmed.`,
        },
      ])
    } else if (res.kind === "expiredOnConfirm") {
      const evs: BoxOfficeEvent[] = [
        {
          at: snap.now,
          kind: "warn",
          message: `${tag} Checkout lost race to expiry! Hold #${hid} expired at t=${res.hold.expiresAt}; seats released.`,
        },
      ]
      for (const p of res.promoted) {
        evs.push({
          at: snap.now,
          kind: "promote",
          message: `Waitlist promoted ${p.user} → hold #${p.id} (${seatRange(p.start, p.partySize)}).`,
        })
      }
      appendLog(evs)
    } else {
      appendLog([{ at: snap.now, kind: "warn", message: `${tag} Hold #${hid} rejected (${res.reason}).` }])
    }
  }

  const onCancel = async (hid: number) => {
    const r = await proposeCmd({ op: "cancelHold", holdId: hid })
    if (!r.ok || !r.result || r.result.op !== "cancelHold") {
      appendLog([{ at: snap.now, kind: "warn", message: `Cancel failed: ${r.error}` }])
      return
    }
    const res = r.result.res
    if (res.kind === "cancelled") {
      const evs: BoxOfficeEvent[] = [
        {
          at: snap.now,
          kind: "info",
          message: `[Raft #${r.index} · ${r.leaderId?.toUpperCase()}] Cancelled hold #${hid} (${res.hold.user}).`,
        },
      ]
      for (const p of res.promoted) {
        evs.push({
          at: snap.now,
          kind: "promote",
          message: `Cascading promotion: ${p.user} → hold #${p.id} (${seatRange(p.start, p.partySize)}).`,
        })
      }
      appendLog(evs)
    }
  }

  const onTick = async () => {
    const r = await proposeCmd({ op: "tick" })
    if (r.ok && r.result && r.result.op === "tick") {
      appendLog([
        {
          at: r.result.now,
          kind: "info",
          message: `[Raft #${r.index}] Clock advanced to t=${r.result.now} across all replicas.`,
        },
      ])
    } else {
      appendLog([{ at: snap.now, kind: "warn", message: `Tick failed: ${r.error}` }])
    }
  }

  const onSweep = async () => {
    const r = await proposeCmd({ op: "sweepExpired" })
    if (!r.ok || !r.result || r.result.op !== "sweepExpired") {
      appendLog([{ at: snap.now, kind: "warn", message: `Sweep failed: ${r.error}` }])
      return
    }
    const { expiredIds, promoted } = r.result
    if (expiredIds.length === 0) {
      appendLog([{ at: snap.now, kind: "info", message: `[Raft #${r.index}] Sweeper ran — no expired holds.` }])
      return
    }
    const evs: BoxOfficeEvent[] = [
      { at: snap.now, kind: "warn", message: `[Raft #${r.index}] Sweeper expired ${expiredIds.map((x) => `#${x}`).join(", ")}.` },
    ]
    for (const p of promoted) {
      evs.push({
        at: snap.now,
        kind: "promote",
        message: `Waitlist promoted ${p.user} → hold #${p.id} (${seatRange(p.start, p.partySize)}).`,
      })
    }
    appendLog(evs)
  }

  const onLeaveWaitlist = async (u: string) => {
    const r = await proposeCmd({ op: "leaveWaitlist", user: u })
    if (r.ok) {
      appendLog([{ at: snap.now, kind: "info", message: `[Raft #${r.index}] ${u} left the waitlist.` }])
    }
  }

  const loadExpiryRaceDemo = async () => {
    setPresetIdx(0)
    const cmds: BoxOfficeCommand[] = [
      { op: "reset", numSeats: 5, holdTtl: 2 },
      { op: "requestHold", user: "alice", partySize: 3 },
      { op: "requestHold", user: "bob", partySize: 2 },
      { op: "requestHold", user: "carol", partySize: 3 },
      { op: "confirmHold", holdId: 2 },
      { op: "tick" },
      { op: "tick" },
    ]
    for (const c of cmds) {
      const r = await proposeCmd(c)
      if (!r.ok) {
        appendLog([{ at: snap.now, kind: "warn", message: `Demo setup halted: ${r.error}` }])
        return
      }
    }
    appendLog([
      {
        at: 2,
        kind: "warn",
        message:
          "Replicated Expiry Race ready (7 Raft commits, triggering §7 snapshot)! Try killing the leader NOW, then click 'Confirm' on hold #1 — the new leader still enforces expiry & promotes Carol!",
      },
    ])
  }

  const loadCascadeDemo = async () => {
    setPresetIdx(0)
    const cmds: BoxOfficeCommand[] = [
      { op: "reset", numSeats: 5, holdTtl: 2 },
      { op: "requestHold", user: "alice", partySize: 3 },
      { op: "confirmHold", holdId: 1 },
      { op: "requestHold", user: "bob", partySize: 2 },
      { op: "confirmHold", holdId: 2 },
      { op: "requestHold", user: "carol", partySize: 2 },
      { op: "requestHold", user: "dana", partySize: 1 },
    ]
    for (const c of cmds) {
      const r = await proposeCmd(c)
      if (!r.ok) {
        appendLog([{ at: snap.now, kind: "warn", message: `Demo setup halted: ${r.error}` }])
        return
      }
    }
    appendLog([
      {
        at: 0,
        kind: "promote",
        message:
          "Replicated Cascade ready! Hall is 5/5 confirmed across all Raft replicas; Carol (2) and Dana (1) wait. Cancel Alice's hold #1 (even after crashing a node!) to watch BOTH promote in FIFO order.",
      },
    ])
  }

  const toggleCrash = async (id: string) => {
    const m = nodesRef.current.get(id)
    if (!m) return
    if (!m.crashed) {
      m.crashed = true
      await m.server.stop()
      appendLog([
        {
          at: snap.now,
          kind: "warn",
          message: `CRASHED ${id.toUpperCase()} — surviving majority will auto-elect a leader and keep booking seats!`,
        },
      ])
    } else {
      const peers = [...nodesRef.current.keys()].filter((p) => p !== id)
      const p = PRESETS[presetIdx]
      await spawnReplica(id, peers, p.seats, p.ttl, m.storage)
      appendLog([
        {
          at: snap.now,
          kind: "ok",
          message: `RESTARTED ${id.toUpperCase()} from persisted Raft WAL — catching up to committed hall state!`,
        },
      ])
    }
    refresh()
  }

  const toggleIsolate = (id: string) => {
    const net = netRef.current
    if (!net) return
    if (net.isIsolated(id)) {
      net.rejoin(id)
      appendLog([{ at: snap.now, kind: "ok", message: `HEALED partition for ${id.toUpperCase()}.` }])
    } else {
      net.isolate(id)
      appendLog([
        {
          at: snap.now,
          kind: "warn",
          message: `ISOLATED ${id.toUpperCase()} — click "Book on ${id.toUpperCase()}" to see a minority leader refuse to oversell seats!`,
        },
      ])
    }
    refresh()
  }

  const swapNodeToS4 = async () => {
    const leader = getActiveLeader()
    if (!leader) {
      appendLog([{ at: snap.now, kind: "warn", message: "No leader elected to run §6 reconfiguration." }])
      return
    }
    if (!nodesRef.current.has("s4")) {
      const p = PRESETS[presetIdx]
      await spawnReplica("s4", ["s1", "s2", "s3"], p.seats, p.ttl)
      appendLog([
        {
          at: snap.now,
          kind: "info",
          message: "Spawned brand-new empty node S4 — initiating Raft §6 Joint Consensus {s1,s2,s3} → {s2,s3,s4}...",
        },
      ])
    }
    const res = await leader.server.proposeConfigChange(["s2", "s3", "s4"])
    if (res.ok) {
      appendLog([
        {
          at: snap.now,
          kind: "promote",
          message: `§6 Joint Consensus committed on ${leader.id.toUpperCase()}! S4 catches up via InstallSnapshot + AppendEntries and replaces S1 with zero downtime.`,
        },
      ])
    } else {
      appendLog([{ at: snap.now, kind: "warn", message: `Reconfigure rejected: ${res.reason}` }])
    }
    refresh()
  }

  // Pick which replica's BoxOfficeSnapshot to display in the hall view
  const leaderView = replicas.find((r) => !r.crashed && r.role === "leader")
  const activeView =
    (inspectId !== "auto" ? replicas.find((r) => r.id === inspectId) : undefined) ??
    leaderView ??
    replicas.find((r) => !r.crashed) ??
    replicas[0]

  const snap: BoxOfficeSnapshot = activeView?.snapshot ?? {
    numSeats: 5,
    holdTtl: 2,
    now: 0,
    seats: [],
    holds: {},
    waitlist: [],
    nextHoldId: 1,
    freeCount: 5,
    heldCount: 0,
    confirmedCount: 0,
  }

  const liveOnline = replicas.filter((r) => !r.crashed && !r.isolated)
  const canonicalSnap = liveOnline.length > 0 ? JSON.stringify(liveOnline[0].snapshot) : ""
  const allConverged = liveOnline.every((r) => JSON.stringify(r.snapshot) === canonicalSnap)

  const holdsList: Hold[] = Object.values(snap.holds).sort((a, b) => b.id - a.id)
  const unsweptCount = holdsList.filter((h) => h.status === "active" && snap.now >= h.expiresAt).length
  const conserved = snap.freeCount + snap.heldCount + snap.confirmedCount === snap.numSeats
  const noWasted = unsweptCount > 0 || pickNextWaitlisted(snap.seats, snap.waitlist) === -1

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-group">
          <span className="brand">quintet × raft</span>
          <span className="subtitle">
            replicated verified box office · <strong>148 Dafny VCs</strong> (41 Quintet + 107 Raft) ·{" "}
            <a href="https://quint-lang.org" target="_blank" rel="noreferrer">
              Quint
            </a>{" "}
            +{" "}
            <a href="https://github.com/midspiral/LemmaScript" target="_blank" rel="noreferrer">
              LemmaScript
            </a>
          </span>
        </div>
        <div className="preset-bar">
          {PRESETS.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className={presetIdx === i ? "pill active" : "pill"}
              onClick={() => void switchPreset(i)}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            className="pill"
            onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            aria-label="Toggle color theme"
          >
            {theme === "light" ? "Dark" : "Light"}
          </button>
        </div>
      </header>

      <section className="card raft-strip">
        <div className="raft-strip-head">
          <div>
            <strong>Replicated Raft Cluster</strong>{" "}
            <span className="raft-meta">
              Leader: <strong>{leaderView ? leaderView.id.toUpperCase() : "electing…"}</strong> · RPCs:{" "}
              <strong>{rpcStats.total}</strong> · §7 Snapshots: <strong>{rpcStats.snapshots}</strong> · Dropped:{" "}
              <strong>{rpcStats.dropped}</strong> ·{" "}
              <span className={allConverged ? "badge ok" : "badge err"}>
                {allConverged ? "✓ Online replicas identical" : "Replicating…"}
              </span>
            </span>
          </div>
          <div className="raft-strip-actions">
            <button type="button" className="btn-sm" onClick={() => void swapNodeToS4()}>
              §6 Swap → &#123;S2,S3,S4&#125;
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                netRef.current?.heal()
                refresh()
              }}
            >
              Heal Partitions
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => void bootCluster(PRESETS[presetIdx].seats, PRESETS[presetIdx].ttl)}
            >
              Reset Cluster
            </button>
          </div>
        </div>

        <div className="raft-nodes-grid">
          {replicas.map((r) => {
            const isInspected = activeView?.id === r.id
            return (
              <div
                key={r.id}
                className={`raft-node-tile ${r.crashed ? "crashed" : r.role} ${r.isolated ? "isolated" : ""} ${isInspected ? "inspected" : ""}`}
              >
                <div className="raft-node-row">
                  <button
                    type="button"
                    className="raft-node-title"
                    onClick={() => setInspectId(r.id)}
                    title="Inspect this replica's hall view"
                  >
                    <strong>{r.id.toUpperCase()}</strong>
                    <span className={`raft-role ${r.crashed ? "crashed" : r.role}`}>
                      {r.crashed ? "crashed" : r.role}
                    </span>
                    {r.isolated && <span className="raft-role isolated">partitioned</span>}
                    {r.inJoint && <span className="raft-role candidate">joint</span>}
                  </button>
                  <span className="raft-nums">
                    t{r.term} · c#{r.commitIndex} · snap#{r.snapshotIndex}
                  </span>
                </div>
                <div className="raft-node-sub">
                  <span>
                    seats: {r.snapshot.freeCount}f / {r.snapshot.heldCount}h / {r.snapshot.confirmedCount}c
                  </span>
                  <span>cfg: {r.configText}</span>
                </div>
                <div className="raft-node-btns">
                  <button type="button" className="btn-xs" onClick={() => void toggleCrash(r.id)}>
                    {r.crashed ? "Restart WAL" : "Kill"}
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={r.crashed}
                    onClick={() => toggleIsolate(r.id)}
                  >
                    {r.isolated ? "Rejoin" : "Isolate"}
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={r.crashed}
                    onClick={() => void onRequest(r.id)}
                  >
                    Book on {r.id.toUpperCase()}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </section>

      <section className="status-strip">
        <div className="metric">
          <span className="label">
            Clock (Viewing {activeView ? activeView.id.toUpperCase() : "—"})
          </span>
          <strong className="clock-val">t = {snap.now}</strong>
          <div className="clock-btns">
            <button type="button" className="btn-sm" onClick={() => void onTick()}>
              Tick +1
            </button>
            <button
              type="button"
              className={unsweptCount > 0 ? "btn-sm warn" : "btn-sm"}
              onClick={() => void onSweep()}
            >
              Sweep Expired{unsweptCount > 0 ? ` (${unsweptCount})` : ""}
            </button>
          </div>
        </div>

        <div className="metric">
          <span className="label">Conservation (LemmaScript)</span>
          <span className="formula">
            <span className="dot free" /> {snap.freeCount} free + <span className="dot held" /> {snap.heldCount} held +{" "}
            <span className="dot conf" /> {snap.confirmedCount} confirmed = <strong>{snap.numSeats}</strong>{" "}
            <span className={conserved ? "badge ok" : "badge err"}>{conserved ? "✓" : "✗"}</span>
          </span>
        </div>

        <div className="metric">
          <span className="label">Protocol (Quint)</span>
          <span className="formula">
            {noWasted ? (
              <span className="badge ok">✓ No wasted capacity</span>
            ) : (
              <span className="badge err">✗ Eligible waiter blocked</span>
            )}
          </span>
        </div>

        <div className="demo-btns">
          <button type="button" className="btn-ghost" onClick={() => void loadExpiryRaceDemo()}>
            Demo: Expiry Race
          </button>
          <button type="button" className="btn-ghost" onClick={() => void loadCascadeDemo()}>
            Demo: Cascading Waitlist
          </button>
        </div>
      </section>

      <main className="layout">
        <section className="card hall-card">
          <div className="stage">STAGE</div>
          <div className="seat-grid">
            {snap.seats.map((seat, idx) => {
              const hid = seat.tag === "free" ? null : seat.holdId
              const hold = hid !== null ? snap.holds[hid] : null
              const isPastDue = hold?.status === "active" && snap.now >= hold.expiresAt
              const highlighted = hid !== null && hoverHoldId === hid
              const accent = hold ? USER_COLORS[hold.user] ?? "#64748b" : undefined

              return (
                <div
                  key={idx}
                  className={`seat ${seat.tag} ${isPastDue ? "past-due" : ""} ${highlighted ? "hl" : ""}`}
                  style={accent ? { borderColor: accent } : undefined}
                  onMouseEnter={() => setHoverHoldId(hid)}
                  onMouseLeave={() => setHoverHoldId(null)}
                >
                  <span className="seat-num">#{idx + 1}</span>
                  {seat.tag === "free" ? (
                    <span className="seat-state">Free</span>
                  ) : (
                    <>
                      <span className="seat-user" style={{ color: accent }}>
                        {hold?.user}
                      </span>
                      <span className="seat-sub">
                        {seat.tag === "confirmed"
                          ? `✓ #${hid}`
                          : isPastDue
                            ? `EXPIRED`
                            : `ttl ${hold!.expiresAt - snap.now}`}
                      </span>
                    </>
                  )}
                </div>
              )
            })}
          </div>

          <div className="request-bar">
            <div className="field">
              <span>Shopper</span>
              <div className="chips">
                {SHOPPERS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={user === s ? "chip active" : "chip"}
                    style={user === s ? { background: USER_COLORS[s], borderColor: USER_COLORS[s] } : undefined}
                    onClick={() => setUser(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <span>Contiguous party size</span>
              <div className="chips">
                {[1, 2, 3, 4, 5].map((k) => (
                  <button
                    key={k}
                    type="button"
                    disabled={k > snap.numSeats}
                    className={partySize === k ? "chip active" : "chip"}
                    onClick={() => setPartySize(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>

            <button type="button" className="primary" onClick={() => void onRequest()}>
              Propose {partySize} {partySize === 1 ? "seat" : "seats"} as {user} via Raft
            </button>
          </div>
        </section>

        <section className="side-col">
          <div className="card">
            <h2>Holds &amp; Bookings ({holdsList.length})</h2>
            {holdsList.length === 0 ? (
              <p className="empty">No holds yet. Propose seats through Raft on the left.</p>
            ) : (
              <ul className="hold-list">
                {holdsList.map((h) => {
                  const pastDue = h.status === "active" && snap.now >= h.expiresAt
                  return (
                    <li
                      key={h.id}
                      className={`hold-row ${h.status} ${pastDue ? "past-due" : ""}`}
                      onMouseEnter={() => setHoverHoldId(h.id)}
                      onMouseLeave={() => setHoverHoldId(null)}
                    >
                      <div className="hold-meta">
                        <span className="user-pill" style={{ background: USER_COLORS[h.user] ?? "#64748b" }}>
                          {h.user}
                        </span>
                        <strong>#{h.id}</strong>
                        <span>{seatRange(h.start, h.partySize)}</span>
                        <span className={`status-tag ${pastDue ? "past-due" : h.status}`}>
                          {pastDue ? "active (past deadline!)" : h.status}
                        </span>
                      </div>
                      <div className="hold-actions">
                        {h.status === "active" && (
                          <>
                            <button type="button" className="btn-xs ok" onClick={() => void onConfirm(h.id)}>
                              Confirm
                            </button>
                            <button type="button" className="btn-xs" onClick={() => void onCancel(h.id)}>
                              Cancel
                            </button>
                          </>
                        )}
                        {h.status === "confirmed" && (
                          <>
                            <button type="button" className="btn-xs" onClick={() => void onConfirm(h.id)}>
                              Retry Confirm
                            </button>
                            <button type="button" className="btn-xs" onClick={() => void onCancel(h.id)}>
                              Cancel
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="card">
            <h2>FIFO Waitlist ({snap.waitlist.length})</h2>
            {snap.waitlist.length === 0 ? (
              <p className="empty">Waitlist is empty.</p>
            ) : (
              <ol className="waitlist">
                {snap.waitlist.map((w, i) => (
                  <li key={w.user} className="wait-row">
                    <span>
                      <strong>#{i + 1}</strong>{" "}
                      <span className="user-pill" style={{ background: USER_COLORS[w.user] ?? "#64748b" }}>
                        {w.user}
                      </span>{" "}
                      wants {w.partySize} contiguous {w.partySize === 1 ? "seat" : "seats"}
                    </span>
                    <button type="button" className="btn-xs" onClick={() => void onLeaveWaitlist(w.user)}>
                      Leave
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="card">
            <h2>Replicated Event &amp; Raft Log</h2>
            <ul className="trace-log">
              {log.map((ev, i) => (
                <li key={i} className={`log-item ${ev.kind}`}>
                  <span className="log-t">t={ev.at}</span>
                  <span>{ev.message}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>
    </div>
  )
}
