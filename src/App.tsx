import { useEffect, useRef, useState } from "react"
import { BoxOffice, type BoxOfficeEvent, type BoxOfficeSnapshot, type Hold } from "./boxOffice"
import { pickNextWaitlisted } from "./allocator"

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

function seatRange(start: number, size: number): string {
  return size === 1 ? `seat #${start + 1}` : `seats #${start + 1}–#${start + size}`
}

export default function App() {
  const [theme, setTheme] = useState<"light" | "dark">("light")
  const [presetIdx, setPresetIdx] = useState(0)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  const officeRef = useRef<BoxOffice>(new BoxOffice(PRESETS[0].seats, PRESETS[0].ttl))
  const [snap, setSnap] = useState<BoxOfficeSnapshot>(() => officeRef.current.getSnapshot())
  const [user, setUser] = useState<string>("alice")
  const [partySize, setPartySize] = useState<number>(2)
  const [hoverHoldId, setHoverHoldId] = useState<number | null>(null)
  const [log, setLog] = useState<BoxOfficeEvent[]>([
    { at: 0, kind: "info", message: "Box office open. Request contiguous seats or try a race scenario." },
  ])

  const sync = (entries: BoxOfficeEvent[] = []) => {
    const next = officeRef.current.getSnapshot()
    setSnap(next)
    if (entries.length > 0) {
      setLog((prev) => [...entries.reverse(), ...prev].slice(0, 30))
    }
  }

  const switchPreset = (idx: number) => {
    const p = PRESETS[idx]
    setPresetIdx(idx)
    officeRef.current = new BoxOffice(p.seats, p.ttl)
    setHoverHoldId(null)
    setPartySize((k) => Math.min(k, Math.min(5, p.seats)))
    setSnap(officeRef.current.getSnapshot())
    setLog([{ at: 0, kind: "info", message: `Switched to ${p.label}.` }])
  }

  const onRequest = () => {
    const bo = officeRef.current
    const t = bo.getSnapshot().now
    const res = bo.requestHold(user, partySize)
    if (res.kind === "held") {
      sync([
        {
          at: t,
          kind: "ok",
          message: `${user} held ${seatRange(res.hold.start, res.hold.partySize)} (hold #${res.hold.id}, expires t=${res.hold.expiresAt}).`,
        },
      ])
    } else if (res.kind === "waitlisted") {
      sync([
        {
          at: t,
          kind: "info",
          message: `No contiguous block of ${partySize} free — ${user} joined the FIFO waitlist.`,
        },
      ])
    } else {
      sync([{ at: t, kind: "warn", message: `${user} is already on the waitlist.` }])
    }
  }

  const onConfirm = (hid: number) => {
    const bo = officeRef.current
    const t = bo.getSnapshot().now
    const res = bo.confirmHold(hid)
    if (res.kind === "confirmed") {
      sync([
        {
          at: t,
          kind: "ok",
          message: `${res.hold.user} confirmed hold #${hid} (${seatRange(res.hold.start, res.hold.partySize)}).`,
        },
      ])
    } else if (res.kind === "alreadyConfirmed") {
      sync([
        {
          at: t,
          kind: "info",
          message: `Idempotent retry: hold #${hid} (${res.hold.user}) was already confirmed — no duplicate charge or seats.`,
        },
      ])
    } else if (res.kind === "expiredOnConfirm") {
      const evs: BoxOfficeEvent[] = [
        {
          at: t,
          kind: "warn",
          message: `Checkout lost race to expiry! Hold #${hid} (${res.hold.user}) expired at t=${res.hold.expiresAt}; seats released.`,
        },
      ]
      for (const p of res.promoted) {
        evs.push({
          at: t,
          kind: "promote",
          message: `Waitlist promoted ${p.user} → hold #${p.id} (${seatRange(p.start, p.partySize)}, expires t=${p.expiresAt}).`,
        })
      }
      sync(evs)
    } else {
      sync([{ at: t, kind: "warn", message: `Hold #${hid} cannot be confirmed (${res.reason}).` }])
    }
  }

  const onCancel = (hid: number) => {
    const bo = officeRef.current
    const t = bo.getSnapshot().now
    const res = bo.cancelHold(hid)
    if (res.kind === "cancelled") {
      const evs: BoxOfficeEvent[] = [
        {
          at: t,
          kind: "info",
          message: `Cancelled hold #${hid} (${res.hold.user}, ${seatRange(res.hold.start, res.hold.partySize)}).`,
        },
      ]
      for (const p of res.promoted) {
        evs.push({
          at: t,
          kind: "promote",
          message: `Cascading promotion: ${p.user} → hold #${p.id} (${seatRange(p.start, p.partySize)}, expires t=${p.expiresAt}).`,
        })
      }
      sync(evs)
    }
  }

  const onTick = () => {
    const nextNow = officeRef.current.tick()
    sync([{ at: nextNow, kind: "info", message: `Clock advanced to t=${nextNow} (sweeper has not run yet).` }])
  }

  const onSweep = () => {
    const bo = officeRef.current
    const t = bo.getSnapshot().now
    const { expiredIds, promoted } = bo.sweepExpired()
    if (expiredIds.length === 0) {
      sync([{ at: t, kind: "info", message: "Sweeper ran — no expired active holds." }])
      return
    }
    const evs: BoxOfficeEvent[] = [
      { at: t, kind: "warn", message: `Sweeper expired hold(s) ${expiredIds.map((x) => `#${x}`).join(", ")}.` },
    ]
    for (const p of promoted) {
      evs.push({
        at: t,
        kind: "promote",
        message: `Waitlist promoted ${p.user} → hold #${p.id} (${seatRange(p.start, p.partySize)}, expires t=${p.expiresAt}).`,
      })
    }
    sync(evs)
  }

  const onLeaveWaitlist = (u: string) => {
    const t = officeRef.current.getSnapshot().now
    officeRef.current.leaveWaitlist(u)
    sync([{ at: t, kind: "info", message: `${u} left the waitlist.` }])
  }

  // One-click demo: sets up the exact checkout-vs-expiry race on the 5-seat Quintet row!
  const loadExpiryRaceDemo = () => {
    setPresetIdx(0)
    const bo = new BoxOffice(5, 2)
    bo.requestHold("alice", 3) // #1 [0,1,2] expires t=2
    bo.requestHold("bob", 2) // #2 [3,4] expires t=2
    bo.requestHold("carol", 3) // waitlisted
    bo.confirmHold(2) // bob confirms
    bo.tick()
    bo.tick() // now=2: alice's hold is past deadline, unswept!
    officeRef.current = bo
    setSnap(bo.getSnapshot())
    setLog([
      {
        at: 2,
        kind: "warn",
        message:
          "Race setup ready! Alice's hold #1 expired at t=2 (unswept) while Carol waits for 3 seats. Click 'Confirm' on hold #1 to watch checkout lose the race & auto-promote Carol!",
      },
    ])
  }

  // One-click demo: cancelling a 3-seat confirmed booking cascades into 2 waitlist promotions!
  const loadCascadeDemo = () => {
    setPresetIdx(0)
    const bo = new BoxOffice(5, 2)
    bo.requestHold("alice", 3) // #1
    bo.confirmHold(1)
    bo.requestHold("bob", 2) // #2
    bo.confirmHold(2)
    bo.requestHold("carol", 2) // waitlisted #1
    bo.requestHold("dana", 1) // waitlisted #2
    officeRef.current = bo
    setSnap(bo.getSnapshot())
    setLog([
      {
        at: 0,
        kind: "promote",
        message:
          "Cascade setup ready! Hall is 5/5 confirmed; Carol (2) and Dana (1) are waitlisted. Cancel Alice's hold #1 to watch BOTH Carol and Dana get promoted in FIFO order!",
      },
    ])
  }

  const holdsList: Hold[] = Object.values(snap.holds).sort((a, b) => b.id - a.id)
  const unsweptCount = holdsList.filter((h) => h.status === "active" && snap.now >= h.expiresAt).length
  const conserved = snap.freeCount + snap.heldCount + snap.confirmedCount === snap.numSeats
  const noWasted = unsweptCount > 0 || pickNextWaitlisted(snap.seats, snap.waitlist) === -1

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand-group">
          <span className="brand">quintet</span>
          <span className="subtitle">
            timed seat holds &amp; FIFO waitlist ·{" "}
            <a href="https://quint-lang.org" target="_blank" rel="noreferrer">
              Quint
            </a>{" "}
            +{" "}
            <a href="https://github.com/midspiral/LemmaScript" target="_blank" rel="noreferrer">
              LemmaScript
            </a>{" "}
            ·{" "}
            <a href="https://github.com/midspiral/quintet-lemmascript/blob/main/BLOG.md" target="_blank" rel="noreferrer">
              blog
            </a>{" "}
            ·{" "}
            <a href="https://github.com/midspiral/quintet-lemmascript" target="_blank" rel="noreferrer">
              source
            </a>
          </span>
        </div>
        <div className="preset-bar">
          {PRESETS.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className={presetIdx === i ? "pill active" : "pill"}
              onClick={() => switchPreset(i)}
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

      <section className="status-strip">
        <div className="metric">
          <span className="label">Clock</span>
          <strong className="clock-val">t = {snap.now}</strong>
          <div className="clock-btns">
            <button type="button" className="btn-sm" onClick={onTick}>
              Tick +1
            </button>
            <button type="button" className={unsweptCount > 0 ? "btn-sm warn" : "btn-sm"} onClick={onSweep}>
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
          <button type="button" className="btn-ghost" onClick={loadExpiryRaceDemo}>
            Demo: Expiry Race
          </button>
          <button type="button" className="btn-ghost" onClick={loadCascadeDemo}>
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

            <button type="button" className="primary" onClick={onRequest}>
              Request {partySize} {partySize === 1 ? "seat" : "seats"} as {user}
            </button>
          </div>
        </section>

        <section className="side-col">
          <div className="card">
            <h2>Holds &amp; Bookings ({holdsList.length})</h2>
            {holdsList.length === 0 ? (
              <p className="empty">No holds yet. Request seats on the left.</p>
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
                            <button type="button" className="btn-xs ok" onClick={() => onConfirm(h.id)}>
                              Confirm
                            </button>
                            <button type="button" className="btn-xs" onClick={() => onCancel(h.id)}>
                              Cancel
                            </button>
                          </>
                        )}
                        {h.status === "confirmed" && (
                          <>
                            <button type="button" className="btn-xs" onClick={() => onConfirm(h.id)}>
                              Retry Confirm
                            </button>
                            <button type="button" className="btn-xs" onClick={() => onCancel(h.id)}>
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
                    <button type="button" className="btn-xs" onClick={() => onLeaveWaitlist(w.user)}>
                      Leave
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="card">
            <h2>Protocol Trace Log</h2>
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
