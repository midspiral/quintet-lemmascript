// Minimal, zero-dependency TypeScript/ESM quint-connect runner modeled on
// https://github.com/quint-co/quint-connect.
//
// Runs `quint run --mbt --out-itf=...`, decodes ITF traces, replays every
// action against a TypeScript Driver, and asserts step-by-step state equality.

import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function decodeITF(v) {
  if (v === null || typeof v !== "object") return v
  if (Array.isArray(v)) return v.map(decodeITF)
  if ("#bigint" in v) return Number(v["#bigint"])
  if ("#tup" in v) return v["#tup"].map(decodeITF)
  if ("#set" in v) return v["#set"].map(decodeITF)
  if ("#map" in v) {
    const out = {}
    for (const [k, val] of v["#map"]) {
      out[String(decodeITF(k))] = decodeITF(val)
    }
    return out
  }
  const out = {}
  for (const [k, val] of Object.entries(v)) {
    out[k] = decodeITF(val)
  }
  return out
}

export function decodeNondetPicks(rawPicks) {
  const out = {}
  if (!rawPicks || typeof rawPicks !== "object") return out
  for (const [k, v] of Object.entries(rawPicks)) {
    if (v && typeof v === "object" && v.tag === "Some") {
      out[k] = decodeITF(v.value)
    } else if (v && typeof v === "object" && v.tag === "None") {
      out[k] = undefined
    } else {
      out[k] = decodeITF(v)
    }
  }
  return out
}

export function generateTraces({
  spec,
  nTraces = 40,
  maxSteps = 30,
  seed = "0x42",
  backend = "typescript",
  invariant = undefined,
}) {
  const dir = mkdtempSync(join(tmpdir(), "quintet-mbt-"))
  try {
    const outPattern = join(dir, "trace_{seq}.itf.json")
    const args = [
      "run",
      spec,
      "--backend",
      backend,
      "--mbt",
      "--n-traces",
      String(nTraces),
      "--max-samples",
      String(nTraces),
      "--max-steps",
      String(maxSteps),
      "--seed",
      String(seed),
      "--out-itf",
      outPattern,
      "--verbosity",
      "0",
    ]
    if (invariant) args.push("--invariant", invariant)
    execFileSync("quint", args, { stdio: "pipe" })
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".itf.json"))
      .sort()
    return files.map((f) => ({
      name: f,
      trace: JSON.parse(readFileSync(join(dir, f), "utf8")),
    }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function runQuintMBT({
  spec,
  nTraces = 40,
  maxSteps = 30,
  seed = "0x42",
  backend = "typescript",
  invariant = undefined,
  createDriver,
  extractSpecState,
}) {
  const traces = generateTraces({ spec, nTraces, maxSteps, seed, backend, invariant })
  let totalSteps = 0
  const actionCounts = {}

  for (let tIdx = 0; tIdx < traces.length; tIdx++) {
    const { name, trace } = traces[tIdx]
    const driver = createDriver()

    for (let sIdx = 0; sIdx < trace.states.length; sIdx++) {
      const rawState = trace.states[sIdx]
      const action = rawState["mbt::actionTaken"]
      const picks = decodeNondetPicks(rawState["mbt::nondetPicks"])
      actionCounts[action] = (actionCounts[action] ?? 0) + 1

      await driver.step(action, picks)

      const specState = extractSpecState(decodeITF(rawState))
      const implState = driver.getState()

      const specJson = JSON.stringify(specState)
      const implJson = JSON.stringify(implState)
      if (specJson !== implJson) {
        throw new Error(
          [
            `MBT state mismatch in ${name} (trace ${tIdx + 1}/${traces.length}) at step ${sIdx}`,
            `  action: ${action}(${JSON.stringify(picks)})`,
            `  spec:   ${specJson}`,
            `  impl:   ${implJson}`,
          ].join("\n"),
        )
      }
      totalSteps += 1
    }
  }

  return { tracesReplayed: traces.length, totalSteps, actionCounts }
}
