'use strict';

// ─── Damped multiplicative Edge model ─────────────────────────────────────────
//
// expected production ≈ talent × park × pitcher × weather
//
// Every factor is centered on 1.0, so a missing input contributes exactly 1.0
// and is genuinely neutral. This is the property the old additive model could
// not express: its norm() returned 0.5 for null, which was a silent penalty.
//
// Park and pitcher are damped by an exponent because a season-long index is
// being applied to a single game, where variance is enormous. The batter's own
// regressed talent is the one input that persists game to game, so it is
// undamped.
//
// Pure module — no chrome.* and no fetch, so tools/calibrate.mjs can import it
// directly under Node and exercise the identical code the extension runs.

// League platoon OPS baselines: batter hand → pitcher hand.
// Dividing by these is what stops a left-handed batter from being penalized for
// a platoon disadvantage already priced into every left-handed batter.
export const LEAGUE_OPS = {
  R: { L: 0.745, R: 0.700 },
  L: { L: 0.650, R: 0.755 },
  S: { L: 0.700, R: 0.705 },
};

// Typical league PA distribution, used only when a batter has no split PA of
// his own to infer exposure from.
const LG_FACED_L = 0.28;

export const K_CAREER   = 200;   // PA of league prior mixed into the career sample
export const K_SEASON   = 250;   // PA of career prior mixed into the season sample
export const CAREER_W   = 0.35;  // per-PA discount on career PA (aging/staleness)
export const CAREER_CAP = 1200;  // career PA above this adds nothing

// Regression constant for PLATOON SKILL, by batter hand — the PA (against the
// hand in question) at which an observed split gets half weight against the
// league-typical split.
//
// Derived rather than quoted: the correct weight on an observed split is
//   true_var / (true_var + noise_var)
// Noise on an OPS split runs about 1.05/sqrt(PA) per side. Taking true
// platoon-skill spread as ~.055 OPS for LHB and ~.035 for RHB (right-handed
// splits are both smaller and less variable), setting that ratio equal to
// PA/(PA+K) at a representative 600 PA yields K ≈ 475 (L) and ≈ 1150 (R).
//
// The true-spread figures are estimates; they are the most load-bearing
// assumption in the bat term and are worth validating against real data.
const K_PLATOON = { L: 475, R: 1150, S: 800 };

// Platoon skill is a mechanical trait — how a hitter picks up a same-handed
// breaking ball — and it is far more stable across a career than overall
// hitting ability. So platoon evidence takes only a token staleness discount,
// where TALENT LEVEL takes the full CAREER_W discount. Using one discount for
// both would throw away most of a hitter's platoon history.
const CAREER_W_PLATOON = 0.90;

// League rate stats for STARTERS. Same contract as LG_RP below: these are
// defaults, and the fetcher overrides them with the current season's own
// aggregate. Both segments now work this way — a hardcoded baseline for one
// unit and a live one for the other was never a principled split, just the
// order the two features landed in.
//
// Defaults are 2025 finals, measured over all 30 clubs: 25,212 SP IP and
// 106,516 batters faced, which is the same 106,516 that LG_SP_PA_SHARE is
// derived from below.
//
// The previous values (4.10 / 13.0 / 1.20) were off in a way nothing could
// surface. K-BB% especially: 13.0 contradicted this file's own LG_RP comment,
// which cites starters at 14.0, so a league-average starter scored
// 1 + (13.0 - 14.02) * 0.020 = 0.980 on the K-BB term rather than 1.000.
//
// The net effect on the index was much smaller than that 2% suggests, and the
// reason is worth recording: the rate baseline was stale in the OPPOSITE
// direction. 4.10 against a true 4.27 made every starter look 4% worse on the
// 0.45-weight rate term, while 13.0 made him look 2% better on the 0.30-weight
// K-BB term. The two largely cancelled. Measured over 50k simulated matchups
// against a real 2026 pitcher population, correcting both moves the index by
// -0.50 on average and changes the letter grade for ~10% of matchups, all
// downward.
//
// So the damage was never a large bias — it was two compensating errors whose
// cancellation held only by coincidence, and would have drifted apart as the
// league moved. calibrate.mjs could not see any of it, because its
// NEUTRAL_PITCHER carried kMinusBB: 13.0 too and its Monte Carlo drew from the
// same literals: the anchor was neutral against the wrong number by
// construction. That is exactly the failure mode the LG_RP comment warns
// about, sitting in the starter term the whole time.
export const LG_XERA = 4.21;
export const LG_KBB  = 14.0;     // percent
export const LG_HR9  = 1.25;

