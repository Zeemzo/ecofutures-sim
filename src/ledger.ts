// Every money movement, decoded from the contracts' own events; and the census of the whole ecosystem, with the
// six invariants, read at one block.
import { getAddress, type Address } from "viem";
import { read, addr, type Decoded } from "./chain";
import { RequestStatus, CovenantStatus, Payee } from "./model";
import { VAULT } from "./deploy";

export const MONEY = [
  "Upfront paid by guardians", "Verification fees", "Attestation fees", "Judgment fees",
  "Refunds to guardians", "Sale prices paid", "Instalments: verifier", "Instalments: Trust Admin",
  "Instalments: Foundation", "Instalments: guardian", "Review pool funded", "Pool: attestors", "Pool: panels",
  "Pool: challengers", "Pool: swept to guardians", "Sale refunds", "Paid to patrons", "Resale volume",
  "TR3: patrons", "TR3: guardians", "TR3: referrers", "Trust Admin share withheld",
  "Withheld shares paid out", "Held instalments at the End Date", "Registration fees paid (fees 3-5)",
  "Bids paid into escrow", "Outbid bids refunded", "Enforcement costs set off", "Refused refunds collected",
  "Second signings paid", "Forfeits of failed winners",
] as const;
export const OUTFLOWS = [1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 22, 23, 24, 26, 27, 28, 29];

export class Ledger {
  money: bigint[] = MONEY.map(() => 0n);
  reqOfToken = new Map<bigint, number>();
  reqOfChallenge = new Map<bigint, number>();
  price = new Map<number, bigint>();
  guardianGot = new Map<number, bigint>();
  tr3 = new Map<number, bigint>();
  /** Trust Admins whose shares the Bank withholds, for a successor or until unfrozen. */
  heldFor = new Set<string>();
  /** Per role, everything paid out, by address. */
  earned = new Map<string, bigint>();
  /** Instalments released in a transaction, by token: an AccountClosed after them repeats them. */
  private releasedIn = new Set<string>();
  /** Each live auction's top bid, held in the Market's escrow (decided 17 Oct). */
  private topBid = new Map<bigint, { bidder: string; amount: bigint }>();

  private add(i: number, v: bigint) { this.money[i] += v; }
  private credit(a: Address | undefined, v: bigint) {
    if (!a || v === 0n) return;
    const k = getAddress(a);
    this.earned.set(k, (this.earned.get(k) ?? 0n) + v);
  }

  ridOf(e: Decoded): number {
    const a = e.args;
    if (a.requestId !== undefined) return Number(a.requestId);
    if (a.tokenId !== undefined) return this.reqOfToken.get(a.tokenId) ?? 0;
    // EcoOvercharge names a covenant by its EFT: the land of a record, the target of an overcharge (TR3 Model 4)
    if (a.land !== undefined) return this.reqOfToken.get(a.land) ?? 0;
    if (a.target !== undefined) return this.reqOfToken.get(a.target) ?? 0;
    if (a.challengeId) return this.reqOfChallenge.get(a.challengeId) ?? 0;
    return 0;
  }

  /** The last HolderFeeHeld seen: a set-off due to a frozen or removed Holder is withheld (HolderFeeHeld) and then
   *  reported (SetOffPaid) -- held, not paid out. */
  private justHeld = "";

