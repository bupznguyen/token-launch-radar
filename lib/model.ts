// The Launch Radar model: one sealed snapshot of the protocol universe in, one ranked board out.
//
// The board ranks protocols that record no token yet by what a launch would be worth if the
// protocol's record stayed as it is. The value is not asserted from a list of names; it is read
// off the snapshot itself, in three moves:
//
//   1. Peer multiple. The snapshot also carries protocols whose token already trades. For each
//      of them the market's own verdict is mcap / TVL. A category's multiple is the median of
//      that ratio across the category's traded protocols (each ratio clipped to [0.01, 4] so one
//      broken print cannot rule a category), shrunk toward the market-wide median by sample
//      size: multiple = (n x category median + 6 x market median) / (n + 6). A category with
//      few traded peers borrows the market's verdict; one with many keeps its own.
//   2. Momentum. A protocol whose TVL grew over the last seven days is worth more than the same
//      TVL standing still: momentum = 1 + clamp(change_7d, -40, +60) / 100 x 0.6, so a +10%
//      week multiplies value by 1.06 and a -10% week by 0.94. Unreported growth counts as 1.
//   3. Maturity. A protocol DefiLlama has tracked for years, still with no token, has a record
//      a launch can be priced on; one listed last month has mostly a promise:
//      maturity = 0.80 + 0.30 x min(age_days, 1460) / 1460, from 0.80 at listing to 1.10 at
//      four years. An unreported listing date counts as 1.00, neither trusted nor punished.
//
//   implied_value_usd = round(TVL x category multiple x momentum x maturity), at least 1.
//
// The same function scores every row. No protocol's name is ever read by the model.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** The model's constants, stated on the dashboard so a reader can re-derive any row. */
export const MODEL = {
  ratio_clip_lo: 0.01,
  ratio_clip_hi: 4,
  shrink_prior: 6,
  momentum_weight: 0.6,
  momentum_floor: -40,
  momentum_cap: 60,
  maturity_base: 0.8,
  maturity_range: 0.3,
  maturity_days: 1460,
  unknown_age_factor: 1,
  version: 'peer-multiple-1',
} as const;

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all: no market cap, no CoinGecko id, no symbol. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** One traded peer's market verdict, clipped so a single broken print cannot rule a category. */
function peerRatio(p: SnapshotProtocol): number | null {
  if (p.mcap_usd === null || p.tvl_usd <= 0) return null;
  const r = p.mcap_usd / p.tvl_usd;
  return Math.min(MODEL.ratio_clip_hi, Math.max(MODEL.ratio_clip_lo, r));
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A category's peer evidence: how many traded protocols, their median verdict, the multiple used. */
export interface CategoryMultiple {
  category: string;
  peers: number;
  median_ratio: number | null;
  multiple: number;
}

/** The peer table the model prices from: the market median, and every category's shrunk multiple. */
export interface PeerTable {
  market_median: number;
  market_median_raw: number;
  peer_count: number;
  categories: CategoryMultiple[];
  byCategory: Map<string, CategoryMultiple>;
}

/** Build the peer table from the snapshot's traded protocols alone. */
export function buildPeerTable(snapshot: Snapshot): PeerTable {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    const r = peerRatio(p);
    if (r === null) continue;
    all.push(r);
    const key = p.category ?? '(uncategorised)';
    const list = ratiosByCategory.get(key);
    if (list === undefined) ratiosByCategory.set(key, [r]);
    else list.push(r);
  }
  const marketMedianRaw = all.length > 0 ? median(all) : 0;
  const categories: CategoryMultiple[] = [...ratiosByCategory.entries()]
    .map(([category, ratios]) => {
      const med = median(ratios);
      // Pricing uses the full-precision multiple; only the displayed median is rounded.
      const multiple = (ratios.length * med + MODEL.shrink_prior * marketMedianRaw) / (ratios.length + MODEL.shrink_prior);
      return { category, peers: ratios.length, median_ratio: round4(med), multiple };
    })
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  return { market_median: round4(marketMedianRaw), market_median_raw: marketMedianRaw, peer_count: all.length, categories, byCategory: new Map(categories.map((c) => [c.category, c])) };
}

