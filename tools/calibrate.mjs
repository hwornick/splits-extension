// Calibration harness for the Edge scoring model. Throwaway dev tool — not
// loaded by the extension. Run: node tools/calibrate.mjs
//
// Three checks:
//   1. Fixture table   — representative matchups, index + grade
//   2. Null-path sweep — every missing input must land on exactly 100.0
//   3. Distribution    — Monte Carlo grade histogram over a synthetic slate

import { computeScore, LEAGUE_OPS, LG_SP, LG_RP } from '../background/scoring.js';

// Flat single-side shape. Still exercised deliberately: parkSide falls through
// to it, which is what keeps a pre-v2 cache entry scoring instead of dropping to
// neutral, so these fixtures double as the legacy-shape regression.
const PARKS = {
  coors:   { venueName: 'Coors Field',   indexHits: 118, indexRuns: 128, indexHR: 107 },
  petco:   { venueName: 'Petco Park',    indexHits:  95, indexRuns:  91, indexHR:  92 },
  neutral: { venueName: 'Neutral',       indexHits: 100, indexRuns: 100, indexHR: 100 },
  gabp:    { venueName: 'Great American',indexHits: 103, indexRuns: 108, indexHR: 118 },
};

// Live shape: one index set per bat side. Citizens Bank is the league's widest
// platoon split — a 130 HR park for a lefty and a 101 for a righty — which is
// the whole reason this dimension exists. Numbers are Savant 2026, 3yr rolling.
const SIDED_PARKS = {
  cbp: {
    venueName: 'Citizens Bank Park',
    all: { indexHits: 102, indexRuns: 104, indexHR: 115 },
    L:   { indexHits: 102, indexRuns: 108, indexHR: 130 },
    R:   { indexHits: 103, indexRuns: 100, indexHR: 101 },
  },
  // Neutral on every side. Must score exactly 100 for L, R and S alike: the
  // blend is a weighted mean of two 1.0s, so no fracL can move it.
  neutral: {
    venueName: 'Neutral (sided)',
    all: { indexHits: 100, indexRuns: 100, indexHR: 100 },
    L:   { indexHits: 100, indexRuns: 100, indexHR: 100 },
    R:   { indexHits: 100, indexRuns: 100, indexHR: 100 },
  },
};

// gs is set so ip/gs ≈ 5.19, the league IP/start, putting the starter's PA
// share at the league 0.582.
//
// Derived from LG_SP rather than restated, for exactly the reason the old
// literals demonstrate: they read 4.10/13.0/1.20 against constants that should
// have been 4.21/14.0/1.25, so this anchor certified a "fully neutral" matchup
// at exactly 100.000 while every real starter was scored ~2% off. An anchor
// that hardcodes its own baseline can only ever test itself.
const NEUTRAL_PITCHER = {
  era: LG_SP.rate, kMinusBB: LG_SP.kbb, hrPer9: LG_SP.hr9, ip: 150, gs: 29,
};
const NEUTRAL_BULLPEN = { era: LG_RP.rate, kMinusBB: LG_RP.kbb, hrPer9: LG_RP.hr9, ip: 595 };
// Roughly ±1.8 sd on the measured 0.55 cross-team spread in bullpen ERA.
const ELITE_PEN = { era: 3.10, kMinusBB: 17.5, hrPer9: 0.80, ip: 580 };
const BAD_PEN   = { era: 5.10, kMinusBB:  9.5, hrPer9: 1.40, ip: 580 };

const hot  = { temp: 97, tempBaseline: 77, humidity: 30, humidBaseline: 30, windOut: 0,  dome: false };
const calm = { temp: 72, tempBaseline: 72, humidity: 50, humidBaseline: 50, windOut: 0,  dome: false };
const cold = { temp: 58, tempBaseline: 70, humidity: 60, humidBaseline: 55, windOut: -8, dome: false };
const dome = { dome: true };

const split = (ops, pa) => ({ ops, pa });

// League exposure mix used by the model when recombining talent.
const FRAC_L = 0.28;

// A batter who is exactly league-average against BOTH hands, sampled at league
// exposure. Every factor must come out 1.000 for this batter.
function neutralSplits(side) {
  const { L, R } = LEAGUE_OPS[side];
  return { season: { vl: split(L, 112), vr: split(R, 288) }, career: null };
}