export const LG_SP = { rate: LG_XERA, kbb: LG_KBB, hr9: LG_HR9 };

// League rate stats for RELIEVERS. Scoring a bullpen against the starter-
// flavored constants above would land an exactly league-average pen at ~0.97
// and charge every hitter a permanent ~1.5% tax — invisible to the calibrator,
// whose anchors are neutral by construction against whichever value is chosen.
//
// Measured, because the obvious guess is wrong: relievers are WORSE than
// starters at K-BB% (13.5 vs 14.0). Their edge is almost entirely HR/9
// (1.08 vs 1.25) with a little ERA (4.08 vs 4.21). Defaults are 2025 finals;
// the fetcher overrides them with the current season's own aggregate, because
// these drift (K-BB% was 13.5 in 2025 and 12.4 through July 2026) and a stale
// baseline is a silent permanent bias.
export const LG_RP = { rate: 4.08, kbb: 13.5, hr9: 1.08 };

export const E_PARK  = 0.50;     // park index exponent
export const E_PITCH = 0.60;     // pitcher composite exponent
export const K_IP    = 25;       // IP regression on the pitcher composite
const DEFAULT_IP     = 60;

// ─── Staff segmentation ───────────────────────────────────────────────────────
//
// A game is not one pitcher. Measured 2025: starters faced 106,516 batters,
// relievers 76,410 — 41.8% of plate appearances belong to the bullpen, and this
// model used to charge every one of them to the listed starter.
//
// Production SUMS over PAs while bat × pitcher MULTIPLIES within a PA, so the
// two segments combine as a PA-weighted sum at the outermost level, beneath
// park and weather, which apply to every PA alike. A product would compound and
// is simply the wrong operation.
const LG_SP_PA_SHARE  = 0.582;

// Turning a starter's expected LENGTH into his share of the PAs.
// 25,204 SP innings / 4,860 starts = 5.19 IP per start; 4.23 batters per SP
// inning; 37.6 total staff batters faced per team-game. These three are
// mutually consistent — 5.19 × 4.23 / 37.6 = 0.584 against a directly measured
// 0.582 — and that agreement is the check to re-run if any one is ever edited.
//
// Known simplification: BF-per-inning is a league constant applied per pitcher,
// but a good starter faces fewer batters per inning AND goes deeper, so this
// slightly overstates an ace's share. Second-order, and left alone.
const LG_IP_PER_START = 5.19;
const LG_BF_PER_SP_IP = 4.23;
const LG_BF_PER_GAME  = 37.6;

// Starts at which observed IP/start takes half weight against the league mean.
// Derived rather than quoted: true spread in IP/start across starters is ~0.8
// IP, game-to-game noise within one starter ~1.6 IP. The mean over n starts has
// noise variance 1.6²/n, so the correct weight 0.64/(0.64 + 2.56/n) is exactly
// n/(n+4).
const K_GS = 4;

// Bounds on the starter's PA share. An opener is not a three-inning starter and
// last week's complete game is not tomorrow's expectation.
const SP_SHARE_MIN = 0.30;
const SP_SHARE_MAX = 0.75;

// Reliever LH share of batters faced: 0.295, against 0.255 for starters — the
// 0.272 blend of the two is what independently validates LG_FACED_L = 0.28
// above. Keyed by batter hand and populated flat for now: managers platoon out
// of the pen, so a LHB truly sees a higher LH share than the aggregate, and he
// is exactly the hitter whose platoon split is large enough to care. Measuring
// the three sides separately is a one-line change here.
const LG_RP_FACED_L = { L: 0.295, R: 0.295, S: 0.295 };