/** The breakdown of one protocol's implied value, every factor named so the page can show its work. */
export interface Valuation {
  implied: number;
  multiple: number;
  category_peers: number;
  momentum: number;
  maturity: number;
  age_days: number | null;
}

/** Price one pre-token protocol from its own record and the peer table. */
export function valueProtocol(p: SnapshotProtocol, asOf: string, peers: PeerTable): Valuation {
  const cat = peers.byCategory.get(p.category ?? '(uncategorised)');
  const multiple = cat === undefined ? peers.market_median_raw : cat.multiple;
  const growth = p.change_7d === null ? 0 : Math.min(MODEL.momentum_cap, Math.max(MODEL.momentum_floor, p.change_7d));
  const momentum = 1 + (growth / 100) * MODEL.momentum_weight;
  const age = ageDays(asOf, p.listed_at);
  const maturity = age === null ? MODEL.unknown_age_factor : MODEL.maturity_base + (Math.min(age, MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_range;
  // The implied value is priced at full precision; the factors a row reports are rounded for display.
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * momentum * maturity));
  return { implied, multiple: round4(multiple), category_peers: cat === undefined ? 0 : cat.peers, momentum: round4(momentum), maturity: round4(maturity), age_days: age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word that marks a wrapped or staked product of something else, in any case. */
const DERIVATIVE_WORD = /\b(wrapped|staked|staking)\b/i;

/** Names that begin with an exchange's name are that exchange's product, not a launch candidate. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Categories that name a product of another protocol or an exchange itself, never a launch of its own. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/**
 * Whether the radar may rank a protocol below the watchlist floor. The test is the watchlist's
 * own, minus its TVL floor and its parent-protocol field (which the snapshot does not carry):
 * the protocol records no token, its category is not a wrapped, staked or bridged product line
 * or an exchange, and its name carries no version marker, no whole word wrapped, staked or
 * staking, and no exchange's name at its head. This is what keeps the likes of WBTC (a Bridge
 * record whose token trades elsewhere) off a board of launches still to come. The watchlist
 * itself is always taken whole, exactly as the snapshot names it.
 */
export function isCandidate(p: SnapshotProtocol): boolean {
  return recordsNoToken(p) && !PRODUCT_CATEGORIES.has(p.category ?? '') && !VERSIONED.test(p.name) && !DERIVATIVE_WORD.test(p.name) && !EXCHANGE_PREFIX.test(p.name);
}

/** What one network round trip roughly costs a farmer, by the chain the position lives on. */
function feeFor(chain: string): { one: string; weekly: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { one: 'about $6 of gas', weekly: 'about $6 of gas a week' };
  if (c === 'solana') return { one: 'under $0.05 of network fees', weekly: 'under $0.25 of network fees a week' };
  if (/(arbitrum|base|optimism|zksync|linea|scroll|mantle|polygon|blast|mode|taiko|bsc|binance|avax|avalanche|gnosis|fantom|sonic|berachain|monad|hyperevm|soneium|unichain|world chain|ink|cronos|celo|moonbeam|aurora|kava|metis|bob|fraxtal|zircuit|sei|aptos|sui|near|tron|ton|cardano|algorand|stellar|eos|tezos|cosmos|osmosis|injective|flare|rootstock|bitcoin|lightning|stacks|icp|hedera|filecoin|arweave|kaspa|pulsechain|core|merlin|bitlayer|hemi|abstract|apechain|katana|sophon|fuel|starknet|loopring|immutable|ronin|wax|wemix|klaytn|oasis|harmony|iotex|velas|syscoin|telos|meter|findora|theta|elrond|multiversx|radix|aleph|zilliqa|icon|aeternity|ontology|vechain|qtum|waves|digibyte|ravencoin|komodo|horizen|beam|grin|mimblewimble)/.test(c)) {
    return { one: 'under $1 of network fees', weekly: 'under $2 of network fees a week' };
  }
  return { one: 'about $2 of network fees', weekly: 'about $4 of network fees a week' };
}

/** How much capital one farm position needs, from the protocol's own TVL: bigger pools, bigger tickets. */
function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 500;
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 250_000_000) return 150;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

/** How many weeks to stay active, from the protocol's age: younger records earn longer windows. */
function weeksFor(age: number | null): number {
  if (age === null) return 6;
  if (age < 180) return 8;
  if (age < 365) return 6;
  if (age < 730) return 5;
  return 4;
}

/** The two things a farmer actually does with a protocol of this kind: the main position, then the second verb. */
function actionsFor(p: SnapshotProtocol, chain: string, capital: number): { main: string; second: string } {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateralized')) {
    return {
      main: `Supply $${capital} of USDC as collateral in ${n} on ${chain}, so the wallet carries a live lending position`,
      second: `Borrow about $${Math.round(capital / 5)} against the collateral, hold it a few days, then repay in full so the borrow and the repayment both register`,
    };
  }
  if (c.includes('dex') || c.includes('derivative') || c.includes('perpetual') || c.includes('options')) {
    return {
      main: `Trade $${capital} of volume through ${n} on ${chain}, split across at least three separate swaps or one small hedged position`,
      second: `Add $${Math.round(capital / 2)} of liquidity to one of ${n}'s pools and leave it in place`,
    };
  }
  if (c.includes('bridge')) {
    return {
      main: `Bridge $${capital} of USDC from Ethereum to ${chain} through ${n}, then spend or deposit the bridged funds at the far end instead of bridging straight back`,
      second: `Make one more bridge trip in the opposite direction a week later, so the wallet shows two-way use rather than a single pass`,
    };
  }
  if (c.includes('staking') || c.includes('restaking') || c.includes('restaked')) {
    return {
      main: `Stake $${capital} of the chain's staking asset through ${n} on ${chain} and keep the receipt position open`,
      second: `Claim or compound the staking rewards once, so the wallet shows an ongoing staking relationship rather than a single deposit`,
    };
  }
  if (c.includes('stable') || c.includes('cdp')) {
    return {
      main: `Mint or deposit $${capital} of the stable asset ${n} issues on ${chain}, and hold the balance in the farming wallet`,
      second: `Use the stable asset once inside ${n}'s own app, for example in its savings or stability pool, so both sides of the product see the wallet`,
    };
  }
  if (c.includes('rwa')) {
    return {
      main: `Deposit $${capital} into ${n}'s yield product on ${chain} and hold the position shares in the farming wallet`,
      second: `Let one full yield period pass, then claim the yield so the holding period is visible on chain`,
    };
  }
  if (c.includes('launchpad') || c.includes('ido')) {
    return {
      main: `Register the wallet with ${n} on ${chain} and complete whatever staking or hold requirement its next sale sets, up to $${capital}`,
      second: `Take part in one live sale or waitlist round, even a small one, so the wallet is on the participant list`,
    };
  }
  if (c.includes('prediction')) {
    return {
      main: `Fund $${capital} on ${n} and place one position in a market that settles within the month`,
      second: `Settle or close the position when its market resolves, so the wallet shows a completed round trip`,
    };
  }
  if (c.includes('insurance')) {
    return {
      main: `Buy $${capital} of cover from ${n} on ${chain} for a position you actually hold, and keep the policy to expiry`,
      second: `Renew or extend the cover once when it lapses, so the wallet shows continuing use`,
    };
  }
  if (c.includes('yield') || c.includes('allocator') || c.includes('curator') || c.includes('vault')) {
    return {
      main: `Deposit $${capital} into a ${n} vault on ${chain} and keep the vault shares in the farming wallet`,
      second: `After the first yield lands, add a small top-up of about $${Math.round(capital / 5)} so the position grows in more than one step`,
    };
  }
  if (c.includes('nft') || c.includes('gaming') || c.includes('game')) {
    return {
      main: `Spend up to $${capital} inside ${n} on ${chain} on the assets or entries its own app sells, from the farming wallet`,
      second: `Use what you bought in the app itself, a session or a listing, so the wallet shows play and not just a purchase`,
    };
  }
  return {
    main: `Deposit $${capital} of USDC into ${n}'s main product on ${chain} and keep the position open`,
    second: `Repeat the deposit once more, about $${Math.round(capital / 5)}, a week later, so the wallet's activity spans more than one session`,
  };
}

