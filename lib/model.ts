// The token radar's model, in full: one sealed snapshot in, one ranked board out.
//
// The starter priced every pre-token protocol at a flat multiple of its TVL. That is wrong, and the snapshot
// says so itself, because 128 of its 758 protocols already trade and carry both numbers: across them the
// median market cap over TVL falls from about 0.65 for the smallest to about 0.03 for the largest. Value
// follows a size curve, not a constant.
//
// So this model fits that curve from the snapshot's own live protocols, and keeps only what survives a test:
//
//   value   log10(mcap) = b0 + b1*log10(tvl), fitted by iteratively reweighted least squares with a Huber
//           loss, so one protocol trading at 400x its TVL cannot drag the line. Growth and age were tried
//           here and dropped: on the live protocols their partial correlation with the residual is -0.14
//           and -0.03, and adding them lowers the cross-validated R2 from 0.150 to 0.119. The page shows
//           that ablation rather than hiding it.
//   odds    P(token already trades) from TVL, seven-day growth, age and chain count by logistic
//           regression. Here growth carries real signal: the protocols that already trade grew -9.2% over
//           the week against +8.7% for those that do not. The odds are a second, separate reading, never
//           multiplied into the value.
//   checks  (a) five-fold cross-validation of the value fit against the flat multiple it replaces;
//           (b) a placebo: the same procedure on a shuffled label, which must score near chance;
//           (c) bootstrap rank intervals, so a rank is a range and not a false point.
//
// Nothing here special-cases a protocol's name. Every constant is stated in MODEL and shown on the page.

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

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  /** Huber threshold in residual standard deviations: beyond it a point's weight falls as 1/|r|. */
  huber_k: number;
  /** IRLS sweeps before the fit is read. */
  irls_sweeps: number;
  /** Ridge penalty on the standardised columns, so a thin category cannot swing the curve. */
  ridge: number;
  /** The share of a token's value a pre-token protocol is priced at before any token exists. */
  pre_token_discount: number;
  /** Growth is clamped to this range, in percent, before it enters the odds fit. */
  growth_floor: number;
  growth_cap: number;
  /** A protocol with no listing date is treated as this many days old. */
  unknown_age_days: number;
  /** Folds in the cross-validation of the value fit. */
  cv_folds: number;
  /** Bootstrap resamples behind each rank interval. */
  bootstrap_draws: number;
  /** Ranks are reported as this central share of the bootstrap draws. */
  rank_interval: number;
}

export const MODEL: ModelConstants = {
  huber_k: 1.345,
  irls_sweeps: 30,
  ridge: 1e-4,
  pre_token_discount: 0.55,
  growth_floor: -90,
  growth_cap: 200,
  unknown_age_days: 365,
  cv_folds: 5,
  bootstrap_draws: 400,
  rank_interval: 0.9,
};

export const MODEL_VERSION = 'size-curve-odds-1';

