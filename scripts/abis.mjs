// Copies the compiled ABIs and bytecode from the contracts' out/ into src/abi.json and src/bytecode.json, so the app
// always matches the contracts it runs.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const NAME = "abi.json and bytecode.json";
// The contracts: CONTRACTS_DIR, else the contracts repo beside this one (../contracts). Without either (the
// simulator on its own) the artifacts committed in src/ are used as they are.
const v11 = process.env.CONTRACTS_DIR ?? join(here, "..", "..", "contracts");
if (!existsSync(join(v11, "foundry.toml")) || !existsSync(join(v11, "out"))) {
  console.log(`${NAME}: no built contracts here (set CONTRACTS_DIR to the built contracts to refresh); using the committed copy`);
  process.exit(0);
}
const out = join(v11, "out");
const names = {
  admin: "EcoFuturesAdmin", countries: "EcoCountries", registry: "EcoRegistry", deeds: "EcoDeeds",
  core: "EcoFuturesCore", bank: "EcoBank", market: "EcoMarket", parties: "EcoParties", challenge: "EcoChallenge",
  governance: "EcoFuturesGovernance", tree: "Tree", token: "EcoFuturesToken", overcharge: "EcoOvercharge", editions: "EcoEditions", lens: "EcoLens", lists: "EcoLists", checks: "EcoChecks", footprint: "EcoFootprint",
  // V12.1, the vault (Final Structure §3): the money's rules and TR3 itself, locked -- no proxy
  vault: "EcoVault", tr3: "TR3Token",
};
// a contract a build no longer has (EcoOvercharge, removed in V12.1b) gets an empty ABI and no code: the app skips it
const has = (name) => existsSync(join(out, `${name}.sol`, `${name}.json`));
const abis = {};
for (const [key, name] of Object.entries(names)) {
  abis[key] = has(name) ? JSON.parse(readFileSync(join(out, `${name}.sol`, `${name}.json`), "utf8")).abi : [];
}
abis.usdt = JSON.parse(readFileSync(join(out, "LocalUSDT.sol", "LocalUSDT.json"), "utf8")).abi;
writeFileSync(join(here, "..", "src", "abi.json"), JSON.stringify(abis));
console.log(`abi.json: ${Object.keys(abis).length} contracts`);

// What every parameter is (money, a date, a duration, land, an enum...), from the contracts' integration kit: the same
// file the platform guides give the frontend and backend, so the simulator reads and shows values as they will.
const kit = join(v11, "docs", "integration");
if (existsSync(join(kit, "fields.json"))) {
  const fields = JSON.parse(readFileSync(join(kit, "fields.json"), "utf8"));
  const enums = JSON.parse(readFileSync(join(kit, "enums.json"), "utf8"));
  const byKey = Object.fromEntries(Object.entries(names).map(([key, name]) => [key, fields[name] ?? {}]));
  writeFileSync(join(here, "..", "src", "units.json"), JSON.stringify({ fields: byKey, enums }));
  console.log(`units.json: ${Object.keys(byKey).length} contracts, ${Object.keys(enums).length} enums`);
} else console.log("units.json: no integration kit in the contracts (run tools/gen_integration.py there); using the committed copy");

// Creation bytecode, so the app can deploy the protocol itself with any configuration.
const code = {};
const art = (file, name) => JSON.parse(readFileSync(join(out, file, `${name}.json`), "utf8"));
for (const [key, name] of Object.entries(names)) code[key] = has(name) ? art(`${name}.sol`, name).bytecode.object : "0x";
code.usdt = art("LocalUSDT.sol", "LocalUSDT").bytecode.object;
code.forwarder = art("EcoForwarder.sol", "EcoForwarder").bytecode.object;
code.proxy = art("ERC1967Proxy.sol", "ERC1967Proxy").bytecode.object;
const proxyAbi = art("ERC1967Proxy.sol", "ERC1967Proxy").abi;
writeFileSync(join(here, "..", "src", "bytecode.json"), JSON.stringify({ code, proxyAbi }));
console.log(`bytecode.json: ${Object.keys(code).length} contracts`);
