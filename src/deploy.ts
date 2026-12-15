// Deploys the whole V12 protocol to the local chain with a scenario's configuration: the same sequence as
// script/DeployV12.s.sol, from the compiled bytecode, so the app needs no Foundry to run.
import { encodeFunctionData, getAddress, keccak256, toBytes, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { abis, labelAddress, setDeployment, sendRaw, deployRaw, fund, type Deployment, type Key } from "./chain";
import type { Scenario } from "./config";
import code from "./bytecode.json";

const DEPLOYER = getAddress("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"); // anvil's first account
const DAY = 86_400n;
const E18 = 10n ** 18n;
export const SERVER_ROLE = keccak256(toBytes("SERVER_ADMIN_ROLE"));
export const EMERGENCY_ROLE = keccak256(toBytes("EMERGENCY_ROLE"));
const C = (code as any).code as Record<string, Hex>;
const proxyAbi = (code as any).proxyAbi as Abi;
/** The merged build (contracts-merged): EcoCountries is EcoEditions' base -- one contract, which the directory names
 *  twice -- so the compiled EcoCountries has no code of its own. EcoEditions then takes the default base fee. */
export const MERGED = !C.countries || C.countries === "0x";
/** Builds before V12.1b deploy EcoOvercharge (the records and gems); from V12.1b it is gone (D30): what a score does
 *  not earn goes back to room at once, and the directory's overcharge slot stays empty. */
export const GEMS = !!C.overcharge && C.overcharge !== "0x";
/** From V12.1a's EcoChecks part 2 (D31) the verifier files with its score hidden in EcoChecks, the server writes the
 *  draw, a Checker of another group checks, and the score is revealed before the flow opens. */
export const CHECKS = ((abis as any).checks as any[] ?? []).some((x) => x.name === "revealVerification");
/** From V12.1's vault (Final Structure §3) the money sits in one purse a land, out of reach of any upgrade: EcoVault, the
 *  EFT and TR3Token are plain contracts, no proxy, deployed after the proxies they obey. */
export const VAULT = !!C.vault && C.vault !== "0x";

/** An address the plan names before it exists: resolved as the contracts are deployed. */
type Ref = { ref: "admin" | "usdt" | "feeWallet" };
/** One argument of an initializer: the value sent, and how the setup screen shows it. */
export type PlanArg = { value: unknown; shown: string };
/** The proxies in the order they are deployed (EcoEditions last, so the others keep their addresses), each with what
 *  its initializer is given: fifteen, or fourteen in the merged build (the rulebook is EcoEditions'). The setup screen
 *  shows this plan and deploy() sends it, so what is shown is what is deployed. */
export function initPlan(s: Scenario): { key: Key; args: PlanArg[] }[] {
  const k = s.contracts;
  const days = (n: number): PlanArg => ({ value: BigInt(n) * DAY, shown: `${n} days` });
  const usd = (n: number): PlanArg => ({ value: BigInt(n) * E18, shown: `${n.toLocaleString("en-US")} USDT` });
  const permille = (n: number): PlanArg => ({ value: n, shown: `${n}‰ (${n / 10}% of each instalment)` });
  const text = (t: string): PlanArg => ({ value: t, shown: `"${t}"` });
  const ref = (r: Ref["ref"], shown: string): PlanArg => ({ value: { ref: r } satisfies Ref, shown });
  const admin = ref("admin", "the Admin proxy"), usdt = ref("usdt", "the settlement currency (test USDT)");
  return [
    { key: "admin", args: [] },
    ...(MERGED ? [] : [{ key: "countries" as Key, args: [admin, usd(k.baseFee)] }]),
    { key: "registry", args: [admin, usdt, days(k.acceptanceDays), days(k.watchdogDays)] },
    { key: "deeds", args: [admin] },
    { key: "core", args: [admin, { value: BigInt(Math.round(k.yearDays * Number(DAY))), shown: `${k.yearDays} days` }, days(k.maxVerificationDelayDays)] },
    { key: "bank", args: [admin, usdt, ref("feeWallet", "the Foundation's fee wallet"), permille(k.verifierPermille), permille(k.taxPermille), permille(k.foundationPermille)] },
    { key: "market", args: [admin, usdt, days(k.minAuctionDays)] },
    { key: "parties", args: [admin] },
    { key: "challenge", args: [admin, usdt, days(k.reviewDays), days(k.responseDays), days(k.panelDays), days(k.redrawDays), { value: k.haltAfter, shown: `${k.haltAfter} unattested windows in a row` }] },
    { key: "governance", args: [admin] },
    { key: "tree", args: [admin, text("Tree"), text("TR3")] },
    ...(VAULT ? [] : [{ key: "token" as Key, args: [admin, text("EcoFutures"), text("EFT"), usdt] }]),
    ...(GEMS ? [{ key: "overcharge" as Key, args: [admin, text("EcoFutures Gem"), text("GEM")] }] : []),
    { key: "editions", args: [admin, { value: BigInt(k.editionScale), shown: `${k.editionScale.toLocaleString("en-US")} m²-years × F²` }, ...(MERGED ? [usd(k.baseFee)] : [])] },
    { key: "checks", args: [admin] }, // V12.1: the check before the mint; last, so the others keep their addresses
    { key: "footprint", args: [admin] }, // V12.1.1: who was checked, who signed, and each Holder's second signer
  ];
}

export async function deploy(s: Scenario, progress: (msg: string) => void = () => {}): Promise<Deployment> {
  const k = s.contracts;
  const d64 = (n: number) => BigInt(n) * DAY;
  const init = (key: Key, fn: string, args: unknown[]) => encodeFunctionData({ abi: abis[key], functionName: fn, args });
  const make = async (bytecode: Hex, abi: Abi, args: unknown[] = []) => deployRaw(DEPLOYER, abi, bytecode, args);
  const proxy = async (key: Key, fwd: Address, initFn: string, initArgs: unknown[]) => {
    const impl = await make(C[key], abis[key], [fwd]);
    return make(C.proxy, proxyAbi, [impl, init(key, initFn, initArgs)]);
  };

  progress("Deploying the settlement currency and the forwarder");
  const usdt = await make(C.usdt, abis.usdt);
  const forwarder = await make(C.forwarder, [] as Abi);
  const server = labelAddress("server"), feeWallet = labelAddress("foundationWallet"), emergency = labelAddress("emergency");

  const plan = initPlan(s);
  const words = ["twelve", "thirteen", "fourteen", "fifteen", "sixteen"];
  progress(`Deploying the ${words[plan.length - 12] ?? plan.length} contracts behind their proxies${MERGED ? " (the merged build: the rulebook is EcoEditions')" : ""}${GEMS ? "" : ", no overcharge (V12.1b)"}`);
  const d = {} as Record<string, Address>;
  const known: Record<Ref["ref"], () => Address> = { admin: () => d.admin, usdt: () => usdt, feeWallet: () => feeWallet };
  for (const { key, args } of plan) {
    d[key] = await proxy(key, forwarder, "initialize", args.map((a) => (a.value as Ref)?.ref ? known[(a.value as Ref).ref]() : a.value));
  }
  if (MERGED) d.countries = d.editions; // the directory names the one contract twice
  const admin = d.admin;
  if (VAULT) {
    progress("Deploying the vault, the EFT and TR3: locked, no proxy");
    d.vault = await make(C.vault, abis.vault, [
      d.registry, d.editions, d.checks, d.deeds, d.market, d.bank, d.challenge, BigInt(Math.round(k.yearDays * Number(DAY))), forwarder,
    ]);
    d.token = await make(C.token, abis.token, [forwarder, "EcoFutures", "EFT", usdt, d.vault, d.core, d.market, d.tree, d.bank]);
    await sendRaw(DEPLOYER, d.vault, abis.vault, "setEft", [d.token]);
    d.tr3 = await make(C.tr3, abis.tr3, ["Tree", "TR3", 1_110_000_000n * E18, 1_000_000n * E18, d.tree, d.vault]);
  }
  const call = (key: Key, fn: string, args: unknown[] = [], from: Address = DEPLOYER) => sendRaw(from, d[key] ?? (key === "usdt" ? usdt : "0x"), abis[key], fn, args);

  progress("Wiring the directory");
  await call("admin", "setDirectory", [{
    admin, countries: d.countries, registry: d.registry, deeds: d.deeds, core: d.core, bank: d.bank, challenge: d.challenge,
    governance: d.governance, tree: d.tree, token: d.token, market: d.market, parties: d.parties,
    ...(VAULT ? { vault: d.vault } : { overcharge: d.overcharge ?? zeroAddress }),
    editions: d.editions,
  }]);
  // V12.1: EcoChecks is held by Admin outside the directory, so the directory stays as deployed at V12
  if (d.checks && (abis.admin as any[]).some((x) => x.name === "setChecks")) await call("admin", "setChecks", [d.checks, zeroAddress]);
  await call("admin", "setFootprint", [d.footprint]);
  for (const key of ["countries", "registry", "deeds", "core", "bank", "market", "parties", "challenge", "governance", "tree", "token", "overcharge", "editions", "checks", "footprint"] as Key[]) {
    if (!(MERGED && key === "countries") && !(key === "overcharge" && !GEMS) && !(key === "token" && VAULT)) await call(key, "sync");
  }
  if (VAULT) await call("tree", "setTr3", [d.tr3]);
  const lens = await make(C.lens, abis.lens, [admin]);
  const lists = await make(C.lists, abis.lists, [admin, lens]);

  progress("Setting the clocks");
  await call("deeds", "setClocks", [{
    power: d64(k.powerDays), anchoring: d64(k.anchoringDays), attestation: d64(k.attestationDays), decision: d64(k.decisionDays),
    gtaAttestFrom: d64(k.gtaAttestFromDays), guardianAnchorFrom: d64(k.guardianAnchorFromDays),
  }]);
  await call("core", "setClocks", [{ restoreWindow: d64(k.restoreDays), damageWindow: d64(k.damageDays) }]);
  await call("parties", "setClocks", [{ firstClaimWindow: d64(k.firstClaimDays), reseatWindow: d64(k.reseatDays), accessionWindow: d64(k.accessionDays) }]);
  await call("market", "setKycWindow", [d64(k.kycDays)]);
  await call("editions", "setTurnFloor", [k.turnFloorDays]);

  progress("Granting the server and emergency roles, and seating the Council");
  await call("admin", "grantRole", [SERVER_ROLE, server]);
  await call("admin", "grantRole", [EMERGENCY_ROLE, emergency]);
  const gtas = [1, 2, 3].map((i) => labelAddress(`gta${i}`));
  await fund(server);
  // a GTA passes the identity check before its seat, under its own person's record (V12.1.1)
  for (const g of gtas) await call("admin", "setIdentity", [g, keccak256(toBytes(`person ${g}`)), true], server);
  for (let i = 0; i < 3; i++) await call("governance", "seatGTA", [gtas[i], `ipfs://gta${i + 1}`]);

  progress("Defining the flows and enabling the countries");
  for (const f of s.flows) await call("countries", "defineFlow", [f.id, f.steps]);
  for (const c of s.countries) {
    await call("countries", "enableCountry", [
      c.code,
      { flowId: c.flowId, minTermYears: c.minTerm, maxTermYears: c.maxTerm, listingWindow: Number(BigInt(c.listingDays) * DAY), postSaleWindow: Number(BigInt(c.postSaleDays) * DAY) },
      {
        baseFee: BigInt(c.baseFee) * E18, powerFee: BigInt(c.powerFee) * E18,
        agreementFee: BigInt(c.agreementFee) * E18, registrationFixed: BigInt(c.registrationFixed) * E18,
        registrationPerHa: BigInt(c.registrationPerHa) * E18, attestationFee: BigInt(c.attestationFee) * E18, multiple: c.multiple,
      },
    ]);
  }

  const dep = { ...d, usdt, forwarder, lens, lists, editionScale: s.contracts.editionScale, deployedAt: 0 } as Deployment;
  setDeployment(dep);
  return dep;
}