// ─── 1. Fixtures ──────────────────────────────────────────────────────────────

const fixtures = [
  {
    // Real MLB numbers as of 2026-07-20.
    name: 'García Jr (L) vs Freeland (L), Coors, +20°F',
    args: {
      batSide: 'L', pitcherHand: 'L',
      splits: { season: { vl: split(0.619, 41),  vr: split(0.893, 283)  },
                career: { vl: split(0.594, 593), vr: split(0.767, 2030) } },
      parkFactors: PARKS.coors,
      pitcherStats: { era: 7.36, kMinusBB: 15.2, hrPer9: 1.8, ip: 95, gs: 19 },
      pitcherXERA: 5.59, pitcherHomePark: PARKS.coors, bullpenStats: NEUTRAL_BULLPEN, weather: hot,
    },
  },
  {
    name: 'Star R bat vs bad LHP, Coors, hot',
    args: {
      batSide: 'R', pitcherHand: 'L',
      splits: { season: { vl: split(1.050, 160), vr: split(0.900, 320)  },
                career: { vl: split(0.980, 900), vr: split(0.870, 2200) } },
      parkFactors: PARKS.coors,
      pitcherStats: { era: 5.80, kMinusBB: 8.0, hrPer9: 1.9, ip: 110, gs: 22 },
      pitcherXERA: 5.40, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: hot,
    },
  },
  {
    name: 'Weak L bat vs L ace, Petco, cold + wind in',
    args: {
      batSide: 'L', pitcherHand: 'L',
      splits: { season: { vl: split(0.520, 90),  vr: split(0.660, 240)  },
                career: { vl: split(0.560, 700), vr: split(0.690, 1900) } },
      parkFactors: PARKS.petco,
      pitcherStats: { era: 2.60, kMinusBB: 24.0, hrPer9: 0.7, ip: 160, gs: 25 },
      pitcherXERA: 2.70, pitcherHomePark: PARKS.petco, bullpenStats: NEUTRAL_BULLPEN, weather: cold,
    },
  },
  {
    name: 'ANCHOR: fully neutral',
    args: {
      batSide: 'R', pitcherHand: 'R', splits: neutralSplits('R'),
      parkFactors: PARKS.neutral, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
    expect: 100,
  },
  {
    name: 'ANCHOR: every input null',
    args: {
      batSide: undefined, pitcherHand: null, splits: null, parkFactors: null,
      pitcherStats: null, pitcherXERA: null, pitcherHomePark: null,
      bullpenStats: null, bullpenLeague: null, weather: null,
    },
    expect: 100,
  },
  {
    // The two fixtures the bullpen change exists for. In the old model these
    // were graded on the starter alone and would have come out backwards.
    name: 'CONTRAST: bad starter, ELITE pen behind him',
    args: {
      batSide: 'R', pitcherHand: 'R',
      splits: { season: { vl: split(0.800, 110), vr: split(0.775, 290)  },
                career: { vl: split(0.795, 500), vr: split(0.770, 1300) } },
      parkFactors: PARKS.neutral,
      pitcherStats: { era: 5.60, kMinusBB: 8.5, hrPer9: 1.6, ip: 90, gs: 20 },
      pitcherXERA: 5.30, pitcherHomePark: PARKS.neutral,
      bullpenStats: ELITE_PEN, weather: calm,
    },
  },
  {
    name: 'CONTRAST: ace starter, BAD pen behind him',
    args: {
      batSide: 'R', pitcherHand: 'R',
      splits: { season: { vl: split(0.800, 110), vr: split(0.775, 290)  },
                career: { vl: split(0.795, 500), vr: split(0.770, 1300) } },
      parkFactors: PARKS.neutral,
      pitcherStats: { era: 2.80, kMinusBB: 23.0, hrPer9: 0.7, ip: 165, gs: 25 },
      pitcherXERA: 2.90, pitcherHomePark: PARKS.neutral,
      bullpenStats: BAD_PEN, weather: calm,
    },
  },
  {
    name: 'OPENER: 2 IP/start, so the pen takes ~70% of PAs',
    args: {
      batSide: 'R', pitcherHand: 'R',
      splits: { season: { vl: split(0.800, 110), vr: split(0.775, 290)  },
                career: { vl: split(0.795, 500), vr: split(0.770, 1300) } },
      parkFactors: PARKS.neutral,
      pitcherStats: { era: 3.40, kMinusBB: 18.0, hrPer9: 0.9, ip: 24, gs: 12 },
      pitcherXERA: 3.50, pitcherHomePark: PARKS.neutral,
      bullpenStats: BAD_PEN, weather: calm,
    },
  },
  {
    name: 'Average rostered regular, neutral setting',
    args: {
      batSide: 'R', pitcherHand: 'R',
      splits: { season: { vl: split(0.800, 110), vr: split(0.775, 290)  },
                career: { vl: split(0.795, 500), vr: split(0.770, 1300) } },
      parkFactors: PARKS.neutral, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
  },
  {
    name: 'Star bat vs ace, dome',
    args: {
      batSide: 'L', pitcherHand: 'R',
      splits: { season: { vl: split(0.820, 100), vr: split(0.950, 350)  },
                career: { vl: split(0.800, 700), vr: split(0.910, 2400) } },
      parkFactors: PARKS.neutral,
      pitcherStats: { era: 2.90, kMinusBB: 22.0, hrPer9: 0.8, ip: 170, gs: 26 },
      pitcherXERA: 3.00, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: dome,
    },
  },
  {
    name: 'Good bat, no starter listed yet',
    args: {
      batSide: 'R', pitcherHand: null,
      splits: { season: { vl: split(0.880, 90),  vr: split(0.820, 260)  },
                career: { vl: split(0.860, 400), vr: split(0.810, 1100) } },
      parkFactors: PARKS.gabp, pitcherStats: null, pitcherXERA: null,
      pitcherHomePark: null, bullpenStats: NEUTRAL_BULLPEN, weather: hot,
    },
  },
  {
    name: 'SMALL SAMPLE: rookie 1.200 OPS on 12 PA vs LHP',
    args: {
      batSide: 'L', pitcherHand: 'L',
      splits: { season: { vl: split(1.200, 12), vr: split(0.740, 60) }, career: null },
      parkFactors: PARKS.neutral, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
  },
  {
    name: 'EXTREME SPLIT: good bat, awful vs LHP on big sample',
    args: {
      batSide: 'L', pitcherHand: 'L',
      splits: { season: { vl: split(0.480, 120), vr: split(0.900, 300)  },
                career: { vl: split(0.500, 1400),vr: split(0.880, 3000) } },
      parkFactors: PARKS.neutral, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
  },
  {
    name: 'Mid bat, ERA fallback (no xERA, 40 IP)',
    args: {
      batSide: 'R', pitcherHand: 'R',
      splits: { season: { vl: split(0.820, 110), vr: split(0.800, 290)  },
                career: { vl: split(0.810, 500), vr: split(0.790, 1300) } },
      parkFactors: PARKS.gabp,
      pitcherStats: { era: 5.60, kMinusBB: 9.0, hrPer9: 1.7, ip: 40, gs: 9 },
      pitcherXERA: null, pitcherHomePark: PARKS.gabp, bullpenStats: NEUTRAL_BULLPEN, weather: hot,
    },
  },

  // ── Bat-side park factors ───────────────────────────────────────────────────
  // Every input below is league-average except the batter's side, so bat, pit
  // and wx all come out 1.000 and the index IS the park factor. The three rows
  // are the whole feature: same stadium, same day, three different parks.
  {
    name: 'SIDED: neutral L bat at Citizens Bank vs RHP',
    args: {
      batSide: 'L', pitcherHand: 'R', splits: neutralSplits('L'),
      parkFactors: SIDED_PARKS.cbp, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
  },
  {
    name: 'SIDED: neutral R bat at Citizens Bank vs RHP',
    args: {
      batSide: 'R', pitcherHand: 'R', splits: neutralSplits('R'),
      parkFactors: SIDED_PARKS.cbp, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
  },
  {
    // Bats lefty against the starter and against ~70% of the pen, so he should
    // land between the two rows above and much nearer the lefty one.
    name: 'SIDED: neutral S bat at Citizens Bank vs RHP',
    args: {
      batSide: 'S', pitcherHand: 'R', splits: neutralSplits('S'),
      parkFactors: SIDED_PARKS.cbp, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
  },
  // The neutrality invariant has to survive the new dimension for all three
  // sides — a blend of two 1.0s is 1.0 at any fracL, including a switch
  // hitter's fractional one.
  ...['L', 'R', 'S'].map(s => ({
    name: `ANCHOR: fully neutral, sided park (${s} bat)`,
    args: {
      batSide: s, pitcherHand: 'R', splits: neutralSplits(s),
      parkFactors: SIDED_PARKS.neutral, pitcherStats: NEUTRAL_PITCHER,
      pitcherXERA: LG_SP.rate, pitcherHomePark: PARKS.neutral, bullpenStats: NEUTRAL_BULLPEN, weather: calm,
    },
    expect: 100,
  })),
];

function pct(f) {
  const d = (f - 1) * 100;
  return `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`;
}

console.log('\n=== 1. FIXTURES ===\n');
let anchorFail = 0;
for (const fx of fixtures) {
  const r = computeScore(fx.args);
  const f = r.factors, s = r.splitData;
  console.log(
    `${fx.name}\n` +
    `    bat ${pct(f.bat).padStart(7)}  park ${pct(f.park).padStart(7)}` +
    `  pit ${pct(f.pitcher).padStart(7)}  wx ${pct(f.weather).padStart(7)}` +
    `  →  ${r.index.toFixed(1).padStart(6)}  ${r.grade}\n` +
    `    SP ${(f.spShare * 100).toFixed(0).padStart(2)}% ${pct(f.starter).padStart(7)}` +
    `   PEN ${((1 - f.spShare) * 100).toFixed(0).padStart(2)}% ${pct(f.bullpen).padStart(7)}` +
    `   batPen ${pct(f.batPen).padStart(7)}\n` +
    `    proj ${s.projOPS.toFixed(3)} vs lg ${s.baselineOPS.toFixed(3)}` +
    `   overall ${s.overallOPS.toFixed(3)}` +
    `   ratio ${s.obsRatio ? s.obsRatio.toFixed(3) : '  —  '}→${s.ratio.toFixed(3)}` +
    ` (lg ${s.lgRatio.toFixed(3)}, ${(s.platoonWeight * 100).toFixed(0)}% wt)`
  );
  if (fx.expect !== undefined && Math.abs(r.index - fx.expect) > 0.05) {
    console.log(`    ✗ ANCHOR FAILED: expected ${fx.expect}, got ${r.index.toFixed(3)}`);
    anchorFail++;
  }
}

// ─── 2. Null-path sweep ───────────────────────────────────────────────────────

console.log('\n=== 2. NULL-PATH SWEEP ===\n');

const neutralArgs = () => ({
  batSide: 'R', pitcherHand: 'R',
  splits: { season: { vl: split(LEAGUE_OPS.R.L, 112), vr: split(LEAGUE_OPS.R.R, 288) },
            career: null },
  parkFactors: { ...PARKS.neutral },
  pitcherStats: { ...NEUTRAL_PITCHER },
  pitcherXERA: LG_SP.rate,
  pitcherHomePark: { ...PARKS.neutral },
  bullpenStats: { ...NEUTRAL_BULLPEN },
  weather: { ...calm },
});

// Re-side the batter without disturbing neutrality: a park mutation should be
// the only thing a sided sweep case is measuring.
const asSide = (a, s) => { a.batSide = s; a.splits = neutralSplits(s); };
const sided  = () => structuredClone(SIDED_PARKS.neutral);

const mutations = {
  'pitcherHand null':        a => { a.pitcherHand = null; },
  'splits null':             a => { a.splits = null; },
  'season split absent':     a => { a.splits.season = {}; },
  'both splits absent':      a => { a.splits = { season: {}, career: {} }; },
  'season vl ops null':      a => { a.splits.season.vl.ops = null; },
  'season vr ops null':      a => { a.splits.season.vr.ops = null; },
  'batSide missing':         a => { delete a.batSide; },
  'batSide bogus':           a => { a.batSide = 'X'; },
  'parkFactors null':        a => { a.parkFactors = null; },
  'one park index NaN':      a => { a.parkFactors.indexHR = NaN; },
  'two park indexes NaN':    a => { a.parkFactors.indexHR = NaN; a.parkFactors.indexRuns = null; },
  'all park indexes NaN':    a => { a.parkFactors = { indexHits: NaN, indexRuns: NaN, indexHR: NaN }; },

  // Nested (v2) park shape. The batter's side is switched along with the park so
  // the bat factor stays exactly 1.0 and the park is the only thing under test.
  // A side that is missing or unusable must fall back to all-batters, not drag
  // the blend toward an implicit neutral it was never told about.
  'sided park (L bat)':      a => { asSide(a, 'L'); a.parkFactors = sided(); },
  'sided park (S bat)':      a => { asSide(a, 'S'); a.parkFactors = sided(); },
  'sided park, no L side':   a => { asSide(a, 'L'); const p = sided(); delete p.L; a.parkFactors = p; },
  'sided park, L side NaN':  a => { asSide(a, 'L'); const p = sided(); p.L = { indexHits: NaN, indexRuns: null, indexHR: NaN }; a.parkFactors = p; },
  'sided park, all side only': a => { asSide(a, 'L'); a.parkFactors = { venueName: 'X', all: { ...PARKS.neutral } }; },
  'sided park, every side NaN': a => {
    asSide(a, 'S');
    const nan = { indexHits: NaN, indexRuns: NaN, indexHR: NaN };
    a.parkFactors = { venueName: 'X', all: { ...nan }, L: { ...nan }, R: { ...nan } };
  },
  // The pitcher de-bias reads the all-batters side and must not care that the
  // object now has L/R alongside it.
  'sided pitcherHomePark':   a => { a.pitcherHomePark = sided(); },
  'pitcher stats + xERA null': a => { a.pitcherStats = null; a.pitcherXERA = null; },
  'xERA null (ERA fallback)':  a => { a.pitcherXERA = null; },
  'pitcherStats null only':  a => { a.pitcherStats = null; },
  'kMinusBB null':           a => { a.pitcherStats.kMinusBB = null; },
  'hrPer9 null':             a => { a.pitcherStats.hrPer9 = null; },
  'ip null':                 a => { a.pitcherStats.ip = null; },
  'pitcherHomePark null':    a => { a.pitcherHomePark = null; },
  'weather null':            a => { a.weather = null; },
  'weather dome':            a => { a.weather = { dome: true }; },
  'tempBaseline null':       a => { a.weather.tempBaseline = null; },
  'humidBaseline null':      a => { a.weather.humidBaseline = null; },
  'windOut null':            a => { a.weather.windOut = null; },
  'all weather fields null': a => { a.weather = { temp: null, tempBaseline: null, humidity: null, humidBaseline: null, windOut: null, dome: false }; },

  // Bullpen segment. Each must be neutral for the same reason the starter's
  // are: a missing input contributes exactly 1.0, never a silent penalty.
  'bullpen null':            a => { a.bullpenStats = null; },
  'bullpen era only':        a => { a.bullpenStats = { era: LG_RP.rate }; },
  'bullpen kMinusBB null':   a => { a.bullpenStats.kMinusBB = null; },
  'bullpen hrPer9 null':     a => { a.bullpenStats.hrPer9 = null; },
  'bullpen ip null':         a => { a.bullpenStats.ip = null; },
  'bullpen all fields null': a => { a.bullpenStats = { era: null, kMinusBB: null, hrPer9: null, ip: null }; },
  'bullpenLeague null':      a => { a.bullpenLeague = null; },

  // The starter segment's baselines are fetched now too, so its override path
  // needs the same neutrality proof the pen's has: absent or equal to the
  // defaults must both land on exactly 100.
  'starterLeague null':      a => { a.starterLeague = null; },
  'starterLeague = LG_SP':   a => { a.starterLeague = { ...LG_SP }; },
  'both leagues null':       a => { a.starterLeague = null; a.bullpenLeague = null; },

  // Starter PA share. Neutrality holds for ANY weight, since both segments
  // collapse to 1.0 independently — these prove the ip/gs plumbing can't leak
  // an Infinity or a NaN into the blend.
  'gs null':                 a => { a.pitcherStats.gs = null; },
  'gs zero':                 a => { a.pitcherStats.gs = 0; },
  'gs one (opener)':         a => { a.pitcherStats.gs = 1; },
  'gs 1 + ip 200 (clamp hi)':a => { a.pitcherStats.gs = 1; a.pitcherStats.ip = 200; },
  'ip null, gs present':     a => { a.pitcherStats.ip = null; },
  'starter null, pen present': a => { a.pitcherStats = null; a.pitcherXERA = null; },
  'pitcherHand null + pen':  a => { a.pitcherHand = null; },
  // Catches a LG_RP_FACED_L[side] lookup returning undefined → NaN bracket,
  // which the isFinite fallback would otherwise launder into a clean 100.
  'batSide bogus + pen':     a => { a.batSide = 'X'; },
};

let sweepFail = 0;
for (const [label, mutate] of Object.entries(mutations)) {
  const args = neutralArgs();
  mutate(args);
  const r = computeScore(args);
  const ok = isFinite(r.index) && Math.abs(r.index - 100) < 0.05;
  if (!ok) sweepFail++;
  console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(28)} ${r.index.toFixed(3).padStart(8)}  ${r.grade}`);
}
console.log(sweepFail === 0
  ? '\n  all null paths neutral ✓'
  : `\n  ${sweepFail} NULL PATH(S) NOT NEUTRAL ✗`);

// ─── 3. Distribution ──────────────────────────────────────────────────────────

let seed = 12345;
function rand() {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
}
function gauss(mu, sd) {
  const u = Math.max(rand(), 1e-9), v = Math.max(rand(), 1e-9);
  return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function pick(arr) { return arr[Math.floor(rand() * arr.length)]; }

const PARK_POOL = [
  [118,128,107],[103,108,118],[101,104,110],[100,102,104],[ 99,101,103],
  [100,100,100],[ 99, 99,100],[ 98, 98, 97],[ 97, 96, 99],[ 96, 95, 94],
  [ 95, 91, 92],[ 94, 93, 90],[102,105,112],[ 97, 97,105],[101, 99, 96],
];

const N = 200000;
const hist = {};
const samples = new Float64Array(N);
let sum = 0, sumSq = 0;

for (let i = 0; i < N; i++) {
  const isDome  = rand() < 0.15;
  const [h, ru, hr] = pick(PARK_POOL);
  const batSide = rand() < 0.42 ? 'L' : 'R';
  const pHand   = rand() < 0.28 ? 'L' : 'R';
  const lg      = LEAGUE_OPS[batSide];
  const lgBase  = lg.L * FRAC_L + lg.R * (1 - FRAC_L);

  // True overall talent, centered above league average because the population
  // on a start/sit page is rostered regulars, not all of MLB.
  //
  // 1.10, raised from 1.055. The old center sat below what a competitive roster
  // actually fields, so real rostered bats landed above the cutoffs and the
  // grades bunched in A/B with no spread. The cutoffs are percentiles of THIS
  // population, so raising the center lifts every cutoff to where real starters
  // live and restores spread on real slates. It also moves the neutral-matchup
  // anchor (index 100) from C+ down to C — see toGrade in scoring.js.
  const talent = lgBase * gauss(1.10, 0.105);
  // True platoon ratio, varying around the league-typical ratio.
  const trueRatio = (lg.L / lg.R) * gauss(1.0, batSide === 'L' ? 0.075 : 0.045);

  const talentR = talent / (FRAC_L * trueRatio + (1 - FRAC_L));
  const talentL = talentR * trueRatio;

  // Starter workload. 19 starts is a mid-season median; the 0.80 sd on IP/start
  // is the true cross-starter spread the K_GS derivation assumes.
  const gsDraw     = Math.max(1, Math.round(gauss(19, 8)));
  const ipPerStart = Math.max(2, gauss(5.19, 0.80));

  const paL = Math.max(0, Math.round(gauss(90, 55)));
  const paR = Math.max(0, Math.round(gauss(235, 130)));
  const cPaL = Math.max(0, Math.round(gauss(500, 400)));
  const cPaR = Math.max(0, Math.round(gauss(1300, 900)));

  // Observed lines carry sampling noise inversely proportional to sqrt(PA).
  const obs = (true_, pa) => pa > 0 ? true_ + gauss(0, 0.9 / Math.sqrt(pa)) : null;

  const r = computeScore({
    batSide, pitcherHand: pHand,
    splits: {
      season: { vl: { ops: obs(talentL, paL), pa: paL },
                vr: { ops: obs(talentR, paR), pa: paR } },
      career: { vl: { ops: obs(talentL, cPaL), pa: cPaL },
                vr: { ops: obs(talentR, cPaR), pa: cPaR } },
    },
    parkFactors: { indexHits: h, indexRuns: ru, indexHR: hr },
    // Centered on LG_SP, the same way the bullpen draws below are centered on
    // LG_RP. Drawing from fixed literals while the baselines moved would
    // simulate a league of systematically below-average starters and bake that
    // offset straight into the cutoffs this harness prints.
    pitcherStats: {
      era: gauss(LG_SP.rate, 0.90),
      kMinusBB: gauss(LG_SP.kbb, 5.5),
      hrPer9: Math.max(0, gauss(LG_SP.hr9, 0.35)),
      // gs and ip are drawn COHERENTLY — wSP depends on their ratio, so
      // independent draws would produce nonsense start lengths.
      ip: gsDraw * ipPerStart,
      gs: gsDraw,
    },
    pitcherXERA: gauss(LG_SP.rate, 0.80),
    pitcherHomePark: null,
    // Cross-team spread measured from the 2025 rp split: ERA sd 0.55,
    // K-BB% sd 1.9, HR/9 sd 0.19, IP 595 ± 32.
    bullpenStats: {
      era:      gauss(LG_RP.rate, 0.55),
      kMinusBB: gauss(LG_RP.kbb,  1.9),
      hrPer9:   Math.max(0, gauss(LG_RP.hr9, 0.19)),
      ip:       Math.max(50, gauss(595, 32)),
    },
    weather: isDome ? { dome: true } : {
      temp: 75 + gauss(0, 8), tempBaseline: 75,
      humidity: 55 + gauss(0, 12), humidBaseline: 55,
      windOut: gauss(0, 6), dome: false,
    },
  });

  samples[i] = r.index;
  sum   += r.index;
  sumSq += r.index * r.index;
  hist[r.grade] = (hist[r.grade] ?? 0) + 1;
}

const mean = sum / N;
const sd   = Math.sqrt(sumSq / N - mean * mean);

console.log('\n=== 3. DISTRIBUTION ===\n');
console.log(`  n = ${N}   mean = ${mean.toFixed(1)}   sd = ${sd.toFixed(1)}\n`);

const ORDER = ['A+','A','A-','B+','B','B-','C+','C','C-','D','F'];
let distFail = 0, aFamily = 0;
for (const g of ORDER) {
  const n = hist[g] ?? 0;
  const p = (n / N) * 100;
  if (['A+','A','A-'].includes(g)) aFamily += p;
  // A+ and F are deliberate thin tails — the top star and the bench-bat-in-a-
  // bad-spot floor — so a narrow reading there is by design, not a miscalibration.
  const tail = g === 'A+' || g === 'F';
  const warn = p > 20 ? '  ← too wide' : (!tail && p < 2) ? '  ← too narrow' : '';
  if (p > 20 || (!tail && p < 2)) distFail++;
  console.log(`  ${g.padEnd(3)} ${p.toFixed(1).padStart(5)}%  ${'█'.repeat(Math.round(p))}${warn}`);
}
console.log(`\n  A-family: ${aFamily.toFixed(1)}%  (target ~15%)`);

const sorted = Float64Array.prototype.slice.call(samples).sort();
const at = topPct => sorted[Math.floor((1 - topPct / 100) * (N - 1))];
// D gets an explicit cutoff now so F can be the residual below it: F is reserved
// for the genuinely bad bat in a genuinely bad matchup, ~2% of a rostered slate.
const TARGETS = [
  ['A+',  3], ['A',   8], ['A-', 15], ['B+', 27], ['B',  42],
  ['B-', 58], ['C+', 73], ['C',  86], ['C-', 95], ['D',  98],
];

console.log('\n  suggested cutoffs (from this distribution):');
for (const [g, topPct] of TARGETS) {
  console.log(`    ${g.padEnd(3)} >= ${Math.round(at(topPct)).toString().padStart(3)}   (top ${topPct}%)`);
}

console.log(
  `\n=== SUMMARY ===\n` +
  `  anchors:      ${anchorFail === 0 ? 'pass' : `${anchorFail} FAILED`}\n` +
  `  null sweep:   ${sweepFail  === 0 ? 'pass' : `${sweepFail} FAILED`}\n` +
  `  distribution: ${distFail   === 0 ? 'pass' : `${distFail} bucket(s) out of range`}\n`
);

process.exit(anchorFail + sweepFail === 0 ? 0 : 1);