// IP regression for a BULLPEN, where K_IP = 25 would be actively misleading: at
// ~595 IP it leaves the aggregate 96% untouched, as if team pen quality were a
// nearly known quantity. It isn't, for a reason innings cannot express — the
// question is not how well the pen has pitched but WHICH three or four arms
// appear tomorrow, and the best ones appear disproportionately in close games.
// That variance is orthogonal to sample size, and this is the only knob for it.
//
// 150 puts a full season of pen innings at 595/(595+150) = 0.80, about where a
// full-season starter's 95 IP lands (0.79). Least certain number in this file.
// It also self-protects in April: ~60 pen IP gives 0.29, heavily damped.
const K_IP_RP = 150;

// Residual park exposure of each pitcher stat, charged back over half his games.
//
// xERA is derived from xwOBA, which maps exit velocity and launch angle onto
// LEAGUE-AVERAGE outcomes — that mapping is park-neutral, so xERA does not
// embed the park's effect on turning contact into runs, and multiplying by
// today's park factor is not double-counting it. The only channel that does
// leak through is physical: at altitude breaking balls move less, so a Coors
// pitcher genuinely allows worse contact, and that shows up in his batted-ball
// inputs. Real, but small — hence 0.15, not the 0.35 first guessed here.
//
// HR/9 is the opposite case: a raw count of balls that cleared a specific
// fence, with no expected-stat machinery neutralizing the park. It gets the
// strong correction.
const RES_XERA = 0.15;  // batted-ball based → nearly park-neutral
const RES_ERA  = 1.00;  // raw ERA → fully park-exposed (fallback path)
const RES_HR9  = 0.90;  // counting stat → nearly fully park-exposed

const WX_TEMP  = 0.0025;  // per °F above venue-month baseline
const WX_WIND  = 0.0045;  // per mph blowing out to CF
const WX_HUMID = 0.0005;  // per point of RH above baseline
const WX_MIN   = 0.92;
const WX_MAX   = 1.10;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function num(v) {
  return (v === null || v === undefined || !isFinite(v)) ? null : v;
}

// Weighted mean over [value, weight] pairs, skipping null values and
// renormalizing the surviving weights. Returns null when nothing survives —
// never zero-fills, which would read as "bad" rather than "unknown".
function weightedMean(pairs) {
  let sum = 0, wsum = 0;
  for (const [val, w] of pairs) {
    const v = num(val);
    if (v === null) continue;
    sum  += v * w;
    wsum += w;
  }
  return wsum > 0 ? sum / wsum : null;
}

// ─── Batter talent ────────────────────────────────────────────────────────────

