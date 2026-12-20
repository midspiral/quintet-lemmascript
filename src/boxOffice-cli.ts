/**
 * Runnable Multi-Process Raft-Replicated Quintet Box Office Node.
 *
 * Example (3 terminals):
 *   npx tsx src/boxOffice-cli.ts --id=s1 --port=7001 --client-port=8001 --peers=s2=http://127.0.0.1:7002,s3=http://127.0.0.1:7003 --data=.data/s1.raft.json
 *   npx tsx src/boxOffice-cli.ts --id=s2 --port=7002 --client-port=8002 --peers=s1=http://127.0.0.1:7001,s3=http://127.0.0.1:7003 --data=.data/s2.raft.json
 *   npx tsx src/boxOffice-cli.ts --id=s3 --port=7003 --client-port=8003 --peers=s1=http://127.0.0.1:7001,s2=http://127.0.0.1:7002 --data=.data/s3.raft.json
 *
 * Client HTTP endpoints:
 *   GET  /status               -> Raft node role, term, commitIndex, snapshotIndex, config
 *   GET  /snapshot             -> local BoxOfficeSnapshot (seats, holds, waitlist, counts)
 *   POST /cmd                  -> JSON BoxOfficeCommand (proposes through Raft; 409 if not leader)
 *   POST /cluster/peers        -> JSON { "urls": { "s4": "http://..." } }
 *   POST /cluster/reconfigure  -> JSON { "members": ["s2","s3","s4"], "urls": { "s4": "http://..." } }
 */

import http from "node:http"
import { FileStorage, HttpTransport, RaftServer } from "raft-lemmascript"
import {
  BoxOfficeStateMachine,
  type BoxOfficeCommand,
  type BoxOfficeCommandResult,
} from "./boxOfficeStateMachine"

function flag(name: string, fallback?: string): string {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  if (hit) return hit.slice(prefix.length)
  if (fallback !== undefined) return fallback
  throw new Error(`Missing required flag --${name}=...`)
}

function parsePeers(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const eq = part.indexOf("=")
    if (eq <= 0) throw new Error(`Invalid peer entry '${part}' (expected id=url)`)
    out[part.slice(0, eq)] = part.slice(eq + 1)
  }
  return out
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}

async function main() {
  const id = flag("id")
  const port = Number(flag("port"))
  const clientPort = Number(flag("client-port", String(port + 1000)))
  const dataFile = flag("data", `.data/${id}.raft.json`)
  const snapshotThreshold = Number(flag("snapshot-threshold", "20"))
  const numSeats = Number(flag("seats", "5"))
  const holdTtl = Number(flag("ttl", "2"))
  const peers = parsePeers(flag("peers", ""))

  const boxOffice = new BoxOfficeStateMachine(numSeats, holdTtl)
  const storage = new FileStorage(dataFile)
  const transport = new HttpTransport({ id, port, peers })
  const raft = new RaftServer<BoxOfficeCommandResult>({
    id,
    peers: Object.keys(peers),
    storage,
    transport,
    stateMachine: boxOffice,
    tickIntervalMs: 50,
    electionTimeoutMin: 6,
    electionTimeoutMax: 12,
    heartbeatInterval: 2,
    snapshotThreshold,
  })

  await raft.start()

  const clientServer = http.createServer(async (req, res) => {
    const url = req.url || "/"

    if (req.method === "GET" && url === "/status") {
      const n = raft.node
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: n.id,
          role: n.role,
          term: n.currentTerm,
          leaderId: n.leaderId,
          commitIndex: n.commitIndex,
          lastApplied: n.lastApplied,
          snapshotIndex: n.snapshotIndex,
          logLength: n.log.length,
          config: n.config,
        }),
      )
      return
    }

    if (req.method === "GET" && url === "/snapshot") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(boxOffice.getSnapshot()))
      return
    }

    if (req.method === "POST" && url === "/cmd") {
      const body = await readBody(req)
      const cmd = JSON.parse(body) as BoxOfficeCommand
      const prop = await raft.propose(JSON.stringify(cmd))
      res.writeHead(prop.ok ? 200 : 409, { "content-type": "application/json" })
      res.end(JSON.stringify(prop))
      return
    }

    if (req.method === "POST" && url === "/cluster/peers") {
      const parsed = JSON.parse(await readBody(req)) as { urls?: Record<string, string> }
      for (const [peerId, peerUrl] of Object.entries(parsed.urls ?? {})) {
        transport.setPeerAddress(peerId, peerUrl)
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
      return
    }

    if (req.method === "POST" && url === "/cluster/reconfigure") {
      const parsed = JSON.parse(await readBody(req)) as {
        members: string[]
        urls?: Record<string, string>
      }
      for (const [peerId, peerUrl] of Object.entries(parsed.urls ?? {})) {
        transport.setPeerAddress(peerId, peerUrl)
      }
      const cfg = await raft.proposeConfigChange(parsed.members)
      res.writeHead(cfg.ok ? 200 : 409, { "content-type": "application/json" })
      res.end(JSON.stringify(cfg))
      return
    }

    res.writeHead(404)
    res.end()
  })

  clientServer.listen(clientPort, "127.0.0.1", () => {
    console.log(
      `[quintet-raft:${id}] RPC=${transport.address}  Client=http://127.0.0.1:${clientPort}  WAL=${dataFile}`,
    )
  })

  const shutdown = async () => {
    clientServer.close()
    await raft.stop()
    process.exit(0)
  }
  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

void main()