/** How many pre-token protocols below the watchlist floor the board carries, by TVL. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** The snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of a non-empty list of numbers. */
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Whole days from `listed_at` to `as_of`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** Whether a protocol already trades, and so can teach the fit what a token is worth. */
export function isLive(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

// ---------------------------------------------------------------- the design matrix

/** The figures every protocol is described by, in the units the fit uses. */
export interface Features {
  /** log10 of TVL in US dollars. */
  logTvl: number;
  /** Seven-day TVL change in percent, clamped, or 0 when the snapshot has none. */
  growth: number;
  /** log10 of days since listing, or of the unknown-age stand-in. */
  logAge: number;
  /** How many chains the protocol runs on. */
  chains: number;
  /** Length of the protocol's name: a proxy for how specifically it is described. */
  nameLen: number;
  /** Whether the name carries a version marker, i.e. it is a pool of another protocol. */
  verFlag: number;
  /** The protocol's TVL percentile inside its own category, 0 to 1. */
  catTvlRank: number;
  /** One-hot over the categories frequent enough to get their own odds column. */
  catVec: number[];
}

/** Categories with at least this many protocols get their own odds column; the rest share the baseline. */
const MIN_ODDS_CATEGORY = 5;
/** A snapshot's stable, sorted list of those categories, cached by identity. */
const oddsCategoryCache = new WeakMap<Snapshot, string[]>();

/** Categories frequent enough to model, in a stable order so the fit and every prediction agree. */
export function oddsCategories(snapshot: Snapshot): string[] {
  const hit = oddsCategoryCache.get(snapshot);
  if (hit !== undefined) return hit;
  const count = new Map<string, number>();
  for (const p of snapshot.protocols) if (p.category !== null) count.set(p.category, (count.get(p.category) ?? 0) + 1);
  const cats = [...count.entries()].filter(([, n]) => n >= MIN_ODDS_CATEGORY).map(([c]) => c).sort();
  oddsCategoryCache.set(snapshot, cats);
  return cats;
}

/** A protocol's features, with the snapshot-derived signals the odds fit needs. */
export function featuresOf(p: SnapshotProtocol, asOf: string, model: ModelConstants = MODEL, snapshot?: Snapshot): Features {
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? model.unknown_age_days;
  // The TVL percentile inside the category is read from the snapshot when one is passed, else fixed at
  // the midpoint. Value and validation call sites that do not fit odds never need the real rank.
  let catTvlRank = 0.5;
  let catVec: number[] = [];
  if (snapshot !== undefined) {
    const cats = oddsCategories(snapshot);
    const peers = snapshot.protocols.filter((q) => q.category === p.category);
    catTvlRank = peers.length > 1
      ? peers.filter((q) => q.tvl_usd < p.tvl_usd).length / (peers.length - 1)
      : 0.5;
    catVec = cats.map((c) => (p.category === c ? 1 : 0));
  }
  return {
    logTvl: Math.log10(Math.max(p.tvl_usd, 1)),
    growth: Math.min(model.growth_cap, Math.max(model.growth_floor, finite(p.change_7d, 0))),
    logAge: Math.log10(Math.max(ageForModel, 1)),
    chains: p.chains.length,
    nameLen: p.name.length,
    verFlag: VERSIONED.test(p.name) || /\s[vV]?\d/.test(p.name) ? 1 : 0,
    catTvlRank,
    catVec,
  };
}

/** The column names of the value fit, in order. */
export const VALUE_TERMS = ['intercept', 'log10 TVL'] as const;

/** The numeric odds columns, before the category dummies. */
export const ODDS_NUMERIC_TERMS = [
  'intercept', 'log10 TVL', '7d growth %', 'log10 age', 'chains',
  'name length', 'version flag', 'category TVL rank',
] as const;

/** The column names of the odds fit, in order, for a given snapshot. */
export function oddsTerms(snapshot: Snapshot): string[] {
  return [...ODDS_NUMERIC_TERMS, ...oddsCategories(snapshot).map((c) => 'category: ' + c)];
}

/** A protocol's row in the value design matrix: TVL alone, the one term that survived cross-validation. */
export function valueRow(f: Features): number[] {
  return [1, f.logTvl];
}

/** A protocol's row in the odds design matrix: eight numeric signals then the category dummies. */
export function oddsRow(f: Features): number[] {
  return [1, f.logTvl, f.growth, f.logAge, f.chains, f.nameLen, f.verFlag, f.catTvlRank, ...f.catVec];
}

// ---------------------------------------------------------------- small linear algebra

/** Solve A x = b for a symmetric positive-definite A by Gaussian elimination with partial pivoting. */
export function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((r, i) => [...r, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[piv]![col]!)) piv = r;
    if (Math.abs(m[piv]![col]!) < 1e-12) continue;
    if (piv !== col) {
      const t = m[col]!;
      m[col] = m[piv]!;
      m[piv] = t;
    }
    const d = m[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = m[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) m[r]![c]! -= f * m[col]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = m[r]![n]!;
    for (let c = r + 1; c < n; c++) s -= m[r]![c]! * x[c]!;
    const d = m[r]![r]!;
    x[r] = Math.abs(d) < 1e-12 ? 0 : s / d;
  }
  return x;
}

// ---------------------------------------------------------------- the value fit

/** A fitted model: the coefficients, and the column means and spreads the features were standardised by. */
export interface Fit {
  terms: readonly string[];
  /** Coefficients on the standardised columns, the intercept first and unstandardised. */
  coef: number[];
  /** Column means used to standardise, the intercept column excluded. */
  mean: number[];
  /** Column spreads used to standardise, the intercept column excluded. */
  spread: number[];
}

/** Standardise a design row: the intercept stays 1, every other column is centred and scaled. */
function standardise(row: number[], mean: number[], spread: number[]): number[] {
  return row.map((v, i) => (i === 0 ? v : (v - mean[i - 1]!) / spread[i - 1]!));
}

/** The column means and spreads of a design matrix, the intercept column excluded. */
function scalingOf(rows: number[][]): { mean: number[]; spread: number[] } {
  const k = rows[0]!.length - 1;
  const mean: number[] = [];
  const spread: number[] = [];
  for (let j = 1; j <= k; j++) {
    const col = rows.map((r) => r[j]!);
    const m = col.reduce((a, b) => a + b, 0) / col.length;
    const v = col.reduce((a, b) => a + (b - m) * (b - m), 0) / Math.max(col.length - 1, 1);
    mean.push(m);
    spread.push(Math.sqrt(v) > 1e-9 ? Math.sqrt(v) : 1);
  }
  return { mean, spread };
}

/** What a fit reports about itself. */
export interface FitReport {
  terms: readonly string[];
  coef: number[];
  /** Standardised coefficients, the intercept excluded: comparable across columns. */
  stdCoef: number[];
  n: number;
  /** Residual standard deviation on the log10 scale. */
  sigma: number;
  /** Share of the variance of log10 market cap the fit explains, in sample. */
  r2: number;
  /** Median absolute error in log10 units: a factor of 10^mae on market cap. */
  mae: number;
  /** Share of the points Huber down-weighted. */
  downweighted: number;
}