// Estimating a hitter's line against one hand from only his PA against that
// hand wastes the larger, more reliable sample against the other hand. A .767
// hitter over 2,030 PA vs RHP tells us a great deal about what to expect from
// him vs LHP — more than 41 PA vs LHP does.
//
// So this works in two pieces:
//   1. OVERALL talent from every PA, lightly regressed (big sample, low noise).
//   2. PLATOON skill — his split relative to the league-typical split for his
//      hand — regressed hard, because observed splits are mostly noise.
// Then recombine into a projection against today's pitcher hand.
//
// Continuous throughout: no PA threshold anywhere, so 29 PA and 31 PA behave
// alike.
export function resolveSplitTalent({ splits, batSide, pitcherHand }) {
  const side = LEAGUE_OPS[batSide] ? batSide : 'R';

  const season = splits?.season ?? null;
  const career = splits?.career ?? null;

  // Per-hand observed lines, built twice with different career discounts:
  // talent level ages, so old performance is discounted hard; platoon skill is
  // stable, so its history is kept nearly intact.
  const vsL = combineSamples(season?.vl, career?.vl, CAREER_W);
  const vsR = combineSamples(season?.vr, career?.vr, CAREER_W);

  const platL = combineSamples(season?.vl, career?.vl, CAREER_W_PLATOON);
  const platR = combineSamples(season?.vr, career?.vr, CAREER_W_PLATOON);

  const lgL = LEAGUE_OPS[side].L;
  const lgR = LEAGUE_OPS[side].R;

  // Baseline for today's matchup. With no starter listed, use the batter's own
  // exposure mix (falling back to the league's) so the comparison stays fair.
  let base, lgBase;
  if (pitcherHand === 'L' || pitcherHand === 'R') {
    base = pitcherHand === 'L' ? lgL : lgR;
  } else {
    const fracL = (vsL.pa + vsR.pa) > 0 ? vsL.pa / (vsL.pa + vsR.pa) : LG_FACED_L;
    base = lgL * fracL + lgR * (1 - fracL);
  }

  // League overall line for this batter hand, at typical exposure. This is the
  // scale that overall talent lives on.
  lgBase = lgL * LG_FACED_L + lgR * (1 - LG_FACED_L);

  // ── 1. Overall talent ───────────────────────────────────────────────────
  // Combine the two hands in units of league-relative performance, not raw OPS.
  // A batter seen only against RHP has a .700 line that is league-average for
  // that hand but BELOW the overall average — averaging raw OPS would read that
  // as a below-average hitter. Normalizing each hand by its own league value
  // first makes the estimate independent of how his PA happened to split.
  const relParts = weightedMean([
    [vsL.pa > 0 ? vsL.ops / lgL : null, vsL.pa],
    [vsR.pa > 0 ? vsR.ops / lgR : null, vsR.pa],
  ]);

  const allPA = vsL.pa + vsR.pa;
  const rel   = relParts === null
    ? 1
    : (allPA * relParts + K_SEASON * 1) / (allPA + K_SEASON);

  const overall = rel * lgBase;

  // ── 2. Platoon skill ────────────────────────────────────────────────────
  // Observed split expressed as vsL/vsR, regressed toward the league ratio by
  // the PA against the hand that is scarcer for this batter — which is the one
  // actually constraining the estimate.
  const lgRatio = lgL / lgR;
  const kPlat   = K_PLATOON[side] ?? K_PLATOON.R;

  const platoonPA = Math.min(platL.pa, platR.pa);
  const obsRatio  = (platL.pa > 0 && platR.pa > 0 && platR.ops > 0)
    ? platL.ops / platR.ops
    : null;

  const ratio = obsRatio !== null
    ? lgRatio + (obsRatio - lgRatio) * (platoonPA / (platoonPA + kPlat))
    : lgRatio;

  // ── 3. Recombine ────────────────────────────────────────────────────────
  // overall = fracL*(talentR*ratio) + (1-fracL)*talentR, at league exposure.
  const talentR = overall / (LG_FACED_L * ratio + (1 - LG_FACED_L));
  const talentL = talentR * ratio;

  let projOPS;
  if (pitcherHand === 'L')      projOPS = talentL;
  else if (pitcherHand === 'R') projOPS = talentR;
  else {
    const fracL = (vsL.pa + vsR.pa) > 0 ? vsL.pa / (vsL.pa + vsR.pa) : LG_FACED_L;
    projOPS = talentL * fracL + talentR * (1 - fracL);
  }

  const handSample = pitcherHand === 'L' ? vsL : pitcherHand === 'R' ? vsR : null;

  return {
    batFactor:    base > 0 ? projOPS / base : 1,
    projOPS,
    baselineOPS:  base,
    seasonOPS:    num(pickHand(season, pitcherHand)?.ops),
    seasonPA:     pickHand(season, pitcherHand)?.pa ?? 0,
    careerOPS:    num(pickHand(career, pitcherHand)?.ops),
    careerPA:     pickHand(career, pitcherHand)?.pa ?? 0,
    // Talent against each hand at today's regressed platoon ratio. Exposed so
    // the bullpen segment can be priced at its own hand mix without re-running
    // the whole regression chain — and, more importantly, without a second code
    // path that could drift on which baseline it divides by.
    talentL,
    talentR,
    // Diagnostics for the tooltip.
    overallOPS:   overall,
    obsRatio,
    ratio,
    lgRatio,
    platoonWeight: platoonPA / (platoonPA + kPlat),
    handPA:       handSample?.pa ?? 0,
  };
}

function pickHand(bucket, pitcherHand) {
  if (!bucket) return null;
  if (pitcherHand === 'L') return bucket.vl ?? null;
  if (pitcherHand === 'R') return bucket.vr ?? null;
  return blendHands(bucket);
}

