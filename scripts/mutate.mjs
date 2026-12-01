import { execFileSync } from "node:child_process";
import { resolveLsRoot, resolveLsqCli } from "./tooling.mjs";

execFileSync(
  process.execPath,
  [resolveLsqCli(), "mutate", "src/allocator.ts", "--spec=specs/quintet.qnt", "--main=quintet", "--invariant=SafetyInv", "--fn=findContiguous", "--max-samples=80", "--max-steps=25", "--seed=0x42"],
  { stdio: "inherit", env: { ...process.env, LEMMASCRIPT: resolveLsRoot() } },
);
