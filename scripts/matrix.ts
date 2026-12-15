// Tests every configuration the simulator offers against the contracts. For each: a fresh anvil, the protocol
// deployed with that configuration, the run, and the audit that reads the configuration back from the chain and
// checks the contracts enforced exactly it. Writes sim/out/matrix/<name>/{config.json,run.log,audit.json}.
//
//   npx tsx scripts/matrix.ts            the fleet, four at a time (hours; before a release), without fill and edition-race
//   npx tsx scripts/matrix.ts fill       a heavy one (~30 GB) by itself; never both together
//   npx tsx scripts/matrix.ts fees late  just these
//   npx tsx scripts/matrix.ts paths      the quick check (minutes): a few covenants each, every one sent down one path
import { spawn, execSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { SCENARIOS, cloneScenario, validate, type Scenario } from "../src/config";

// the analysis folder: v11/sim inside the contracts repo, sim/ beside the simulator on its own
const SIM = "../sim/"; // the analysis folder, sim/ in this repository
const OUT = new URL(`${SIM}out/matrix/`, import.meta.url).pathname;
type Case = { name: string; what: string; scenario: Scenario; years: number };

const base = (id: string) => cloneScenario(SCENARIOS.find((s) => s.id === id)!);
const cases: Case[] = [];
for (const s of SCENARIOS) {
  if (s.id === "custom") continue;
  cases.push({ name: s.id, what: s.summary, scenario: cloneScenario(s), years: s.id === "fill" || s.id === "edition-race" ? 70 : s.id === "fifteen" ? 16 : 10 });
}
{
  const s = base("fifteen");
  s.id = "fast-clock"; s.name = "A fast clock";
  Object.assign(s.contracts, { yearDays: 120, acceptanceDays: 10, watchdogDays: 5, turnFloorDays: 40, minAuctionDays: 2, kycDays: 10, reviewDays: 10,
    maxVerificationDelayDays: 12, responseDays: 3, panelDays: 3, redrawDays: 3, haltAfter: 2, editionScale: 2_000_000,
    // the paper clocks no shorter than the actors' pace: they revisit a paper step every one to five days (Engine.flow)
    powerDays: 7, anchoringDays: 10, attestationDays: 15, decisionDays: 2, gtaAttestFromDays: 7, guardianAnchorFromDays: 4,
    restoreDays: 20, damageDays: 5, firstClaimDays: 1, reseatDays: 10, accessionDays: 60 });
  for (const c of s.countries) { c.listingDays = 100; if (c.postSaleDays) c.postSaleDays = 20; }
  s.behaviour.arrivalYears = 15; s.behaviour.arrivalsPerYear = 12;
  cases.push({ name: s.id, what: "A 120-day protocol year with every window and clock shortened: 10-day review, 5-day watchdog, 3+3+3-day challenges, halts after 2 unattested windows, 7-day power, 10-day anchoring and 15-day attestation clocks (a GTA from day 7), 20-day restore, 10-day reseat, 60-day accession, 100-day listing, 20-day post-sale.", scenario: s, years: 15 });
}
{
  const s = base("fifteen");
  s.id = "slow-clock"; s.name = "A slow clock";
  Object.assign(s.contracts, { yearDays: 730, reviewDays: 60, maxVerificationDelayDays: 28, acceptanceDays: 45, watchdogDays: 21,
    minAuctionDays: 5, kycDays: 60, responseDays: 10, panelDays: 10, redrawDays: 10, haltAfter: 4, editionScale: 2_000_000,
    powerDays: 28, anchoringDays: 28, attestationDays: 60, decisionDays: 5, gtaAttestFromDays: 42, guardianAnchorFromDays: 14,
    restoreDays: 120, damageDays: 28, firstClaimDays: 5, reseatDays: 60, accessionDays: 360 });
  for (const c of s.countries) { c.listingDays = 364; if (c.postSaleDays) c.postSaleDays = 120; } // 364: the longest the contract takes (a sale leaves the identity check inside the Deed's 365 days)
  s.behaviour.arrivalYears = 6; s.behaviour.arrivalsPerYear = 30; s.behaviour.maxTermYears = 12;
  cases.push({ name: s.id, what: "A two-year protocol year: 60-day review, 28-day grace, 21-day watchdog, 10+10+10-day challenges, halts after 4, 28-day power and anchoring and 60-day attestation clocks (a GTA from day 42), 120-day restore, 360-day accession, 364-day listing (the longest allowed).", scenario: s, years: 8 });
}
{
  const s = base("fifteen");
  s.id = "fees"; s.name = "Different fees";
  Object.assign(s.contracts, { baseFee: 80, verifierPermille: 60, taxPermille: 40, foundationPermille: 15 });
  const lk = s.countries.find((c) => c.code === 144)!, br = s.countries.find((c) => c.code === 76)!, id = s.countries.find((c) => c.code === 360)!;
  Object.assign(lk, { baseFee: 90, powerFee: 25, agreementFee: 0, registrationFixed: 12, registrationPerHa: 5 });
  Object.assign(br, { powerFee: 0, agreementFee: 15, registrationFixed: 0, registrationPerHa: 0 });
  Object.assign(id, { baseFee: 120 });
  s.behaviour.arrivalYears = 8; s.behaviour.arrivalsPerYear = 15;
  cases.push({ name: s.id, what: "V 80, a 6% / 4% / 1.5% split (verifier / tax / Foundation: a 1.3% pool and a 1.2% Holder share), Sri Lanka's V 90 (V is the one lever, never below the Council's Vmin of 80), a power fee of 25 and a registration fee of 12 + 5 a hectare, Indonesia's V 120, Brazil's agreement fee of 15 and no registration fee.", scenario: s, years: 10 });
}
{
  const s = base("fifteen");
  s.id = "new-countries"; s.name = "New countries";
  s.countries = s.countries.filter((c) => c.code !== 392);
  s.countries.push(
    { code: 404, name: "Kenya", short: "KE", flowId: 3, minTerm: 12, maxTerm: 39, listingDays: 330, postSaleDays: 60, baseFee: 0, attestationFee: 15, multiple: 8, powerFee: 0, agreementFee: 10, registrationFixed: 20, registrationPerHa: 1, typicalHa: 12, largestHa: 800, valuePerHaYear: 25, holders: 3, orgsPerHolder: 1, verifiersPerOrg: 3, weight: 25 },
    { code: 356, name: "India", short: "IN", flowId: 1, minTerm: 6, maxTerm: 60, listingDays: 330, postSaleDays: 0, baseFee: 40, attestationFee: 30, multiple: 4, powerFee: 30, agreementFee: 0, registrationFixed: 40, registrationPerHa: 3, typicalHa: 2, largestHa: 100, valuePerHaYear: 70, holders: 3, orgsPerHolder: 1, verifiersPerOrg: 4, weight: 25 },
  );
  s.behaviour.arrivalYears = 8; s.behaviour.arrivalsPerYear = 18;
  cases.push({ name: s.id, what: "Japan removed; Kenya on path B (12-39 years, an agreement fee of 10, registration 20 + 1 a hectare) and India under a power (6-60 years, V 40, a power fee of 30, registration 40 + 3 a hectare), each with its own cast.", scenario: s, years: 10 });
}
{
  const s = base("fifteen");
  s.id = "lean-cast"; s.name = "A lean cast";
  for (const c of s.countries) Object.assign(c, { holders: 3, orgsPerHolder: 1, verifiersPerOrg: 1 });
  s.behaviour.arrivalYears = 8; s.behaviour.arrivalsPerYear = 12;
  cases.push({ name: s.id, what: "The least V12.1 allows: three Trust Admins a country, each with a group of one verifier, so every claim, attestation and challenge comes from the other two groups.", scenario: s, years: 10 });
}

// ---- the quick check: a handful of covenants each, every one forced down one path (not drawn at random) ----
const paths: Case[] = [];
{
  const path = (name: string, what: string, b: Partial<Scenario["behaviour"]>, years = 12, country?: number) => {
    const s = base("one");
    s.id = name; s.name = name;
    Object.assign(s.behaviour, { maxRequests: 3, maxTermYears: 6 }, b);
    if (country) for (const c of s.countries) c.weight = c.code === country ? 100 : 0;
    paths.push({ name, what, scenario: s, years });
  };
  path("path-clean", "Three covenants, nothing going wrong, every term run to its end.", {});
  path("path-premint", "Every verification challenged before the mint, every outcome possible.", { maxRequests: 6, preMintChallengePct: 100, preMintOutcomes: [1, 1, 1, 1] });
  path("path-upheld", "Every review window challenged and every challenge upheld, each option possible: 3A (restore or early end), 3B, 3C, 3D.",
    { maxRequests: 6, attestPct: 0, challengePct: 100, termOutcomes: [0, 1, 0, 0], termOptions: [1, 1, 1, 1] });
  path("path-term-other", "Every review window challenged, then dismissed, lapsed or withdrawn.", { maxRequests: 4, attestPct: 0, challengePct: 100, termOutcomes: [1, 0, 1, 1] });
  path("path-breach", "A breach at every other re-verification, cured, with the Holder's set-off filed; some blocks challenged as wrong (3E).",
    { blockPermille: 500, cancelOfBlockPct: 0, wrongBlockPct: 30, enforcementPct: 100 });
  path("path-sale-accede", "The land is sold during the term and the buyer accedes: the landowner's share moves to the buyer after the vault's seven days.", { landSalePermille: 400, accedePct: 100 });
  path("path-sale-lapse", "The land is sold and the buyer never accedes: the landowner's share goes to the patron.", { landSalePermille: 400, accedePct: 0 });
  path("path-heir", "The Council switches the payee (an heir) during the term.", { payeeSwitchPermille: 400 });
  path("path-resale", "Every EFT resold during the term.", { resalePct: 100 });
  path("path-exam", "Every land related to a group; visits and Checkers refused, reveals missed, reviewers and Checkers drawn again.",
    { maxRequests: 12, refusedVisitPct: 15, noAccessPct: 30, lateRevealPct: 30, relatedPct: 100 }, 8, 144);
  path("path-stray", "Coins sent straight to every land's purse before its auction.", { maxRequests: 6, strayPct: 100, kycLatePct: 40, kycFailPct: 50, resalePct: 20 });
  path("path-market", "Unsold EFTs, late identity checks and failed ones.", { maxRequests: 6, unsoldPct: 30, kycLatePct: 60, kycFailPct: 50 });
  path("path-late", "Verifiers late or absent and attestors rare: reseats and release halts.", { onTimePct: 0, littleLatePct: 50, attestPct: 20 });
  path("path-governance", "The governance calendar with covenants in flight: a Trust Admin frozen, removed and replaced, a country suspended, a power revoked.",
    { maxRequests: 8, arrivalsPerYear: 3, governanceCalendar: true });
  path("path-b", "Brazil: path B, recordings missing or unattested.", { maxRequests: 4, pathBLapseNothingPct: 30, pathBLapseUnattestedPct: 30 }, 12, 76);
}

const only = process.argv.slice(2);
// fill and edition-race reach about 30 GB of memory each: never in a plain run, only by name, and one at a time
const HEAVY = ["fill", "edition-race"];
const todo = only.includes("paths") ? paths : only.length ? [...cases, ...paths].filter((c) => only.includes(c.name)) : cases.filter((c) => !HEAVY.includes(c.name));
if (todo.filter((c) => HEAVY.includes(c.name)).length > 1) { console.error("fill and edition-race need about 30 GB each: run them one at a time"); process.exit(1); }
for (const c of todo) {
  const problems = validate(c.scenario);
  if (problems.length) { console.error(`${c.name}: ${problems.join("; ")}`); process.exit(1); }
}

function run(cmd: string, args: string[], env: Record<string, string>, log: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => { writeFileSync(log, out); resolve(code ?? 1); });
  });
}