  ingest(e: Decoded) {
    const a = e.args;
    const held = this.justHeld;
    this.justHeld = `${e.contract}.${e.name}` === "bank.HolderFeeHeld" ? `${a.tokenId}:${a.amount}` : "";
    const rid = () => this.ridOf(e);
    switch (`${e.contract}.${e.name}`) {
      case "registry.CovenantMinted": this.reqOfToken.set(a.tokenId, Number(a.requestId)); break;
      case "challenge.ChallengeRaised": {
        const option = Number(a.option);
        this.reqOfChallenge.set(a.challengeId, option <= 2 ? Number(a.subject) : this.reqOfToken.get(a.subject) ?? 0);
        break;
      }
      case "registry.VerificationRequested": this.add(0, a.verificationFee + a.attestationFee + a.judgmentFee + a.registrationFees); break;
      // fees 3-5, from EcoDeeds: each paid once at its step, and what a request did not use back to its landowner
      case "deeds.FeePaid": this.add(24, a.amount); this.credit(a.to, a.amount); break;
      case "deeds.FeesRefunded": {
        this.add(4, a.amount);
        const r = rid();
        this.guardianGot.set(r, (this.guardianGot.get(r) ?? 0n) + a.amount);
        break;
      }
      // a corrected Deed's second signing, from the verifier's unpaid fee in the Registry (FM v29 P2)
      case "deeds.SecondSigningReceipts": this.add(29, a.amount); this.credit(a.holder, a.amount); break;
      case "registry.VerifierPaid": this.add(1, a.amount); this.credit(a.verifier, a.amount); break;
      case "registry.AttestationPaid": this.add(2, a.amount); this.credit(a.attester, a.amount); break;
      case "registry.JudgmentPaid": {
        this.add(3, a.amount);
        const voters: Address[] = a.voters ?? [];
        if (voters.length) for (const v of voters) this.credit(v, a.amount / BigInt(voters.length));
        break;
      }
      case "registry.RequestEnded": {
        this.add(4, a.refund);
        const r = rid();
        this.guardianGot.set(r, (this.guardianGot.get(r) ?? 0n) + a.refund);
        break;
      }
      case "market.AuctionSettled":
        this.topBid.delete(a.tokenId);
        this.add(5, a.price);
        if (a.price !== 0n) this.price.set(rid(), a.price);
        break;
      case "bank.InstalmentsReleased": {
        const p = a.payout;
        this.add(6, p.verifierFee); this.add(7, p.holderFee); this.add(8, p.foundationFee); this.add(9, p.guardianAmount);
        this.credit(p.verifier, p.verifierFee); this.credit(p.holder, p.holderFee); this.credit(p.guardian, p.guardianAmount);
        const r = rid();
        this.guardianGot.set(r, (this.guardianGot.get(r) ?? 0n) + p.guardianAmount);
        this.releasedIn.add(`${e.tx}:${a.tokenId}`);
        break;
      }
      case "bank.AccountClosed":
        // after a release in the same transaction it repeats it; otherwise (held for a breach or a Deed) it is the payout
        if (!this.releasedIn.has(`${e.tx}:${a.tokenId}`)) this.add(23, a.toGuardian + a.toPatron);
        break;
      case "bank.Activated": this.add(10, a.reviewPool); break;
      case "market.SaleRefunded": this.add(15, a.price); break;
      // 99% back to the failed winner; 1% to the covenant's review pool (TR3 Model B item 3, 20 Oct)
      case "market.StaleSaleCancelled": this.add(15, (a.price as bigint) - (a.forfeit as bigint)); this.add(30, a.forfeit); break;
      case "bank.PaidToPatron": this.add(16, a.amount); this.credit(a.owner, a.amount); break;
      case "bank.HolderFeeHeld": this.add(21, a.amount); this.heldFor.add(getAddress(a.holder)); break;
      case "bank.HolderFeeReleased": this.add(22, a.amount); this.credit(a.successor, a.amount); break;
      case "challenge.ReviewFeePaid": {
        const payee = Number(a.payee);
        this.add(payee === 0 ? 11 : payee === 1 ? 12 : payee === 2 ? 13 : 14, a.amount);
        this.credit(a.to, a.amount);
        break;
      }
      case "tree.RewardClaimed": {
        this.add(18, a.patronAmount); this.add(19, a.guardianAmount); this.add(20, a.referrerAmount);
        const r = rid();
        this.tr3.set(r, (this.tr3.get(r) ?? 0n) + a.patronAmount + a.guardianAmount + a.referrerAmount);
        break;
      }
      case "token.Sold": this.add(17, a.price); break;
      // the top bid is paid in when made (only the difference when its bidder raises it); the bid it overtakes is
      // refunded; the settlement takes the escrowed price, so a sale price is no new money
      case "market.BidPlaced": {
        const prev = this.topBid.get(a.tokenId), bidder = getAddress(a.bidder);
        this.add(25, prev && prev.bidder === bidder ? a.amount - prev.amount : a.amount);
        this.topBid.set(a.tokenId, { bidder, amount: a.amount });
        break;
      }
      case "market.BidRefunded": this.add(26, a.amount); break;
      case "market.AuctionCancelled": this.topBid.delete(a.tokenId); break;
      case "bank.SetOffPaid": if (held !== `${a.tokenId}:${a.amount}`) { this.add(27, a.amount); this.credit(a.holder, a.amount); } break;
      case "market.RefundClaimed": this.add(28, a.amount); break;
    }
  }