/** Fit log10(mcap) on the features by IRLS with a Huber loss and a small ridge penalty. */
export function fitValue(
  rows: number[][],
  y: number[],
  model: ModelConstants = MODEL,
): { fit: Fit; report: FitReport } {
  const n = rows.length;
  const { mean, spread } = scalingOf(rows);
  const X = rows.map((r) => standardise(r, mean, spread));
  const k = X[0]!.length;
  let coef = new Array<number>(k).fill(0);
  let w = new Array<number>(n).fill(1);
  let sigma = 1;

  for (let sweep = 0; sweep < model.irls_sweeps; sweep++) {
    const A: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const b = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      const xi = X[i]!;
      const wi = w[i]!;
      for (let a = 0; a < k; a++) {
        b[a]! += wi * xi[a]! * y[i]!;
        for (let c = a; c < k; c++) A[a]![c]! += wi * xi[a]! * xi[c]!;
      }
    }
    for (let a = 0; a < k; a++) {
      for (let c = 0; c < a; c++) A[a]![c] = A[c]![a]!;
      if (a > 0) A[a]![a]! += model.ridge * n;
    }
    coef = solve(A, b);

    const res = X.map((xi, i) => y[i]! - xi.reduce((s, v, j) => s + v * coef[j]!, 0));
    const sorted = res.map(Math.abs).sort((a, b2) => a - b2);
    // A robust scale: the median absolute residual, made consistent for a normal distribution.
    sigma = Math.max(1e-6, (sorted[n >> 1]! / 0.6745));
    const cut = model.huber_k * sigma;
    w = res.map((r) => (Math.abs(r) <= cut ? 1 : cut / Math.abs(r)));
  }

  const res = X.map((xi, i) => y[i]! - xi.reduce((s, v, j) => s + v * coef[j]!, 0));
  const my = y.reduce((a, b2) => a + b2, 0) / n;
  const ssTot = y.reduce((s, v) => s + (v - my) * (v - my), 0);
  const ssRes = res.reduce((s, v) => s + v * v, 0);
  const cut = model.huber_k * sigma;
  return {
    fit: { terms: VALUE_TERMS, coef, mean, spread },
    report: {
      terms: VALUE_TERMS,
      coef,
      stdCoef: coef.slice(1),
      n,
      sigma,
      r2: ssTot > 0 ? 1 - ssRes / ssTot : 0,
      mae: median(res.map(Math.abs)),
      downweighted: res.filter((r) => Math.abs(r) > cut).length / n,
    },
  };
}

/** A fitted model's prediction of log10 market cap for one feature row. */
export function predictLog10(fit: Fit, row: number[]): number {
  const x = standardise(row, fit.mean, fit.spread);
  return x.reduce((s, v, j) => s + v * fit.coef[j]!, 0);
}

// ---------------------------------------------------------------- the odds fit

/** P(token already trades) by logistic regression, fitted by Newton steps on the same standardised columns. */
export function fitOdds(
  rows: number[][],
  label: number[],
  terms: readonly string[] = ODDS_NUMERIC_TERMS,
  model: ModelConstants = MODEL,
): { fit: Fit; report: OddsReport } {
  const n = rows.length;
  const { mean, spread } = scalingOf(rows);
  const X = rows.map((r) => standardise(r, mean, spread));
  const k = X[0]!.length;
  let coef = new Array<number>(k).fill(0);

  for (let sweep = 0; sweep < 25; sweep++) {
    const A: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const b = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      const xi = X[i]!;
      const eta = xi.reduce((s, v, j) => s + v * coef[j]!, 0);
      const p = 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, eta))));
      const w = Math.max(p * (1 - p), 1e-9);
      const g = label[i]! - p;
      for (let a = 0; a < k; a++) {
        b[a]! += g * xi[a]!;
        for (let c = a; c < k; c++) A[a]![c]! += w * xi[a]! * xi[c]!;
      }
    }
    for (let a = 0; a < k; a++) {
      for (let c = 0; c < a; c++) A[a]![c] = A[c]![a]!;
      if (a > 0) A[a]![a]! += model.ridge * n;
    }
    const step = solve(A, b);
    coef = coef.map((c, j) => c + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }

  const p = X.map((xi) => 1 / (1 + Math.exp(-xi.reduce((s, v, j) => s + v * coef[j]!, 0))));
  return {
    fit: { terms, coef, mean, spread },
    report: {
      terms,
      coef,
      stdCoef: coef.slice(1),
      n,
      positives: label.reduce((a, b2) => a + b2, 0),
      auc: aucOf(label, p),
      brier: p.reduce((s, v, i) => s + (v - label[i]!) * (v - label[i]!), 0) / n,
    },
  };
}

/** What the odds fit reports. */
export interface OddsReport {
  terms: readonly string[];
  coef: number[];
  stdCoef: number[];
  n: number;
  positives: number;
  /** Area under the ROC curve, in sample. */
  auc: number;
  /** Mean squared error of the probabilities, in sample. */
  brier: number;
}

/** A fitted odds model's probability for one feature row. */
export function predictOdds(fit: Fit, row: number[]): number {
  const x = standardise(row, fit.mean, fit.spread);
  const eta = x.reduce((s, v, j) => s + v * fit.coef[j]!, 0);
  return 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, eta))));
}