async function one(c: Case, port: number) {
  const dir = `${OUT}${c.name}/`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}config.json`, JSON.stringify({ scenario: c.scenario, seed: 4, years: c.years, what: c.what }, null, 1));
  try { execSync(`lsof -ti tcp:${port} | xargs kill 2>/dev/null`); } catch {}
  // the port free first: a node killed at the end of the last case may still be letting go of it
  for (let i = 0; i < 60; i++) {
    let busy = "";
    try { busy = execSync(`lsof -ti tcp:${port}`).toString().trim(); } catch {}
    if (!busy) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const anvil = spawn("anvil", ["--auto-impersonate", "--timestamp", "1767225600", "--port", String(port), "--gas-limit", "100000000", "--prune-history", "64", "--silent", ...(process.env.ANVIL_ARGS ?? "").split(" ").filter(Boolean)], { stdio: "ignore" });
  const rpc = `http://127.0.0.1:${port}`;
  // wait until the node answers (a previous run's node may still be letting go of the port)
  for (let i = 0; i < 60; i++) {
    const ok = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) }).then((r) => r.ok).catch(() => false);
    if (ok && anvil.exitCode === null) break; // and the node answering is the one just started
    await new Promise((r) => setTimeout(r, 500));
  }
  const t0 = Date.now();
  const r1 = await run("npx", ["tsx", "scripts/headless.ts"], { RPC: rpc, CONFIG: `${dir}config.json`, SEED: "4", YEARS: String(c.years) }, `${dir}run.log`);
  // a long run's events (millions, with daily TR3 claims) need more than the default heap
  const r2 = await run("npx", ["tsx", "scripts/audit.ts"], { RPC: rpc, CONFIG: `${dir}config.json`, NAME: c.name, AUDIT_OUT: dir, NODE_OPTIONS: "--max-old-space-size=8192" }, `${dir}audit.log`);
  await new Promise<void>((r) => { if (anvil.exitCode !== null) return r(); anvil.once("exit", () => r()); anvil.kill(); });
  const audit = existsSync(`${dir}audit.json`) ? JSON.parse(readFileSync(`${dir}audit.json`, "utf8")) : null;
  const fails = audit ? audit.checks.filter((x: any) => x.failureCount > 0).map((x: any) => `${x.id} (${x.failureCount})`) : ["no audit"];
  console.log(`${c.name.padEnd(16)} run ${r1 === 0 ? "ok" : "FAILED"}  audit ${r2 === 0 ? "ok" : "FAILED"}  ${Math.round((Date.now() - t0) / 1000)}s  ${fails.length ? "FAIL: " + fails.join(", ") : "all checks held"}`);
}

const queue = [...todo];
// MATRIX_PORT moves the four anvils, so a quick check can run beside a fleet run (each kills what holds its ports)
const P0 = Number(process.env.MATRIX_PORT ?? 8601);
await Promise.all([P0, P0 + 1, P0 + 2, P0 + 3].map(async (port) => {
  for (let c = queue.shift(); c; c = queue.shift()) await one(c, port);
}));
console.log("done");