/**
 * A protocol's farm plan: six steps, each an action with its cost and its time, derived from the
 * protocol's own record (category, first chain, TVL, age) and from nothing else.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const fees = feeFor(chain);
  const capital = capitalFor(p.tvl_usd);
  const weeks = weeksFor(age);
  const { main, second } = actionsFor(p, chain, capital);
  const multi = p.chains.length > 1 ? ` It runs on ${p.chains.length} chains; if fees bite, the same position on ${p.chains[1]} costs less.` : '';
  return [
    `Set up one fresh wallet for this farm and fund it on ${chain} with the position money plus a fee buffer; keep the seed phrase offline and never reuse the wallet elsewhere. Cost: ${fees.one} to fund. Time: 10 minutes.`,
    `${main}. Cost: $${capital} of capital and ${fees.one}. Time: 15 minutes to set up.`,
    `${second}. Cost: ${fees.one}. Time: 10 minutes.`,
    `Stay active for ${weeks} weeks: one small qualifying action a week (a deposit, a claim, a vote or a top-up) so the wallet appears in several weekly snapshots, not one.${multi} Cost: ${fees.weekly}. Time: 10 minutes a week.`,
    `Hold the position for the full ${weeks} weeks before withdrawing anything; an early exit is the pattern points systems most often disqualify. Cost: the $${capital} stays deployed and is not spendable meanwhile. Time: ${weeks} weeks.`,
    `Watch ${p.name}'s own site and verified channels for a points or rewards page, and claim only from a link the protocol itself publishes; never pay a fee to claim and never sign a claim on a look-alike site. Cost: nothing to check. Time: 10 minutes a week.`,
  ];
}

/** One row of board.json: the gate's fields, plus the record the dashboard's detail view shows. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    category_peers: number;
    momentum_multiplier: number;
    maturity_multiplier: number;
  };
  farm_steps: string[];
}

/** A protocol whose token already trades: the market's own value, shown apart from the board. */
export interface LiveRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}