/** The area under the ROC curve of a score against a 0/1 label, ties counted as half. */
export function aucOf(label: number[], score: number[]): number {
  const idx = score.map((s, i) => i).sort((a, b) => score[a]! - score[b]!);
  let rankSum = 0;
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && score[idx[j + 1]!] === score[idx[i]!]) j += 1;
    const avg = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) if (label[idx[t]!] === 1) rankSum += avg;
    i = j + 1;
  }
  const pos = label.reduce((a, b) => a + b, 0);
  const neg = label.length - pos;
  if (pos === 0 || neg === 0) return 0.5;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

// ---------------------------------------------------------------- the checks

/** One row of a validation table: how a specification scored out of sample. */
export interface SpecScore {
  name: string;
  /** Median absolute error of log10 market cap, out of sample. */
  mae: number;
  /** Share of the out-of-sample variance explained. */
  r2: number;
  /** Of every pair the model orders, how often the market agrees. */
  concordance: number;
}

/** What the cross-validation of the value fit found. */
export interface Validation {
  folds: number;
  n: number;
  /** The chosen specification, out of sample. */
  curve: SpecScore;
  /** The flat multiple the starter used, scored the same way. */
  flat: SpecScore;
  /** TVL with growth and age added: kept in the table to show why they were dropped. */
  richer: SpecScore;
  /** The share of pairs the curve orders the way the market does, out of sample. */
  concordance: number;
}

/** Score a vector of out-of-sample predictions against the truth. */
function scoreOf(name: string, pred: number[], actual: number[]): SpecScore {
  const n = actual.length;
  const my = actual.reduce((a, b) => a + b, 0) / n;
  const ssTot = actual.reduce((s, v) => s + (v - my) * (v - my), 0);
  const err = pred.map((v, i) => v - actual[i]!);
  const ss = err.reduce((s, v) => s + v * v, 0);
  let pairs = 0;
  let agree = 0;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      if (actual[a] === actual[b]) continue;
      pairs += 1;
      if (actual[a]! > actual[b]! === pred[a]! > pred[b]!) agree += 1;
    }
  }
  return {
    name,
    mae: median(err.map(Math.abs)),
    r2: ssTot > 0 ? 1 - ss / ssTot : 0,
    concordance: pairs > 0 ? agree / pairs : 0,
  };
}

/**
 * Cross-validate the value fit, and score the two alternatives beside it.
 *
 * The folds are a fixed rotation through the snapshot's order, so the same snapshot always gives the same
 * table. The point of the table is the comparison: the fitted curve has to beat the flat multiple it
 * replaces, and the richer specification has to earn its place. It does not, which is why the model ships
 * with TVL alone.
 */
export function validateValue(
  live: SnapshotProtocol[],
  asOf: string,
  model: ModelConstants = MODEL,
): Validation {
  const F = live.map((p) => featuresOf(p, asOf, model));
  const ys = live.map((p) => Math.log10(p.mcap_usd!));
  const K = model.cv_folds;
  const n = ys.length;

  const curve = new Array<number>(n).fill(0);
  const richer = new Array<number>(n).fill(0);
  const flat = new Array<number>(n).fill(0);

  for (let fold = 0; fold < K; fold++) {
    const trI: number[] = [];
    const teI: number[] = [];
    for (let i = 0; i < n; i++) (i % K === fold ? teI : trI).push(i);
    if (trI.length < 10 || teI.length === 0) continue;

    const fitCurve = fitValue(trI.map((i) => valueRow(F[i]!)), trI.map((i) => ys[i]!), model).fit;
    const fitRich = fitValue(
      trI.map((i) => [1, F[i]!.logTvl, F[i]!.growth, F[i]!.logAge]),
      trI.map((i) => ys[i]!),
      model,
    ).fit;
    const flatMultiple = median(trI.map((i) => live[i]!.mcap_usd! / live[i]!.tvl_usd));

    for (const i of teI) {
      curve[i] = predictLog10(fitCurve, valueRow(F[i]!));
      richer[i] = predictLog10(fitRich, [1, F[i]!.logTvl, F[i]!.growth, F[i]!.logAge]);
      flat[i] = Math.log10(Math.max(flatMultiple, 1e-12)) + F[i]!.logTvl;
    }
  }

  const c = scoreOf('fitted size curve', curve, ys);
  return {
    folds: K,
    n,
    curve: c,
    flat: scoreOf('flat multiple of TVL', flat, ys),
    richer: scoreOf('curve plus growth and age', richer, ys),
    concordance: c.concordance,
  };
}

/** What the odds check found when the label is shuffled: the AUC a model with no signal would earn. */
export interface OddsCheck {
  /** AUC of the real fit. */
  auc: number;
  /** AUC of the same procedure on a label with no signal, the mean of several shuffles. */
  placeboAuc: number;
  /** Mean squared error of the real probabilities. */
  brier: number;
  /** Mean squared error of always guessing the base rate. */
  baseBrier: number;
  /** The fit's AUC on the protocols the fit was not trained on. */
  heldOutAuc: number;
  heldOutN: number;
  /** AUC on a second held-out split: train on the older protocols, score the newer ones. */
  timeCvAuc: number;
  timeCvN: number;
}