  inflow() { return this.money[0] + this.money[25]; }
  outflow() { return OUTFLOWS.reduce((s, i) => s + this.money[i], 0n); }
}

export { Payee };

// =====================================================================================
// The census
// =====================================================================================

export type Stage =
  | "requested" | "claimed" | "watchdog" | "flow" | "for-sale" | "auction" | "escrow" | "active" | "blocked"
  | "ending" | "complete" | "ended";

export type Row = {
  rid: number; country: number; land: number; term: number; score: number; status: number; endReason: number;
  step: number; tokenId: bigint; stage: Stage; guardian: Address; verifier: Address;
  cstatus?: number; termStart?: number; termEnd?: number; edition?: number; released?: number; total?: number;
  verifiedThrough?: number; balance?: bigint; frozen?: boolean; halted?: boolean; pool?: bigint;
  challenged?: boolean; windowOpen?: boolean; windowAction?: number; price?: bigint; owner?: Address;
  /** TR3 over the whole term if nothing changes (the platform's "mint capacity"), and the Trust Admin it sits under. */
  projected?: bigint; holder?: Address;
  /** TR3 accrued since the last release, at the score in force (Tree.rewardOf's pending). */
  accruing?: bigint;
};

export type Census = {
  /** `placed`: the TR3 given to land placed in the editions so far (TR3 Model 4: each edition's room is in TR3). */
  t: number; block: bigint; rows: Row[]; edition: number; placed: bigint; tr3Supply: bigint; gtas: number;
  registryBal: bigint; marketBal: bigint; bankBal: bigint; poolBal: bigint; registryHeld: bigint; marketHeld: bigint;
  bankHeld: bigint; poolHeld: bigint;
  /** EcoDeeds' balance, and the fees 3-5 its requests record as not yet paid out or refunded. */
  deedsBal: bigint; deedsHeld: bigint;
  inv: boolean[]; counts: Record<Stage, number>;
  /** Requests whose instalments run ahead of their verifications or past their term (invariant 4). */
  bad: string[];
  /** The platform's home-page indicators: the sale prices of the EFTs sold and still standing, how many, the TR3
   *  those lands will mint over their terms, and the open edition's room: the TR3 still to place before it fills. */
  marketCap: bigint; sold: number; soldProjected: bigint; tillNextEdition: bigint;
  /** TR3 the covenants have accrued since their last release, at the EcoScore in force (each released at its
   *  next passing re-verification), and TR3 released but not yet claimed. */
  tr3Accruing: bigint; tr3Owed: bigint;
  /** The open edition's size in square-metre-years; the TR3 the records and gems hold (TR3 Model 4 §6), and what
   *  stones have committed to land and not yet minted or returned. */
  capacity: bigint; held: bigint; committed: bigint;
  /** Lands verified and waiting for their place, in turn (Model 4 §3). */
  waiting: number;
};

/** Sold and still standing: not blocked, not cancelled (the platform's market cap counts these). */
export const standingSale = (r: Row) => (r.price ?? 0n) > 0n && r.termStart !== undefined && r.termStart !== 0
  && (r.cstatus === CovenantStatus.ACTIVE || r.cstatus === CovenantStatus.CLOSED);

/** Coins sent straight to purses (strayPct), which no event reports: the live checks allow for at most this much. The full
 *  audit accounts for them to the unit, purse by purse. */
export const strayCoins = { total: 0n };
const within = (actual: bigint, recorded: bigint) => actual >= recorded && actual - recorded <= strayCoins.total;