/** Everything the dashboard renders: the board, the live set, the peer table and the model. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  scanned: number;
  peer_count: number;
  market_median: number;
  watchlist_size: number;
  board_size: number;
  categories: CategoryMultiple[];
  rows: BoardRow[];
  live: LiveRow[];
}

/** The board: every watchlist protocol, plus every other rankable pre-token protocol in the snapshot. */
export function buildBoard(snapshot: Snapshot, peers: PeerTable): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const chosen = snapshot.protocols.filter((p) => watch.has(p.slug) || isCandidate(p));
  const scored = chosen.map((p) => ({ p, v: valueProtocol(p, snapshot.as_of, peers) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.v.age_days,
    on_watchlist: watch.has(s.p.slug),
    implied_value_usd: s.v.implied,
    model: {
      category_multiple: s.v.multiple,
      category_peers: s.v.category_peers,
      momentum_multiplier: s.v.momentum,
      maturity_multiplier: s.v.maturity,
    },
    farm_steps: farmSteps(s.p, s.v.age_days),
  }));
}

/** The traded set, by market cap: the board's contrast, never mixed into its ranks. */
export function liveRows(snapshot: Snapshot, limit = 24): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
    .slice(0, limit)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
    }));
}

/** Board and dashboard data from one snapshot, priced by one peer table. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const peers = buildPeerTable(snapshot);
  const board = buildBoard(snapshot, peers);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL.version,
    scanned: snapshot.protocols.length,
    peer_count: peers.peer_count,
    market_median: peers.market_median,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    categories: peers.categories,
    rows: board,
    live: liveRows(snapshot),
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, values, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set<string>();
  for (const r of board) {
    if (slugs.has(r.slug)) return `slug ${r.slug} appears twice`;
    slugs.add(r.slug);
  }
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `slug ${r.slug} is not in the snapshot`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `rank ${byRank[i]!.rank} outvalues rank ${byRank[i - 1]!.rank}`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'every row shares one implied value';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has no name`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