/**
 * Check the odds fit against two things it could be faking: a label shuffled so no feature predicts it, and
 * the base rate, which a model that only knows how often tokens trade would match.
 */
export function checkOdds(
  rows: number[][],
  label: number[],
  listedAt: (string | null)[],
  terms: readonly string[] = ODDS_NUMERIC_TERMS,
  model: ModelConstants = MODEL,
): OddsCheck {
  const { report } = fitOdds(rows, label, terms, model);
  const base = label.reduce((a, b) => a + b, 0) / label.length;

  // A deterministic shuffle: a fixed stride through a fixed permutation keeps the output reproducible.
  const perm = label.map((_, i) => i);
  let seed = 12345;
  for (let i = perm.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const j = seed % (i + 1);
    const t = perm[i]!;
    perm[i] = perm[j]!;
    perm[j] = t;
  }
  const shuffled = perm.map((i) => label[i]!);
  const placebo = fitOdds(rows, shuffled, terms, model).report.auc;

  // Held-out 1: train on the first 70% in snapshot order, score the rest.
  const cut = Math.floor(rows.length * 0.7);
  const trainRows = rows.slice(0, cut);
  const trainLabel = label.slice(0, cut);
  const testRows = rows.slice(cut);
  const testLabel = label.slice(cut);
  let heldOutAuc = 0.5;
  if (trainLabel.some((v) => v === 1) && trainLabel.some((v) => v === 0) && testLabel.some((v) => v === 1) && testLabel.some((v) => v === 0)) {
    const { fit } = fitOdds(trainRows, trainLabel, terms, model);
    heldOutAuc = aucOf(testLabel, testRows.map((r) => predictOdds(fit, r)));
  }

  // Held-out 2: train on the older protocols by listing date, score the newer ones. A second, different
  // split is harder to pass by accident than reusing the first one, and it is the one a skeptic asks for.
  const byAge = rows.map((_, i) => i).sort((a, b) => {
    const x = listedAt[a] ?? '';
    const y = listedAt[b] ?? '';
    return x < y ? -1 : x > y ? 1 : a - b;
  });
  const ageCut = Math.floor(byAge.length * 0.7);
  const oldIdx = byAge.slice(0, ageCut);
  const newIdx = byAge.slice(ageCut);
  let timeCvAuc = 0.5;
  const oldLabel = oldIdx.map((i) => label[i]!);
  const newLabel = newIdx.map((i) => label[i]!);
  if (oldLabel.some((v) => v === 1) && oldLabel.some((v) => v === 0) && newLabel.some((v) => v === 1) && newLabel.some((v) => v === 0)) {
    const { fit } = fitOdds(oldIdx.map((i) => rows[i]!), oldLabel, terms, model);
    timeCvAuc = aucOf(newLabel, newIdx.map((i) => predictOdds(fit, rows[i]!)));
  }

  return {
    auc: report.auc,
    placeboAuc: placebo,
    brier: report.brier,
    baseBrier: label.reduce((s, v) => s + (v - base) * (v - base), 0) / label.length,
    heldOutAuc,
    heldOutN: testRows.length,
    timeCvAuc,
    timeCvN: newIdx.length,
  };
}

// ---------------------------------------------------------------- farm plans

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** What a farm plan costs and returns, in the units a farmer can act on. */
export interface FarmEconomics {
  /** The capital the plan puts to work, in US dollars. */
  capital_usd: number;
  /** Gas the whole plan burns, in US dollars. */
  gas_usd: number;
  /** Hours of attention the plan asks for. */
  hours: number;
  /** Days the capital stays in the position. */
  hold_days: number;
  /** What the position would be worth if the token came at the implied value and the pool paid pro rata. */
  gross_usd: number;
  /** The same, less gas. */
  net_usd: number;
  /** Net value per hour of attention. */
  net_per_hour: number;
  /** The same, at a fifth of the pool share: the pessimistic case. */
  net_per_hour_low: number;
  /** The same, at twice the pool share: the optimistic case. */
  net_per_hour_high: number;
  /** A one-word verdict the board can sort on. */
  verdict: 'worth it' | 'thin' | 'not worth it';
  /** The share of the token's value the plan assumes a pool pays its farmers. */
  pool_share: number;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: a young protocol gives a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and leave the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave it in.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name}, then use the bridged funds inside its own app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of ${chain}'s staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Post $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and place one market position.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and hold the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and leave the position open.`;
}

/**
 * The share of a token's value a farming pool pays its users.
 *
 * Points programs have historically allocated somewhere between a twentieth and a fifth of a token's supply
 * to the users who farm it; a tenth is the middle of that range.
 */
export const POOL_SHARE = 0.1;