// Merge a season and career sample for one hand, discounting career PA by the
// caller's staleness weight and capping how far a long career can dominate the
// present.
function combineSamples(seasonSplit, careerSplit, careerWeight) {
  const sOPS = num(seasonSplit?.ops), sPA = seasonSplit?.pa ?? 0;
  const cOPS = num(careerSplit?.ops), cPA = careerSplit?.pa ?? 0;

  const sEff = sOPS !== null ? sPA : 0;
  const cEff = cOPS !== null ? Math.min(cPA, CAREER_CAP) * careerWeight : 0;

  if (sEff + cEff === 0) return { ops: 0, pa: 0 };

  return {
    ops: (sEff * (sOPS ?? 0) + cEff * (cOPS ?? 0)) / (sEff + cEff),
    pa:  sEff + cEff,
  };
}

function blendHands(bucket) {
  if (!bucket) return null;
  const l = bucket.vl, r = bucket.vr;
  const lo = num(l?.ops), ro = num(r?.ops);
  const lp = l?.pa ?? 0,  rp = r?.pa ?? 0;

  if (lo === null && ro === null) return null;
  if (lo === null) return { ops: ro, pa: rp };
  if (ro === null) return { ops: lo, pa: lp };
  if (lp + rp === 0) return null;

  return { ops: (lo * lp + ro * rp) / (lp + rp), pa: lp + rp };
}

// ─── Park ─────────────────────────────────────────────────────────────────────

// Savant publishes a separate index set for each bat side, and the gap is not
// cosmetic: Citizens Bank's HR index is 130 for lefties against 101 for
// righties, the largest of many. Falls through to the flat shape so a pre-v2
// cache entry — or a fixture written before this dimension existed — still
// scores rather than silently dropping to neutral.
export function parkSide(parkFactors, side) {
  if (!parkFactors) return null;
  return parkFactors[side] ?? parkFactors.all ?? parkFactors;
}

// Returns the composite as a ratio (1.0 = neutral), before damping. Takes one
// side's flat indexes, not the whole multi-side object — parkSide picks first.
export function parkComposite(parkFactors) {
  if (!parkFactors) return null;
  const mean = weightedMean([
    [parkFactors.indexHits, 0.25],
    [parkFactors.indexRuns, 0.35],
    [parkFactors.indexHR,   0.40],
  ]);
  return mean === null ? null : mean / 100;
}

// `fracL` is the share of this batter's PAs taken from the left side: exactly 1
// or 0 for a one-sided hitter, in between for a switch hitter. Blending the two
// sides arithmetically matches batFactorForMix rather than introducing a second
// idiom; against a geometric blend it differs by under 0.1% at realistic spreads
// and not at all for a one-sided hitter, where the blend collapses to one side.
//
// Returns the blended indexes alongside the factor so the tooltip can show the
// numbers the score was actually built from.
export function parkFactorOf(parkFactors, fracL) {
  // weightedMean drops nulls and renormalizes, so a side missing entirely
  // leaves zero surviving weight and falls back to all-batters.
  const blend = pick => weightedMean([
    [pick(parkSide(parkFactors, 'L')), fracL],
    [pick(parkSide(parkFactors, 'R')), 1 - fracL],
  ]) ?? pick(parkSide(parkFactors, 'all'));

  const c = blend(parkComposite);
  const idx = key => {
    const v = blend(p => num(p?.[key]));
    return v === null ? null : Math.round(v);
  };

  return {
    factor: c === null ? 1 : Math.pow(c, E_PARK),
    indexes: parkFactors
      ? { indexHits: idx('indexHits'), indexRuns: idx('indexRuns'), indexHR: idx('indexHR') }
      : null,
  };
}

// ─── Pitcher ──────────────────────────────────────────────────────────────────