export const INVARIANTS = [
  "The Registry and EcoDeeds hold exactly the fees their requests record",
  "The Market holds exactly the prices of the sales settling; the Bank its instalment balances and withheld shares",
  "EcoChallenge holds exactly its review pools",
  "No instalment runs ahead of a verification, nor past the term",
  "TR3 supply equals what was minted to patrons, guardians and referrers",
  "Every unit paid in was paid out to someone, or is still held",
  "Every TR3 of the 320,000,000 is in an edition not yet open, room, placed and not yet active, unstreamed, owed, minted, held by the records and gems, or committed to an overcharge (TR3 Model 4 §10)",
];

type Part = { row: Row; registry: bigint; deeds: bigint; market: bigint; bank: bigint; pool: bigint; ok: boolean; token: boolean; why?: string };
/** A finished request's last reading: once done, nothing about it changes, so it is not read again. */
const finalParts = new Map<number, Part>();
export function resetCensus() { finalParts.clear(); }

async function readOne(rid: number, done: boolean, at: (c: any, fn: string, args?: unknown[]) => Promise<any>, ledger: Ledger, t: number): Promise<Part> {
  const r = await at("registry", "getRequest", [BigInt(rid)]);
  const status = Number(r.status);
  const step = status === RequestStatus.IN_FLOW ? Number((await at("registry", "stepContext", [BigInt(rid)])).step) : 0;
  let stage: Stage = status === RequestStatus.OPEN ? "requested" : status === RequestStatus.CLAIMED ? "claimed"
    : status === RequestStatus.VERIFIED ? "watchdog" : status === RequestStatus.IN_FLOW ? "flow" : "ended";
  if (status === RequestStatus.ENDED && Number(r.endReason) === 7) stage = done ? "complete" : "active";
  const row: Row = {
    rid, country: Number(r.country), land: Number(r.landUnits), term: Number(r.termYears), score: Number(r.ecoScore),
    status, endReason: Number(r.endReason), step, tokenId: r.tokenId, stage, guardian: r.guardian, verifier: r.verifier,
    challenged: r.challengeId !== 0n,
  };
  const f = await at("deeds", "feesOf", [BigInt(rid)]);
  const part: Part = {
    row, registry: r.verifierShare + r.attestationFee + r.judgmentFee, deeds: BigInt(f.power) + BigInt(f.agreement) + BigInt(f.registration),
    market: 0n, bank: 0n, pool: 0n, ok: true, token: false,
  };
  if (r.tokenId === 0n) return part;
  const tid = r.tokenId;
  const [c, a, settling, pool, auction, w, undecided, owner, reward, holder] = await Promise.all([
    at("core", "getCovenant", [tid]), at("bank", "getAccount", [tid]), at("market", "inSettlement", [tid]),
    at("challenge", "poolBalance", [tid]), at("market", "hasAuction", [tid]), at("challenge", "getWindow", [tid]),
    at("challenge", "hasUndecidedChallenge", [tid]), at("token", "ownerOf", [tid]).catch(() => null),
    at("tree", "rewardOf", [tid]).catch(() => null), at("core", "holderOf", [tid]).catch(() => null),
  ]);
  const [settlement, halted] = await Promise.all([
    settling ? at("market", "getSettlement", [tid]) : null,
    Number(c.termStart) !== 0 ? at("challenge", "releasesHalted", [tid]) : false,
  ]);
  part.token = true;
  part.bank = a.balance;
  // the Market holds a settling sale's price, and a live auction's escrowed top bid
  part.market = (settlement ? settlement.price : 0n) + (auction ? (await at("market", "getAuction", [tid])).highestBid : 0n);
  part.pool = pool;
  // the End Date releases what is left, verified or not (closeTerm after the grace): only an ended term may be ahead
  const ended = Number(c.status) === CovenantStatus.ENDED;
  part.ok = !((a.released > c.verifiedThrough && !ended) || c.verifiedThrough > a.totalReleases || a.released > a.totalReleases);
  if (!part.ok) part.why = `#${rid}: released ${a.released}, verified through ${c.verifiedThrough}, of ${a.totalReleases}, status ${Number(c.status)}`;
  Object.assign(row, {
    cstatus: Number(c.status), termStart: Number(c.termStart), termEnd: Number(c.termEnd), edition: Number(c.edition),
    released: Number(a.released), total: Number(a.totalReleases), verifiedThrough: Number(c.verifiedThrough),
    balance: a.balance, frozen: Number(a.holds) !== 0, halted, pool, verifier: c.verifier, guardian: c.guardian,
    windowOpen: Number(w.openedAt) !== 0 && !w.settled, windowAction: Number(w.action),
    challenged: row.challenged || undecided, price: a.price || settlement?.price || ledger.price.get(rid), owner: owner ?? undefined,
    projected: reward?.allocation === undefined ? undefined : (reward.allocation * BigInt(c.ecoScore)) / 100n, holder: holder ?? undefined,
    accruing: reward?.pending ?? 0n,
  });
  const cs = Number(c.status);
  if (row.status !== RequestStatus.ENDED || row.endReason === 7) {
    if (cs === CovenantStatus.BLOCKED) row.stage = "blocked";
    else if (settling) row.stage = "escrow";
    else if (cs === CovenantStatus.MINTED) row.stage = auction ? "auction" : "for-sale";
    else if (cs === CovenantStatus.ACTIVE && row.stage !== "complete") row.stage = t >= Number(c.termEnd) ? "ending" : "active";
    else if (cs === CovenantStatus.ENDED) row.stage = done ? "complete" : "ending";
    else if (cs === CovenantStatus.CANCELLED || cs === CovenantStatus.CLOSED) row.stage = done ? "ended" : "ending";
  }
  if (row.status === RequestStatus.ENDED && row.endReason !== 7 && cs === CovenantStatus.BLOCKED) row.stage = "blocked";
  return part;
}