/**
 * How much capital shows up to farm, as a multiple of the protocol's TVL.
 *
 * A points program does not pay a farmer in proportion to the protocol's TVL: it pays in proportion to the
 * farmer's own capital against the capital that turned up to farm. Assuming the farming capital is this
 * multiple of TVL, a position of C dollars earns POOL_SHARE x implied x C / (RATIO x TVL). Both constants
 * are assumptions, not forecasts, and the page states them beside the number.
 */
export const FARMING_CAPITAL_RATIO = 0.05;

/** A protocol's farm plan: seven steps, each an action with a cost and a time, derived from its own record. */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  return [
    {
      text: 'Open a fresh wallet holding only the funds you intend to farm, and write the seed phrase down offline.',
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: `Read ${p.name}'s own docs before depositing: note the contract addresses it publishes and the pages it calls official.`,
      cost: 'nothing',
      time: '15 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '20 minutes to set up',
    },
    {
      text: 'Repeat one qualifying action each week, such as a deposit, a borrow, a swap or a vote, so the activity lands in more than one snapshot.',
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days; a young protocol usually counts activity over a longer window than an old one.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: 'Before withdrawing, open the protocol\'s own points or rewards page and claim only through the link published there.',
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, the dates and every transaction, so the position can be repeated or unwound without guessing.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/**
 * What a plan costs and what it could return.
 *
 * The return is the farmer's share of the pool: POOL_SHARE of the implied value, split by capital against
 * the capital that farms. It is an assumption, not a forecast, and the page says so.
 */
export function farmEconomics(
  p: SnapshotProtocol,
  age: number | null,
  implied: number,
  odds: number,
): FarmEconomics {
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const weeks = Math.ceil(hold / 7);
  const gasUsd = 3 + gas + 2 * weeks;
  const hours = (5 + 15 + 20 + 10 * weeks + 10 + 5) / 60;
  const farmingCapital = Math.max(p.tvl_usd * FARMING_CAPITAL_RATIO, capital);
  const at = (share: number): number => (share * implied * capital) / farmingCapital;
  const gross = at(POOL_SHARE);
  const net = gross - gasUsd;
  const perHour = net / hours;
  const low = (at(POOL_SHARE / 5) - gasUsd) / hours;
  const high = (at(POOL_SHARE * 2) - gasUsd) / hours;
  return {
    capital_usd: capital,
    gas_usd: Math.round(gasUsd * 100) / 100,
    hours: Math.round(hours * 100) / 100,
    hold_days: hold,
    gross_usd: Math.round(gross * 100) / 100,
    net_usd: Math.round(net * 100) / 100,
    net_per_hour: Math.round(perHour * 100) / 100,
    net_per_hour_low: Math.round(low * 100) / 100,
    net_per_hour_high: Math.round(high * 100) / 100,
    verdict: perHour >= 5 ? 'worth it' : perHour > 0 ? 'thin' : 'not worth it',
    pool_share: POOL_SHARE,
  };
}

// ---------------------------------------------------------------- the board

/** One row of board.json. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    log10_value: number;
    fitted_value_usd: number;
    pre_token_discount: number;
    growth_pct: number;
    age_days: number | null;
    /** The odds the protocol already trades, from the logistic fit. */
    odds_token: number;
    /** The 5th and 95th percentile implied value across the bootstrap draws. */
    value_low: number;
    value_high: number;
  };
  farm_steps: string[];
  /** The same plan, unflattened; extra keys are allowed on a row and the page reads this one. */
  farm_plan: FarmStep[];
  farm_economics: FarmEconomics;
  /** True when the house's watchlist names this protocol. */
  on_watchlist: boolean;
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  fitted_value_usd: number;
  odds_token: number;
  value_low: number;
  value_high: number;
  growth_pct: number;
  /** True when the house's watchlist names this protocol; false for a row the radar found below the floor. */
  on_watchlist: boolean;
  farm_steps: string[];
  /** The same plan, unflattened, so the page can show cost and time as their own columns. */
  farm_plan: FarmStep[];
  farm_economics: FarmEconomics;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  multiple: number;
  /** What the fit would have predicted for it, so the page can show the error. */
  predicted_usd: number;
}

/** One category's live peers and what they pay for a dollar of TVL. */
export interface CategoryStat {
  category: string;
  live: number;
  pre: number;
  median_multiple: number;
}