// Freeland problem: his xERA is partly inflated by pitching half his games at
// Coors, and the model then multiplies by the Coors park factor again. Charge
// back each stat's own residual park exposure over half his starts.
// Shared composite for any pitching unit — one starter or a whole bullpen.
// `lg` supplies the league baselines the unit is scored against and `kIp` the
// innings at which its rate stats get half weight; everything else is identical,
// which is the point: the pen is not a different model, just a different unit.
function pitchFactor(stats, xeraIn, homePark, lg, kIp) {
  const xera = num(xeraIn);
  const era  = num(stats?.era);
  const kbb  = num(stats?.kMinusBB);
  const hr9  = num(stats?.hrPer9);

  if (xera === null && era === null && kbb === null && hr9 === null) {
    return { factor: 1, xeraAdj: null, eraAdj: null, hr9Adj: null, adjusted: false };
  }

  // All-batters, deliberately, not the batter's side: what is being charged back
  // here is the park exposure baked into this pitcher's own ERA/xERA/HR9, and he
  // accumulated those against a mix of lefties and righties. Selecting today's
  // batter's side would de-bias him for a population he never faced.
  const home = parkSide(homePark, 'all');
  const hc   = parkComposite(home) ?? 1;
  const hhr  = num(home?.indexHR) !== null
    ? home.indexHR / 100
    : 1;

  // Prefer xERA (batted-ball based, mostly park-neutral); fall back to raw ERA,
  // which is fully park-exposed and so takes a stronger correction.
  const useXera = xera !== null;
  const rawRate = useXera ? xera : era;
  const resRate = useXera ? RES_XERA : RES_ERA;

  const rateAdj = rawRate !== null
    ? rawRate / Math.pow(hc, 0.5 * resRate)
    : null;

  const hr9Adj = hr9 !== null
    ? hr9 / Math.pow(hhr, 0.5 * RES_HR9)
    : null;

  const raw = weightedMean([
    [rateAdj !== null ? rateAdj / lg.rate            : null, 0.45],
    [kbb     !== null ? 1 + (lg.kbb - kbb) * 0.020   : null, 0.30],
    [hr9Adj  !== null ? 1 + (hr9Adj - lg.hr9) * 0.10 : null, 0.25],
  ]);

  if (raw === null) {
    return { factor: 1, xeraAdj: null, eraAdj: null, hr9Adj: null, adjusted: false };
  }

  const ip        = num(stats?.ip) ?? DEFAULT_IP;
  const regressed = 1 + (raw - 1) * (ip / (ip + kIp));

  return {
    factor:   Math.pow(Math.max(regressed, 0.01), E_PITCH),
    xeraAdj:  useXera ? rateAdj : null,
    eraAdj:   useXera ? null    : rateAdj,
    hr9Adj,
    adjusted: hc !== 1 || hhr !== 1,
  };
}

// `lg` is the live starter aggregate when the fetcher supplied one, else the
// 2025 defaults above — the same override contract bullpenFactorOf has.
//
// One rate baseline serves both the xERA path and the ERA fallback. That looks
// like a conflation and is not: measured on Savant's own leaderboard, league
// xERA and league ERA over the same population land at 4.272 vs 4.266 (2025)
// and 4.375 vs 4.365 (2026) — agreement within 0.2%, an order of magnitude
// below the 0.17 error the stale 4.10 was carrying. Splitting them would buy
// nothing and would need a second aggregation Savant does not expose, since
// its leaderboard ignores every starter-filter parameter.
export function pitcherFactorOf(pitcherStats, pitcherXERA, pitcherHomePark, lg = LG_SP) {
  return pitchFactor(pitcherStats, pitcherXERA, pitcherHomePark, lg ?? LG_SP, K_IP);
}

// ─── Bullpen ──────────────────────────────────────────────────────────────────

// A team bullpen has no xERA — Savant's expected-stats leaderboard is keyed by
// player — so the pen always takes the raw-ERA path and its full RES_ERA park
// correction. That correction is MORE exactly right here than for a starter: a
// bullpen throws precisely half its innings at home, which is what the 0.5
// exponent assumes but a starter's rotation slot only approximates. And the
// cost of losing xERA is small, since the pen's ERA covers ~595 innings against
// a starter's ~95.
export function bullpenFactorOf(bullpenStats, homePark, lg = LG_RP) {
  return pitchFactor(bullpenStats, null, homePark, lg ?? LG_RP, K_IP_RP);
}