export async function census(requests: number[], done: Set<number>, ledger: Ledger, block: bigint, t: number): Promise<Census> {
  const at = (c: any, fn: string, args: unknown[] = []) => read(c, fn, args, block);
  const parts = await Promise.all(requests.map(async (rid) => {
    const cached = finalParts.get(rid);
    if (cached) return cached;
    const p = await readOne(rid, done.has(rid), at, ledger, t);
    if (done.has(rid)) finalParts.set(rid, p);
    return p;
  }));
  let [registryBal, marketBal, bankBal, poolBal, deedsBal, supply, mp, mg, mr, cur, gtas, nextToken, sb, maxSupply, waiting, ...eds] = await Promise.all([
    at("usdt", "balanceOf", [addr.registry]), at("usdt", "balanceOf", [addr.market]), at("usdt", "balanceOf", [addr.bank]),
    at("usdt", "balanceOf", [addr.challenge]), at("usdt", "balanceOf", [addr.deeds]),
    at("tree", "totalSupply"), at("tree", "mintedToPatrons"), at("tree", "mintedToGuardians"), at("tree", "mintedToReferrers"),
    at("editions", "currentEdition"), at("governance", "getGTAs"), at("token", "nextTokenId"),
    at("lens", "supply"), at("tree", "MAX_SUPPLY"), at("lens", "waiting"),
    ...Array.from({ length: 32 }, (_, i) => at("editions", "editionOf", [i + 1])),
  ]);
  // V12.1, the vault: the money sits in one purse a land. What each contract held before is now the vault's ledger for
  // its part -- fees 1, 2 and 6 the Registry's, 3-5 EcoDeeds', the bids the Market's, the escrow and withheld shares the
  // Bank's, the pools EcoChallenge's -- and every purse must hold exactly what the vault booked for it
  let pursesOk = true;
  if (VAULT) {
    const fee = (rid: number, k: number) => at("vault", "feeLeft", [BigInt(rid), k]) as Promise<bigint>;
    const perReq = await Promise.all(requests.map(async (rid) => {
      const [f0, f2, f6, f3, f4, f5, purse] = await Promise.all([fee(rid, 0), fee(rid, 2), fee(rid, 6), fee(rid, 3), fee(rid, 4), fee(rid, 5), at("vault", "purseOf", [BigInt(rid)])]);
      const [bal, booked] = await Promise.all([at("usdt", "balanceOf", [purse]), at("vault", "booked", [purse])]);
      return { reg: f0 + f2 + f6, deeds: f3 + f4 + f5, ok: within(bal as bigint, booked as bigint) };
    }));
    const tids = Array.from({ length: Math.max(Number(nextToken) - 1, 0) }, (_, i) => BigInt(i + 1));
    const perTok = await Promise.all(tids.map(async (tid) => {
      const [bids, e, pool] = await Promise.all([at("vault", "bidTotal", [tid]), at("vault", "escrowOf", [tid]), at("vault", "poolOf", [tid])]);
      return { bids: bids as bigint, bank: BigInt(e.balance) + BigInt(e.heldHolder), pool: pool as bigint };
    }));
    registryBal = perReq.reduce((x, r) => x + r.reg, 0n);
    deedsBal = perReq.reduce((x, r) => x + r.deeds, 0n);
    pursesOk = perReq.every((r) => r.ok);
    marketBal = perTok.reduce((x, r) => x + r.bids, 0n);
    bankBal = perTok.reduce((x, r) => x + r.bank, 0n);
    poolBal = perTok.reduce((x, r) => x + r.pool, 0n);
  }
  // the TR3 given to land placed across the editions (sold or not), and the open edition's room
  const placed: bigint = eds.reduce((x: bigint, e: any) => x + BigInt(e.placed), 0n);
  const open = Number(cur) >= 1 && Number(cur) <= 32 ? eds[Number(cur) - 1] : null;
  const held = await Promise.all([...ledger.heldFor].map((h) => at("bank", "heldForSuccessor", [h])));
  const bad: string[] = [];
  if (!pursesOk) bad.push("a purse does not hold what the vault booked");
  let registryHeld = 0n, deedsHeld = 0n, marketHeld = 0n, bankHeld = held.reduce((x: bigint, y: bigint) => x + y, 0n), poolHeld = 0n, ok3 = true, tokens = 0;
  for (const p of parts) {
    registryHeld += p.registry; deedsHeld += p.deeds; marketHeld += p.market; bankHeld += p.bank; poolHeld += p.pool;
    if (!p.ok) { ok3 = false; if (p.why) bad.push(p.why); }
    if (p.token) tokens++;
  }
  const rows = parts.map((p) => p.row);
  // the supply identity, exact (Model 4 §10)
  const whole = sb.unallocated + sb.openRoom + sb.roomAfter32 + sb.placedOpen + sb.unstreamed + sb.owed + sb.minted + sb.held + sb.committed;
  const inv = [
    registryBal === registryHeld && deedsBal === deedsHeld && pursesOk,
    within(marketBal, marketHeld) && bankBal === bankHeld,
    poolBal === poolHeld,
    ok3 && Number(nextToken) - 1 === tokens,
    supply === mp + mg + mr,
    within(ledger.outflow() + registryBal + deedsBal + marketBal + bankBal + poolBal, ledger.inflow()),
    whole === maxSupply && sb.minted === supply,
  ];
  const counts = {} as Record<Stage, number>;
  for (const r of rows) counts[r.stage] = (counts[r.stage] ?? 0) + 1;
  let marketCap = 0n, sold = 0, soldProjected = 0n, tr3Accruing = 0n;
  for (const r of rows) tr3Accruing += r.accruing ?? 0n;
  for (const r of rows) if (standingSale(r)) { marketCap += r.price!; sold++; soldProjected += r.projected ?? 0n; }
  const capacity: bigint = open ? BigInt(open.capacity) : 0n;
  return {
    t, block, rows, edition: Number(cur), placed, tr3Supply: supply, gtas: gtas.length, capacity, held: sb.held, committed: sb.committed,
    waiting: (waiting as readonly bigint[]).length,
    registryBal, marketBal, bankBal, poolBal, registryHeld, marketHeld, bankHeld, poolHeld, deedsBal, deedsHeld, inv, counts, bad,
    marketCap, sold, soldProjected, tillNextEdition: open ? BigInt(open.room) : 0n, tr3Accruing, tr3Owed: sb.owed,
  };
}