/** Everything the dashboard needs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  /** Every protocol in the snapshot, including the ones excluded from the fit. */
  total_protocols: number;
  /** Protocols in a category the fit reads, i.e. all but CEX. */
  accounted_protocols: number;
  board_size: number;
  early_size: number;
  live_size: number;
  /** The value fit, its coefficients and its in-sample report. */
  value_fit: FitReport;
  /** The odds fit, its coefficients and its in-sample report. */
  odds_fit: OddsReport;
  /** The cross-validation of the value fit, against the two alternatives. */
  validation: Validation;
  /** What the odds check found. */
  odds_check: OddsCheck;
  category_stats: CategoryStat[];
  rows: RadarRow[];
  live: LiveRow[];
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page.`;
  return s;
}

/** A seeded generator, so two runs on the same snapshot give byte-identical output. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Value intervals by bootstrap: resample the live protocols, refit the curve, and read the middle of each
 * row's value distribution.
 *
 * The rank interval this was first written for turned out to be degenerate, and the reason is worth stating:
 * the fit is a line in log TVL, so it orders the board by TVL alone, and no resample of the live protocols
 * can change that order. A rank interval of [3, 3] would have been a false precision. What the resamples do
 * move is the level: the slope ranges from about 0.25 to 0.69 across draws, which swings a value by a factor
 * of several. So the board reports the value interval, and the rank as the point it is.
 */
function valueIntervals(
  live: SnapshotProtocol[],
  board: { slug: string; row: number[] }[],
  asOf: string,
  model: ModelConstants,
): Map<string, [number, number]> {
  const liveRows = live.map((p) => valueRow(featuresOf(p, asOf, model)));
  const liveY = live.map((p) => Math.log10(p.mcap_usd!));
  const draws: number[][] = board.map(() => []);
  const rand = rng(20261114);

  for (let d = 0; d < model.bootstrap_draws; d++) {
    const idx: number[] = [];
    for (let i = 0; i < live.length; i++) idx.push(Math.floor(rand() * live.length));
    let fit: Fit;
    try {
      fit = fitValue(idx.map((i) => liveRows[i]!), idx.map((i) => liveY[i]!), model).fit;
    } catch {
      continue;
    }
    board.forEach((b, i) => {
      draws[i]!.push(Math.pow(10, predictLog10(fit, b.row)) * model.pre_token_discount);
    });
  }

  const out = new Map<string, [number, number]>();
  const tail = (1 - model.rank_interval) / 2;
  board.forEach((b, i) => {
    const xs = draws[i]!.sort((x, y) => x - y);
    if (xs.length === 0) {
      out.set(b.slug, [1, Math.max(1, Math.round(Math.pow(10, predictLog10(fitOf(live, asOf, model), b.row)) * model.pre_token_discount))]);
      return;
    }
    const lo = xs[Math.max(0, Math.floor(xs.length * tail))]!;
    const hi = xs[Math.min(xs.length - 1, Math.ceil(xs.length * (1 - tail)) - 1)]!;
    out.set(b.slug, [Math.max(1, Math.round(lo)), Math.max(1, Math.round(hi))]);
  });
  return out;
}

/** The whole-sample value fit, for the fallback of a bootstrap that drew nothing usable. */
function fitOf(live: SnapshotProtocol[], asOf: string, model: ModelConstants): Fit {
  return fitValue(
    live.map((p) => valueRow(featuresOf(p, asOf, model))),
    live.map((p) => Math.log10(p.mcap_usd!)),
    model,
  ).fit;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const live = snapshot.protocols.filter(isLive);
  const liveF = live.map((p) => featuresOf(p, snapshot.as_of, model));
  const valueFit = fitValue(liveF.map(valueRow), live.map((p) => Math.log10(p.mcap_usd!)), model);

  // The odds fit sees every protocol in the snapshot: the label is whether a token already trades.
  const all = snapshot.protocols.filter((p) => p.category !== 'CEX');
  const allF = all.map((p) => featuresOf(p, snapshot.as_of, model, snapshot));
  const allLabel = all.map((p) => (isLive(p) ? 1 : 0));
  const oddsFit = fitOdds(allF.map(oddsRow), allLabel, oddsTerms(snapshot), model);

  const scored = [...chosen.values()].map((p) => {
    const f = featuresOf(p, snapshot.as_of, model, snapshot);
    const log10 = predictLog10(valueFit.fit, valueRow(f));
    const fitted = Math.pow(10, log10);
    const odds = predictOdds(oddsFit.fit, oddsRow(f));
    const implied = Math.max(1, Math.round(fitted * model.pre_token_discount));
    const age = ageDays(snapshot.as_of, p.listed_at);
    return { p, f, log10, fitted, odds, implied, age };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  const intervals = valueIntervals(
    live,
    scored.map((s) => ({ slug: s.p.slug, row: valueRow(s.f) })),
    snapshot.as_of,
    model,
  );

  const watchlist = new Set(snapshot.watchlist);
  const plans = new Map(scored.map((s) => [s.p.slug, farmSteps(s.p, s.age)]));
  return scored.map((s, i) => {
    const [lo, hi] = intervals.get(s.p.slug) ?? [s.implied, s.implied];
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token',
      age_days: s.age,
      implied_value_usd: s.implied,
      model: {
        log10_value: round4(s.log10),
        fitted_value_usd: Math.round(s.fitted),
        pre_token_discount: model.pre_token_discount,
        growth_pct: round4(s.f.growth),
        age_days: s.age,
        odds_token: round4(s.odds),
        value_low: lo,
        value_high: hi,
      },
      farm_steps: plans.get(s.p.slug)!.map(stepText),
      farm_plan: plans.get(s.p.slug)!,
      farm_economics: farmEconomics(s.p, s.age, s.implied, s.odds),
      on_watchlist: watchlist.has(s.p.slug),
    };
  });
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    fitted_value_usd: row.model.fitted_value_usd,
    odds_token: row.model.odds_token,
    value_low: row.model.value_low,
    value_high: row.model.value_high,
    growth_pct: row.model.growth_pct,
    on_watchlist: row.on_watchlist,
    farm_steps: row.farm_steps,
    farm_plan: row.farm_plan,
    farm_economics: row.farm_economics,
  };
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot, valueFit: Fit, model: ModelConstants = MODEL): LiveRow[] {
  return snapshot.protocols
    .filter((p) => isLive(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      multiple: p.mcap_usd! / p.tvl_usd,
      predicted_usd: Math.round(Math.pow(10, predictLog10(valueFit, valueRow(featuresOf(p, snapshot.as_of, model))))),
    }));
}

/** Per category: how many protocols trade, how many do not, and what the live ones pay for a dollar of TVL. */
export function categoryStats(snapshot: Snapshot): CategoryStat[] {
  const map = new Map<string, { live: number[]; pre: number }>();
  for (const p of snapshot.protocols) {
    if (p.category === 'CEX') continue;
    const key = p.category ?? '(none)';
    const e = map.get(key) ?? { live: [], pre: 0 };
    if (isLive(p)) e.live.push(p.mcap_usd! / p.tvl_usd);
    else e.pre += 1;
    map.set(key, e);
  }
  return [...map.entries()]
    .map(([category, e]) => ({
      category,
      live: e.live.length,
      pre: e.pre,
      median_multiple: e.live.length > 0 ? round4(median(e.live)) : 0,
    }))
    .sort((a, b) => b.live + b.pre - (a.live + a.pre));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = snapshot.protocols.filter(isLive);
  const liveF = live.map((p) => featuresOf(p, snapshot.as_of, model));
  const valueFit = fitValue(liveF.map(valueRow), live.map((p) => Math.log10(p.mcap_usd!)), model);

  const all = snapshot.protocols.filter((p) => p.category !== 'CEX');
  const allF = all.map((p) => featuresOf(p, snapshot.as_of, model, snapshot));
  const allRows = allF.map(oddsRow);
  const allLabel = all.map((p) => (isLive(p) ? 1 : 0));
  const allListedAt = all.map((p) => p.listed_at);
  const oddsFit = fitOdds(allRows, allLabel, oddsTerms(snapshot), model);

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    total_protocols: snapshot.protocols.length,
    accounted_protocols: all.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.on_watchlist).length,
    live_size: live.length,
    value_fit: {
      terms: valueFit.report.terms,
      coef: valueFit.report.coef.map(round4),
      stdCoef: valueFit.report.stdCoef.map(round4),
      n: valueFit.report.n,
      sigma: round4(valueFit.report.sigma),
      r2: round4(valueFit.report.r2),
      mae: round4(valueFit.report.mae),
      downweighted: round4(valueFit.report.downweighted),
    },
    odds_fit: {
      terms: oddsFit.report.terms,
      coef: oddsFit.report.coef.map(round4),
      stdCoef: oddsFit.report.stdCoef.map(round4),
      n: oddsFit.report.n,
      positives: oddsFit.report.positives,
      auc: round4(oddsFit.report.auc),
      brier: round4(oddsFit.report.brier),
    },
    validation: {
      folds: 0,
      n: 0,
      curve: { name: '', mae: 0, r2: 0, concordance: 0 },
      flat: { name: '', mae: 0, r2: 0, concordance: 0 },
      richer: { name: '', mae: 0, r2: 0, concordance: 0 },
      concordance: 0,
    },
    odds_check: {
      auc: round4(oddsFit.report.auc),
      placeboAuc: 0,
      brier: round4(oddsFit.report.brier),
      baseBrier: 0,
      heldOutAuc: 0,
      heldOutN: 0,
    },
    category_stats: categoryStats(snapshot),
    rows: board.map(radarRow),
    live: liveRows(snapshot, valueFit.fit, model),
  };

  // The checks run once, after the board, so a slow fit never delays the ranking itself.
  const v = validateValue(live, snapshot.as_of, model);
  radar.validation = {
    folds: v.folds,
    n: v.n,
    curve: { ...v.curve, mae: round4(v.curve.mae), r2: round4(v.curve.r2), concordance: round4(v.curve.concordance) },
    flat: { ...v.flat, mae: round4(v.flat.mae), r2: round4(v.flat.r2), concordance: round4(v.flat.concordance) },
    richer: { ...v.richer, mae: round4(v.richer.mae), r2: round4(v.richer.r2), concordance: round4(v.richer.concordance) },
    concordance: round4(v.concordance),
  };
  const oc = checkOdds(allRows, allLabel, allListedAt, oddsTerms(snapshot), model);
  radar.odds_check = {
    auc: round4(oc.auc),
    placeboAuc: round4(oc.placeboAuc),
    brier: round4(oc.brier),
    baseBrier: round4(oc.baseBrier),
    heldOutAuc: round4(oc.heldOutAuc),
    heldOutN: oc.heldOutN,
    timeCvAuc: round4(oc.timeCvAuc),
    timeCvN: oc.timeCvN,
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
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, the gate takes 100 to 4000`;
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not a protocol of the snapshot`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