// Expected share of the opposing staff's PAs taken by the listed starter.
//
// This never threatens the neutrality invariant: both segments collapse to 1.0
// independently, so the bracket in computeScore sums to w + (1-w) = 1 for ANY
// weight. A null gs, a zero gs, a firing clamp — none can move a neutral
// matchup off 100. They cost accuracy only, never correctness.
//
// Known simplification: this is the share of the TEAM's PAs, but a batter's own
// share depends on lineup slot by roughly ±0.04 (a leadoff hitter sees the
// starter for a larger fraction of his PAs). Yahoo's DOM has no batting order.
export function starterPAShare(pitcherStats) {
  const ip = num(pitcherStats?.ip);
  const gs = num(pitcherStats?.gs);
  // ip/0 is Infinity; relying on the clamp to mop that up would be fragile.
  if (ip === null || gs === null || gs < 1) return LG_SP_PA_SHARE;

  const obs = ip / gs;
  const reg = LG_IP_PER_START + (obs - LG_IP_PER_START) * (gs / (gs + K_GS));
  return clamp(reg * LG_BF_PER_SP_IP / LG_BF_PER_GAME, SP_SHARE_MIN, SP_SHARE_MAX);
}

// Bat factor at an arbitrary exposure mix. The baseline MUST use the same mix
// as the projection. This is the one place the "neutral scores exactly 100"
// invariant can break silently: a projection at 0.295 over a baseline at 0.28
// puts a league-average hitter at 0.998, and nothing else in the model notices.
export function batFactorForMix(talentL, talentR, batSide, fracL) {
  const side = LEAGUE_OPS[batSide] ? batSide : 'R';
  const { L: lgL, R: lgR } = LEAGUE_OPS[side];
  const proj = talentL * fracL + talentR * (1 - fracL);
  const base = lgL     * fracL + lgR     * (1 - fracL);
  return base > 0 ? proj / base : 1;
}

// ─── Weather ──────────────────────────────────────────────────────────────────

export function weatherFactorOf(weather) {
  if (!weather || weather.dome) return 1;

  const temp  = num(weather.temp);
  const tBase = num(weather.tempBaseline);
  const hum   = num(weather.humidity);
  const hBase = num(weather.humidBaseline);

  const tempDelta  = (temp !== null && tBase !== null) ? temp - tBase : 0;
  const humidDelta = (hum  !== null && hBase !== null) ? hum  - hBase : 0;
  const windOut    = num(weather.windOut) ?? 0;

  const f = (1 + WX_TEMP  * tempDelta)
          * (1 + WX_WIND  * windOut)
          * (1 + WX_HUMID * humidDelta);

  return clamp(f, WX_MIN, WX_MAX);
}

// ─── Composition ──────────────────────────────────────────────────────────────

export function computeScore({
  batSide, pitcherHand, splits, parkFactors,
  pitcherStats, pitcherXERA, pitcherHomePark, starterLeague,
  bullpenStats, bullpenLeague, weather,
}) {
  const splitData = resolveSplitTalent({ splits, batSide, pitcherHand });

  const wx    = weatherFactorOf(weather);
  const pitch = pitcherFactorOf(pitcherStats, pitcherXERA, pitcherHomePark, starterLeague);
  // The pen's home park IS the opposing team's park — the same object already
  // fetched for the starter, and a better fit for a pen than for a starter.
  const pen   = bullpenFactorOf(bullpenStats, pitcherHomePark, bullpenLeague);

  const wSP = starterPAShare(pitcherStats);
  const wRP = 1 - wSP;

  const side  = LEAGUE_OPS[batSide] ? batSide : 'R';
  const batSP = splitData.batFactor;
  const batRP = batFactorForMix(splitData.talentL, splitData.talentR,
                                batSide, LG_RP_FACED_L[side]);

  // Which side does this batter actually stand on, PA-weighted? A one-sided
  // hitter is 1 or 0 and the park blend collapses to his side. A switch hitter
  // bats opposite the listed starter, but only ~58% of his PAs come against
  // that starter — the rest come against a bullpen that is mostly right-handed,
  // so he bats lefty for (1 - LG_RP_FACED_L) of them. Same exposure mix batRP
  // is built on, which is why it reuses the same two constants.
  const fracL = side === 'L' ? 1
              : side === 'R' ? 0
              : pitcherHand === 'R' ? wSP + wRP * (1 - LG_RP_FACED_L[side])
              : pitcherHand === 'L' ?       wRP * (1 - LG_RP_FACED_L[side])
              :                             1 - LG_RP_FACED_L[side];

  const park = parkFactorOf(parkFactors, fracL);

  // PA-weighted sum of the two segments, each damped on its own. E_PITCH shrinks
  // a quality ESTIMATE, and these are two independent estimates with independent
  // errors, so each shrinks toward 1.0 before averaging. It also makes wRP = 0
  // reproduce the pre-bullpen model bit-for-bit.
  const staff = wSP * batSP * pitch.factor + wRP * batRP * pen.factor;

  // Caught before the isFinite fallback below, which would otherwise launder a
  // NaN into a clean-looking 100 — neutral on the anchors while silently wrong
  // for every real batter.
  if (!isFinite(staff)) {
    console.warn('[yfbs] non-finite staff factor', { wSP, batSP, batRP,
      starter: pitch.factor, bullpen: pen.factor });
  }

  let index = 100 * park.factor * wx * staff;

  // A NaN leak should degrade to neutral, never render as D.
  if (!isFinite(index)) index = 100;

  return {
    index,
    grade:  toGrade(index),
    factors: {
      bat:     batSP,
      park:    park.factor,
      // Effective staff factor, defined so bat × park × pitcher × weather still
      // reconstructs the index exactly — the tooltip renders that identity.
      // Now honestly means "the opposing staff, PA-weighted", not "the starter".
      pitcher: batSP > 0 ? staff / batSP : 1,
      weather: wx,
      // Diagnostics behind the identity.
      starter: pitch.factor,
      bullpen: pen.factor,
      batPen:  batRP,
      spShare: wSP,
    },
    splitData,
    // The indexes the score was actually built from, already blended to this
    // batter's side — so the tooltip cannot show numbers the grade disagrees
    // with. sideLabel says which side those numbers are for.
    parkData: parkFactors ? {
      venueName: parkFactors.venueName ?? null,
      ...park.indexes,
      sideLabel: side === 'S'
        ? `switch, ${Math.round(fracL * 100)}% LHB`
        : (side === 'L' ? 'vs LHB' : 'vs RHB'),
    } : null,
    pitcherAdj: pitch,
    bullpenAdj: pen,
    weather,
  };
}

// Cutoffs derived from the Monte Carlo in tools/calibrate.mjs, placed at target
// percentiles of a simulated slate of rostered regulars. Re-run the harness
// after changing any constant above — it prints refreshed cutoffs to paste here.
//
// The INDEX still anchors at exactly 100 for a fully neutral matchup — that
// invariant is untouched — but 100 now grades C, not C+. The calibration center
// was raised from 1.055 to 1.10 (the level a competitive roster actually
// fields): at the old center, real rostered bats sat above the cutoffs and
// every grade bunched into A/B. Lifting the center lifts the cutoffs to where
// real starters live, so a normal bat in a normal matchup reads C/B- and the
// grades spread again. An elite bat in a bad park against an ace (index ~111)
// lands B — still a fine start in absolute terms, which is what it is.
//
// F is new: the residual below D, ~2% of a rostered slate, reserved for a weak
// bat in a genuinely bad matchup (bench bat, pitcher's park, ace, wind in).
//
// Earlier note, still true: the bullpen segment compressed index sd from ~10.9
// to ~10.2 by blending in a second, lower-variance pitching term; the bat term
// still dominates the index variance.
export function toGrade(idx) {
  if (idx >= 128) return 'A+';
  if (idx >= 123) return 'A';
  if (idx >= 119) return 'A-';
  if (idx >= 114) return 'B+';
  if (idx >= 110) return 'B';
  if (idx >= 106) return 'B-';
  if (idx >= 102) return 'C+';
  if (idx >=  97) return 'C';
  if (idx >=  92) return 'C-';
  if (idx >=  88) return 'D';
  return 'F';
}
