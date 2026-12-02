'use strict';

import { computeScore } from './scoring.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const YEAR = new Date().getFullYear();

const TTL = {
  teamMap:         7  * 24 * 3600 * 1000,
  parkFactors:     24      * 3600 * 1000,
  pitcherXERA:     24      * 3600 * 1000,
  schedule:        6       * 3600 * 1000,
  mlbPlayer:       30 * 24 * 3600 * 1000,
  splits:          6       * 3600 * 1000,
  pitcherStats:    6       * 3600 * 1000,
  staff:           12      * 3600 * 1000,
  weatherForecast: 6       * 3600 * 1000,
  weatherBaseline: 7  * 24 * 3600 * 1000,
};

// ─── Venue metadata for weather scoring ───────────────────────────────────────
// cfBearing: compass degrees from home plate to center field (0=N, 90=E, 180=S, 270=W)
//   wind FROM (cfBearing+180) = blowing out toward CF = good for batters
// dome: true = enclosed or frequently-closed retractable roof → skip wind, use neutral score
const VENUE_META = {
  '108': { lat: 33.8003, lon: -117.8827, cfBearing:  55, dome: false }, // Angel Stadium
  '109': { lat: 33.4453, lon: -112.0667, cfBearing: 340, dome: true  }, // Chase Field
  '110': { lat: 39.2838, lon: -76.6218,  cfBearing: 350, dome: false }, // Camden Yards
  '111': { lat: 42.3467, lon: -71.0972,  cfBearing:  45, dome: false }, // Fenway Park
  '112': { lat: 41.9484, lon: -87.6553,  cfBearing: 315, dome: false }, // Wrigley Field
  '113': { lat: 39.0979, lon: -84.5080,  cfBearing:  10, dome: false }, // Great American
  '114': { lat: 41.4962, lon: -81.6852,  cfBearing: 350, dome: false }, // Progressive Field
  '115': { lat: 39.7559, lon: -104.9942, cfBearing:  25, dome: false }, // Coors Field
  '116': { lat: 42.3390, lon: -83.0485,  cfBearing:   0, dome: false }, // Comerica Park
  '117': { lat: 29.7572, lon: -95.3555,  cfBearing:  30, dome: true  }, // Minute Maid Park
  '118': { lat: 39.0517, lon: -94.4803,  cfBearing:  15, dome: false }, // Kauffman Stadium
  '119': { lat: 34.0739, lon: -118.2400, cfBearing:  10, dome: false }, // Dodger Stadium
  '120': { lat: 38.8730, lon: -77.0074,  cfBearing: 345, dome: false }, // Nationals Park
  '121': { lat: 40.7571, lon: -73.8458,  cfBearing:  25, dome: false }, // Citi Field
  '133': { lat: 38.5726, lon: -121.5277, cfBearing:   5, dome: false }, // Sutter Health Park
  '134': { lat: 40.4469, lon: -80.0057,  cfBearing: 355, dome: false }, // PNC Park
  '135': { lat: 32.7076, lon: -117.1570, cfBearing: 315, dome: false }, // Petco Park
  '136': { lat: 47.5914, lon: -122.3326, cfBearing: 340, dome: false }, // T-Mobile Park
  '137': { lat: 37.7786, lon: -122.3893, cfBearing: 135, dome: false }, // Oracle Park (CF opens to bay)
  '138': { lat: 38.6226, lon: -90.1928,  cfBearing:  10, dome: false }, // Busch Stadium
  '139': { lat: 27.7682, lon: -82.6534,  cfBearing:   0, dome: true  }, // Tropicana Field
  '140': { lat: 32.7513, lon: -97.0836,  cfBearing:  20, dome: false }, // Globe Life Field
  '141': { lat: 43.6414, lon: -79.3894,  cfBearing:   5, dome: true  }, // Rogers Centre
  '142': { lat: 44.9817, lon: -93.2776,  cfBearing: 350, dome: false }, // Target Field
  '143': { lat: 39.9061, lon: -75.1665,  cfBearing:  10, dome: false }, // Citizens Bank Park
  '144': { lat: 33.8903, lon: -84.4678,  cfBearing:  45, dome: false }, // Truist Park
  '145': { lat: 41.8299, lon: -87.6338,  cfBearing: 350, dome: false }, // Guaranteed Rate Field
  '146': { lat: 25.7781, lon: -80.2197,  cfBearing: 340, dome: false }, // loanDepot park
  '147': { lat: 40.8296, lon: -73.9262,  cfBearing:  15, dome: false }, // Yankee Stadium
  '158': { lat: 43.0284, lon: -88.0975,  cfBearing:   5, dome: false }, // American Family Field
};

// ─── Cache helper ─────────────────────────────────────────────────────────────

// shouldCache guards against persisting a "successful" fetch that came back
// empty. Without it a single transient API hiccup is cached for the full TTL and
// silently degrades scoring until it expires.
async function getCached(key, ttlMs, fetchFn, shouldCache = () => true) {
  try {
    const stored = await chrome.storage.local.get(key);
    const entry  = stored[key];
    if (entry && (Date.now() - entry.ts) < ttlMs) return entry.data;
  } catch (_) {}

  const data = await fetchFn();

  if (shouldCache(data)) {
    try {
      await chrome.storage.local.set({ [key]: { data, ts: Date.now() } });
    } catch (_) {}
  }

  return data;
}

// ─── Weather helpers ──────────────────────────────────────────────────────────

// Stand-in for a venue's seasonal mean when the archive lookup fails. Roughly
// the league-wide game-time average.
const FALLBACK_TEMP_REF = 72;

// Returns the wind component (mph) blowing OUT toward CF.
// Positive = wind blowing out = good for batters; negative = blowing in.
function calcWindOut(speedMph, windFromDeg, cfBearing) {
  if (speedMph === null || windFromDeg === null) return null;
  const rad = ((windFromDeg - cfBearing) * Math.PI) / 180;
  return -speedMph * Math.cos(rad);
}

// Noon–9pm local, approximating the game-time window.
const GAME_HOURS = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21];

// Mean over the game-time window, skipping hours the API omitted or nulled and
// renormalizing over the survivors. Returns null when nothing survives.
//
// The obvious `arr[i] ?? 0` is wrong in a way that never announces itself: a
// missing hour is not 0°F, and folding zeros into a fixed 10-hour denominator
// drags an 85° day down to 68° while the venue baseline stays honest, so the
// game reads as cold. Same shape of error as scoring.js's norm() returning 0.5
// for null — a missing input must be neutral, never a value.
function avgHours(arr) {
  if (!Array.isArray(arr)) return null;
  let sum = 0, n = 0;
  for (const i of GAME_HOURS) {
    const v = arr[i];
    if (typeof v !== 'number' || !isFinite(v)) continue;
    sum += v;
    n++;
  }
  return n > 0 ? sum / n : null;
}

// Wind must be averaged as a VECTOR, not as two independent scalars.
//
// A scalar mean of compass bearings is meaningless across the 0°/360° wrap:
// hours at 350° and 10° average to 180°, the exact opposite heading. Fed to
// calcWindOut that flips the sign, and a wind blowing straight IN is scored as
// blowing straight OUT — a swing of roughly ±10% on the weather factor in
// precisely the wrong direction.
//
// Decomposing into u/v and averaging those also makes a shifting wind cancel
// itself, which is the physically right answer: a day that blows out for three
// hours and in for three has less net effect than either stretch alone. And
// because projection onto the CF axis is linear, calcWindOut applied to this
// resultant equals the mean of the hourly CF components exactly — the vector
// mean is not an approximation of the thing we want, it IS the thing we want.
// Returns the resultant (speed, dir) for SCORING and the scalar mean speed for
// DISPLAY. They are deliberately different numbers. On a day whose wind shifts
// 180° the resultant is near zero — correct for the CF component, and correct
// for the grade — but reporting that as the wind speed would label a real 12
// mph afternoon "calm" in the tooltip. The tooltip should describe conditions;
// the factor should describe their net effect on a fly ball.
function avgWind(speeds, dirs) {
  const none = { speed: null, dir: null, meanSpeed: null };
  if (!Array.isArray(speeds) || !Array.isArray(dirs)) return none;
  let u = 0, v = 0, scalar = 0, n = 0;
  for (const i of GAME_HOURS) {
    const s = speeds[i], d = dirs[i];
    if (typeof s !== 'number' || !isFinite(s)) continue;
    if (typeof d !== 'number' || !isFinite(d)) continue;
    const rad = (d * Math.PI) / 180;
    u += s * Math.sin(rad);
    v += s * Math.cos(rad);
    scalar += s;
    n++;
  }
  if (n === 0) return none;
  u /= n;
  v /= n;
  return {
    speed: Math.hypot(u, v),
    // atan2(u, v) inverts the decomposition above, recovering the same
    // "direction the wind comes FROM" convention open-meteo reports.
    dir:   ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360,
    meanSpeed: scalar / n,
  };
}

async function fetchWeatherForecast(lat, lon) {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=1`;
  const json = await fetch(url).then(r => r.json());
  const h = json.hourly ?? {};
  const wind = avgWind(h.wind_speed_10m, h.wind_direction_10m);
  return {
    temp:      avgHours(h.temperature_2m),
    humidity:  avgHours(h.relative_humidity_2m),
    // windSpeed is what the tooltip prints; resultantSpeed is what windOut is
    // computed from. See avgWind for why these must not be the same number.
    windSpeed:      wind.meanSpeed,
    resultantSpeed: wind.speed,
    windDir:        wind.dir,
  };
}

async function fetchWeatherBaseline(lat, lon) {
  const now     = new Date();
  const year    = now.getFullYear() - 1;
  const month   = String(now.getMonth() + 1).padStart(2, '0');
  const lastDay = new Date(year, now.getMonth() + 1, 0).getDate();
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}` +
    `&start_date=${year}-${month}-01&end_date=${year}-${month}-${String(lastDay).padStart(2, '0')}` +
    `&daily=temperature_2m_mean,relative_humidity_2m_mean` +
    `&temperature_unit=fahrenheit&timezone=auto`;
  const json  = await fetch(url).then(r => r.json());
  const avg   = arr => {
    const vals = (arr ?? []).filter(v => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  return {
    temp:     avg(json.daily?.temperature_2m_mean),
    humidity: avg(json.daily?.relative_humidity_2m_mean),
  };
}

function getWeather(homeTeamId, date) {
  const meta = VENUE_META[String(homeTeamId)];
  if (!meta) return Promise.resolve(null);
  if (meta.dome) return Promise.resolve({ dome: true });

  // 'v2': bumped when wind moved to a vector mean and the hourly average
  // stopped zero-filling. Entries cached under the old key hold a windOut
  // computed from a scalar mean of compass bearings — which can carry the wrong
  // SIGN — and would keep serving it for up to 6h after the fix shipped.
  const forecastKey = `weather_v2_${homeTeamId}_${date}`;
  const baselineKey = `weather_base_${homeTeamId}_${new Date().getMonth()}`;

  return getCached(forecastKey, TTL.weatherForecast, async () => {
    const [forecast, baseline] = await Promise.all([
      fetchWeatherForecast(meta.lat, meta.lon),
      // A failed baseline must not take the forecast down with it, and must not
      // be cached — otherwise one bad archive response zeroes out the
      // temperature term for a week.
      getCached(
        baselineKey,
        TTL.weatherBaseline,
        () => fetchWeatherBaseline(meta.lat, meta.lon),
        b => b?.temp !== null && b?.temp !== undefined,
      ).catch(() => null),
    ]);

    // When the venue baseline is unavailable we still know the actual
    // temperature, so fall back to a league-wide reference rather than
    // discarding it. Treating a 96° day as neutral is strictly worse than
    // measuring it against an approximate reference.
    const venueBaseline = baseline?.temp ?? null;

    return {
      dome:          false,
      temp:          forecast.temp,
      tempBaseline:  venueBaseline ?? FALLBACK_TEMP_REF,
      tempBaselineFallback: venueBaseline === null,
      humidity:      forecast.humidity,
      humidBaseline: baseline?.humidity ?? null,
      windSpeed:     forecast.windSpeed,
      windDir:       forecast.windDir,
      windOut:       calcWindOut(forecast.resultantSpeed, forecast.windDir, meta.cfBearing),
    };
  // A forecast whose temperature didn't survive the hourly average is the same
  // kind of hollow success shouldCache exists for elsewhere: it fetched fine, so
  // without this it would sit in storage for the full 6h with the temperature
  // term silently switched off.
  }, w => w?.temp !== null && w?.temp !== undefined).catch(() => null);
}

// ─── Data fetchers ────────────────────────────────────────────────────────────

// Yahoo Fantasy may use abbreviations that differ from what the MLB Stats API returns,
// especially after relocations or rebrands. Entries here are merged after the API map
// so they only fill gaps — they don't override a correct API value.
const TEAM_ABBR_ALIASES = {
  'ATH': 133, // Sacramento Athletics (Yahoo uses ATH; MLB API may still return OAK)
};

function getTeamMap() {
  // 'teamMap_v2': bumped from v1 to force a fresh fetch after adding TEAM_ABBR_ALIASES
  return getCached('teamMap_v2', TTL.teamMap, async () => {
    const res  = await fetch('https://statsapi.mlb.com/api/v1/teams?sportId=1');
    const json = await res.json();
    const map  = {};
    for (const t of (json.teams || [])) map[t.abbreviation] = t.id;
    // Fill in any Yahoo-specific aliases that the API doesn't cover
    for (const [abbr, id] of Object.entries(TEAM_ABBR_ALIASES)) {
      if (!(abbr in map)) map[abbr] = id;
    }
    return map; // { "ATL": 144, "PIT": 134, "ATH": 133, ... }
  });
}

function resolveTeamId(teamMap, abbr) {
  // teamMap is null when its fetch failed; the hardcoded aliases still resolve
  // a couple of clubs, and everything else degrades to an unknown team rather
  // than throwing out of processRow.
  return teamMap?.[abbr] ?? TEAM_ABBR_ALIASES[abbr];
}

// `batSide` is Savant's own parameter: '' is all batters, 'L'/'R' select the
// batter's side. The response echoes the choice back as key_bat_side, and the
// L and R plate-appearance counts sum to the All count, so these really are
// splits of one population rather than three unrelated leaderboards.
async function fetchParkFactorRows(rolling, batSide) {
  const base = `https://baseballsavant.mlb.com/leaderboard/statcast-park-factors` +
    `?type=year&year=${YEAR}&batSide=${batSide}&stat=index_wOBA&condition=All&rolling=${rolling}&parks=mlb`;
  const html = await fetch(base).then(r => r.text());
  const m    = html.match(/var\s+data\s*=\s*(\[[\s\S]*?\])\s*;/);
  if (!m) throw new Error('Park factors JS var not found');
  const map = {};
  for (const r of JSON.parse(m[1])) {
    map[String(r.main_team_id)] = {
      venueName: r.venue_name,
      indexHits: parseInt(r.index_hits, 10),
      indexRuns: parseInt(r.index_runs, 10),
      indexHR:   parseInt(r.index_hr,   10),
    };
  }
  return map;
}

// Savant publishes a different set of indexes for each bat side and the spread
// is not cosmetic — Citizens Bank's HR index is 130 for lefties and 101 for
// righties. Fetch all three so scoring can charge each batter the park he
// actually stands in, while the pitcher de-bias keeps using all-batters.
const PARK_SIDES = { all: '', L: 'L', R: 'R' };

function getParkFactors() {
  // v2: value shape changed from flat indexes to { venueName, all, L, R }. The
  // key had no version suffix before, so without the bump every existing user
  // reads a flat object out of storage for up to a full TTL.
  const key = `parkFactors_v2_${YEAR}`;
  return getCached(key, TTL.parkFactors, async () => {
    // Prefer 3-year rolling (more stable); fill any missing teams from 2-year
    // (e.g. venues with fewer than 3 seasons of MLB data like Sutter Health Park)
    const sides = Object.keys(PARK_SIDES);
    const maps  = await Promise.all(sides.flatMap(side => [
      fetchParkFactorRows(3, PARK_SIDES[side]),
      fetchParkFactorRows(2, PARK_SIDES[side]),
    ]));

    // Merge per side first, so the 2-year fallback applies to each side on its
    // own rather than letting one side's coverage decide another's.
    const bySide = {};
    sides.forEach((side, i) => {
      bySide[side] = { ...maps[i * 2 + 1], ...maps[i * 2] }; // 3-year wins
    });

    // Pivot to team -> { venueName, all, L, R }. venueName stays at the top
    // level: the tooltip reads it off pitcherHomePark without picking a side.
    const map = {};
    for (const side of sides) {
      for (const [teamId, row] of Object.entries(bySide[side])) {
        const entry = map[teamId] ??= { venueName: row.venueName };
        entry[side] = {
          indexHits: row.indexHits,
          indexRuns: row.indexRuns,
          indexHR:   row.indexHR,
        };
      }
    }
    return map; // { "134": { venueName, all: {...}, L: {...}, R: {...} }, ... }
  });
}

function getPitcherXERA() {
  const key = `pitcherXERA_${YEAR}`;
  return getCached(key, TTL.pitcherXERA, async () => {
    const res = await fetch(
      `https://baseballsavant.mlb.com/leaderboard/expected_statistics` +
      `?type=pitcher&year=${YEAR}&position=&team=&min=1&csv=true`
    );
    const csv = await res.text();
    return parseXERACsv(csv); // { mlbId: xERA, ... }
  });
}

function parseXERACsv(csv) {
  const lines   = csv.trim().split('\n');
  const headers = splitCsvLine(lines[0]).map(h => h.toLowerCase());
  const idIdx   = headers.findIndex(h => h === 'player_id');
  const xeraIdx = headers.findIndex(h => h === 'xera');
  if (idIdx === -1 || xeraIdx === -1) return {};

  const map = {};
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const id   = parseInt(cols[idIdx],   10);
    const xera = parseFloat(cols[xeraIdx]);
    if (id && !isNaN(xera)) map[id] = xera;
  }
  return map;
}

function splitCsvLine(line) {
  const cols = [];
  let cur = '', inQ = false;
  for (const ch of line) {
    if (ch === '"') { inQ = !inQ; continue; }
    if (ch === ',' && !inQ) { cols.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cols.push(cur.trim());
  return cols;
}

// `parseFloat(x) || null` is the tempting one-liner here and it is wrong: it
// maps a legitimate 0.000 to null, and every consumer downstream reads null as
// "no data" rather than "worst possible". A hitter who is 0-for-14 against
// lefties has a real .000 OPS, but combineSamples sees null, sets sEff = 0, and
// discards those 14 PA — scoring him as if he had never faced a lefty instead
// of as if he had failed against one. Same shape for a 0.00 ERA in an April
// sample: the rate term drops out of the weighted mean and the pitcher comes
// back league-average.
//
// So preserve a real zero and reject only genuine non-numbers. MLB writes
// missing rate stats as "-.--" and the occasional "INF", both of which parse to
// NaN/Infinity and are correctly rejected by isFinite.
function toNum(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const v = typeof raw === 'number' ? raw : parseFloat(raw);
  return isFinite(v) ? v : null;
}

// MLB reports innings as "595.2" meaning 595⅔ — the decimal is a count of
// outs, not a fraction. parseFloat reads that as 595.2. The error is tiny, but
// it now feeds the starter's PA share through ip/gs, so parse it properly.
function parseIp(raw) {
  if (raw === null || raw === undefined) return null;
  const [whole, frac] = String(raw).split('.');
  const w = parseInt(whole, 10);
  if (isNaN(w)) return null;
  return w + (parseInt(frac, 10) || 0) / 3;
}

// One call returns all 30 clubs for one staff segment. Shaped to match
// getPitcherSeasonStats exactly, so scoring.js runs the identical composite
// over a single starter or a whole staff segment.
//
// The league aggregate is computed here rather than hardcoded in scoring.js
// because these baselines drift — reliever K-BB% was 13.5 in 2025 and 12.4
// through July 2026 — and a stale baseline is a silent, permanent bias on every
// hitter rather than a visible failure. That argument was always segment-blind,
// so both segments are fetched the same way now.
//
// ONE sitCode PER REQUEST. The obvious consolidation — a single call with
// `sitCodes=sp,rp` — is a trap: the endpoint truncates at 50 rows, so it
// returns 24 starting staffs and 26 bullpens instead of 30 and 30. The
// aggregate is then computed over a biased subset of clubs, and the >= 25
// guard below still passes at 26. Two requests, always. Verified: `sitCodes=rp`
// alone reports totalSplits 30.
function getStaffStats(sitCode) {
  const key = `staff_${sitCode}_${YEAR}`;
  return getCached(key, TTL.staff, async () => {
    const res = await fetch(
      `https://statsapi.mlb.com/api/v1/teams/stats?stats=statSplits&group=pitching` +
      `&sitCodes=${sitCode}&season=${YEAR}&sportIds=1&gameType=R`
    );
    const json = await res.json();

    const teams = {};
    let tER = 0, tIP = 0, tK = 0, tBB = 0, tBF = 0, tHR = 0;

    for (const group of (json.stats || [])) {
      for (const s of (group.splits || [])) {
        if (s.split?.code !== sitCode || !s.team?.id) continue;
        const st = s.stat || {};
        const ip = parseIp(st.inningsPitched);
        const bf = parseInt(st.battersFaced, 10) || 0;
        if (!ip || !bf) continue;

        const k  = parseInt(st.strikeOuts,  10) || 0;
        const bb = parseInt(st.baseOnBalls, 10) || 0;
        const hr = parseInt(st.homeRuns,    10) || 0;

        // Keyed by String: the API returns numbers, parkFactorMap is keyed by
        // strings, and mixing the two is an easy silent miss.
        teams[String(s.team.id)] = {
          era:      toNum(st.era),
          ip,
          hrPer9:   (hr / ip) * 9,
          kMinusBB: ((k - bb) / bf) * 100,
        };

        tER += parseInt(st.earnedRuns, 10) || 0;
        tIP += ip; tK += k; tBB += bb; tBF += bf; tHR += hr;
      }
    }

    const league = (tIP > 0 && tBF > 0)
      ? { rate: (tER / tIP) * 9, kbb: ((tK - tBB) / tBF) * 100, hr9: (tHR / tIP) * 9 }
      : null; // null → scoring.js falls back to its hardcoded LG_SP / LG_RP

    return { teams, league };
  // A partial response cached for 12h would silently neutralize the segment for
  // whichever teams were missing — exactly what shouldCache is for.
  }, d => d?.teams && Object.keys(d.teams).length >= 25);
}

// Only `league` is consumed for the starting-staff segment today; the per-club
// rotation stats come along because the aggregation is identical, and they are
// the natural input if a TBD starter ever needs a team-level prior.
const getStarterStats = () => getStaffStats('sp');
const getBullpenStats = () => getStaffStats('rp');

function getSchedule(date) {
  const key = `schedule_${date}`;
  return getCached(key, TTL.schedule, async () => {
    const res  = await fetch(`https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=${date}`);
    const json = await res.json();
    const map  = {};
    for (const d of (json.dates || [])) {
      for (const g of (d.games || [])) {
        const homeId    = g.teams.home.team.id;
        const awayId    = g.teams.away.team.id;
        const venueName = g.venue?.name || '';
        map[homeId] = { venueName, homeTeamId: homeId };
        map[awayId] = { venueName, homeTeamId: homeId };
      }
    }
    return map; // { teamId: { venueName, homeTeamId }, ... }
  });
}

// The search endpoint returns every person matching a name and the old code
// took people[0] on faith, then cached that choice for 30 days. "Will Smith"
// returns two: the active Dodgers catcher (669257) and a retired left-handed
// reliever (519293). Resolve the reliever for a batter row and batSide plus
// every hand split belongs to the wrong person for a month.
//
// currentTeam is NOT in the search payload, so the row's team abbreviation
// can't disambiguate here without a second request per player. `active` and
// `primaryPosition` are present and settle the realistic collisions.
function pickPerson(people, role) {
  let pool = (people ?? []).filter(p => p?.id);
  if (!pool.length) return null;

  // Role is the hard constraint and so is applied first: a batter row is
  // definitionally not a pitcher. Two-way players are safe — Ohtani's
  // primaryPosition is "TWP", not "P". Searching "Luis Garcia" returns five
  // people, and taking people[0] hands a pitcher row the first baseman.
  const wantPitcher = role === 'pitcher';
  const byRole = pool.filter(p => (p.primaryPosition?.abbreviation === 'P') === wantPitcher);
  if (byRole.length) pool = byRole;

  // `active` is only a prior — a fantasy roster holds active players — so it
  // refines what role selected rather than overriding it. Neither filter is
  // allowed to empty the pool: a stale flag should cost accuracy, not the
  // whole lookup.
  const active = pool.filter(p => p.active === true);
  if (active.length) pool = active;

  // Name alone cannot separate two active pitchers both called Luis García.
  // Closing that needs currentTeam, which the search payload omits — a second
  // request per player. Log it rather than pick silently, so a wrong split
  // traced back here has a breadcrumb.
  if (pool.length > 1) {
    console.warn('[yfbs] ambiguous name, taking first:', pool[0]?.fullName,
      pool.map(p => `${p.id}/${p.primaryPosition?.abbreviation}`));
  }

  return pool[0]; // ties keep the API's own ordering — the previous behavior
}

function getMlbPlayer(name, role) {
  // 'v2' + role: bumped so entries cached under the old undisambiguated key are
  // discarded, and so the same name looked up as a batter and as a pitcher
  // can't hand back each other's player.
  const key = `mlbPlayer_v2_${role}_${name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
  return getCached(key, TTL.mlbPlayer, async () => {
    const res  = await fetch(
      `https://statsapi.mlb.com/api/v1/people/search?names=${encodeURIComponent(name)}&sportId=1`
    );
    const json = await res.json();
    const p    = pickPerson(json.people, role);
    if (!p) return null;
    return { id: p.id, batSide: p.batSide?.code || 'R', fullName: p.fullName };
  });
}

function getBatterSplits(mlbId) {
  // 'v3': bumped when parseSplits started selecting the season-total row and
  // stopped mapping a real .000 OPS to null. Old entries carry that null, and
  // combineSamples reads it as "never faced that hand".
  const key = `splits_v3_${mlbId}_${YEAR}`;
  return getCached(key, TTL.splits, async () => {
    // Hand splits only. Home/away was dropped: a hitter's location split mostly
    // reflects the parks he played in, which the park factor already measures.
    const sitCodes = 'vl,vr';
    const [sRes, cRes] = await Promise.all([
      fetch(`https://statsapi.mlb.com/api/v1/people/${mlbId}/stats?stats=statSplits&group=hitting&season=${YEAR}&gameType=R&sitCodes=${sitCodes}`),
      fetch(`https://statsapi.mlb.com/api/v1/people/${mlbId}/stats?stats=careerStatSplits&group=hitting&gameType=R&sitCodes=vl,vr`),
    ]);
    const [sJson, cJson] = await Promise.all([sRes.json(), cRes.json()]);
    return { season: parseSplits(sJson), career: parseSplits(cJson) };
  });
}

function parseSplits(json) {
  const out = {};
  const haveTotal = new Set();

  for (const group of (json.stats || [])) {
    for (const split of (group.splits || [])) {
      const code = split.split?.code;
      if (!code) continue;

      // A player traded mid-season gets one row per code PER TEAM alongside a
      // season-total row, and the total is distinguished only by carrying no
      // `team`. Writing every row into out[code] leaves the winner to array
      // order, which the API does not document and does not hold stable:
      // Chisholm's 2024 vl rows arrive NYY (62 PA, .761) → MIA (148, .682) →
      // total (210, .705). Last-write-wins lands on the total today, but the
      // day that order changes he is silently scored on 62 PA — and 62 vs 210
      // moves the platoon regression weight enough to change the grade.
      const isTotal = !split.team;
      if (haveTotal.has(code)) continue;      // already hold the season total
      if (code in out && !isTotal) continue;  // keep first, but let a total win

      out[code] = {
        ops: toNum(split.stat?.ops),
        pa:  parseInt(split.stat?.plateAppearances, 10) || 0,
      };
      if (isTotal) haveTotal.add(code);
    }
  }
  return out; // { vl: { ops, pa }, vr: { ops, pa } }
}

function getPitcherSeasonStats(mlbId) {
  // 'v3': bumped when gs was added (v2) and again when era stopped being run
  // through `|| null`. Without the bump, entries cached under the old key keep
  // their stale shape for up to 6h and the model runs uncalibrated with no
  // visible symptom.
  const key = `pitcherStats_v3_${mlbId}_${YEAR}`;
  return getCached(key, TTL.pitcherStats, async () => {
    const res  = await fetch(
      `https://statsapi.mlb.com/api/v1/people/${mlbId}/stats?stats=season&group=pitching&season=${YEAR}&gameType=R`
    );
    const json = await res.json();
    const stat = json.stats?.[0]?.splits?.[0]?.stat;
    if (!stat) return null;

    const ip = parseIp(stat.inningsPitched) || 1;
    const bf = parseInt(stat.battersFaced, 10) || 1;
    const k  = parseInt(stat.strikeOuts,   10) || 0;
    const bb = parseInt(stat.baseOnBalls,  10) || 0;
    const hr = parseInt(stat.homeRuns,     10) || 0;

    return {
      era:      toNum(stat.era),
      ip,
      // Drives how much of the game the starter is expected to cover, and so
      // how the PAs split between him and the bullpen.
      gs:       parseInt(stat.gamesStarted, 10) || 0,
      hrPer9:   (hr / ip) * 9,
      kMinusBB: ((k - bb) / bf) * 100,
    };
  });
}

// ─── Message handler ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type !== 'FETCH_MATCHUP_DATA') return false;
  handleMatchupData(msg.rows)
    .then(results => sendResponse({ ok: true, results }))
    .catch(err    => sendResponse({ ok: false, error: err.message }));
  return true; // keep port open for async sendResponse
});

async function handleMatchupData(rows) {
  const today = new Date().toISOString().split('T')[0];

  // allSettled, not all: these five sources fail independently, and three are
  // scraped from pages that can change shape without notice. Under Promise.all
  // one Savant markup change rejects the whole message, the content script
  // bails, and every row sits on its loading placeholder forever — a total
  // outage caused by losing one of four multiplicative terms.
  //
  // Degrading per-source costs nothing to support: scoring.js is built so a
  // missing input contributes exactly 1.0, so a null here is already the
  // neutral case rather than a special one.
  const sources = [
    ['team map',      getTeamMap()],
    ['park factors',  getParkFactors()],
    ['pitcher xERA',  getPitcherXERA()],
    ['schedule',      getSchedule(today)],
    ['starter stats', getStarterStats()],
    ['bullpen stats', getBullpenStats()],
  ];
  const [teamMap, parkFactorMap, xeraMap, scheduleData, starterData, bullpenData] =
    (await Promise.allSettled(sources.map(([, p]) => p))).map((r, i) => {
      if (r.status === 'fulfilled') return r.value;
      console.warn(`[yfbs] ${sources[i][0]} unavailable, scoring without it:`,
        r.reason?.message ?? r.reason);
      return null;
    });

  // Fetch weather once per unique home venue
  const homeTeamIds = [...new Set(
    Object.values(scheduleData ?? {}).map(e => String(e.homeTeamId)))];
  const weatherEntries = await Promise.all(
    homeTeamIds.map(id => getWeather(id, today).then(w => [id, w]))
  );
  const weatherMap = Object.fromEntries(weatherEntries);

  // Process each batter concurrently
  return Promise.all(rows.map(row =>
    processRow(row, teamMap, parkFactorMap, xeraMap, scheduleData, weatherMap,
               starterData, bullpenData)));
}

async function processRow(row, teamMap, parkFactorMap, xeraMap, scheduleData, weatherMap,
                          starterData, bullpenData) {
  const base = { rowId: row.rowId, grade: null, tooltipData: null };

  if (!row.batterName) return base;

  try {
    const batterTeamId = resolveTeamId(teamMap, row.batterTeam);
    const oppTeamId    = resolveTeamId(teamMap, row.opp);

    // Use today's schedule as the authoritative source for venue and home/away.
    // scheduleData maps every team ID (home or away) to the home team ID for
    // that game, so we can derive the venue regardless of how the DOM was parsed.
    const schedEntry  = batterTeamId ? scheduleData?.[batterTeamId] : null;
    const venueTeamId = schedEntry?.homeTeamId ?? (row.isHome ? batterTeamId : oppTeamId);
    const parkFactors = venueTeamId ? (parkFactorMap?.[String(venueTeamId)] ?? null) : null;
    const weather     = venueTeamId ? (weatherMap?.[String(venueTeamId)] ?? null) : null;

    // The opposing pitcher's own home park. His rate stats were accumulated
    // ~half at that park, so we charge back its influence before multiplying by
    // today's park — otherwise a Coors pitcher at Coors is double-counted.
    const pitcherHomePark = oppTeamId ? (parkFactorMap?.[String(oppTeamId)] ?? null) : null;

    // The opposing bullpen takes ~42% of the batter's PAs. Its home park is the
    // same object as the starter's, and the de-bias fits it better: a pen throws
    // exactly half its innings at home, which is what the 0.5 exponent assumes.
    const bullpenStats = oppTeamId ? (bullpenData?.teams?.[String(oppTeamId)] ?? null) : null;

    if (!batterTeamId) console.warn('[yfbs] unknown team abbr:', row.batterTeam);
    if (!parkFactors)  console.warn('[yfbs] no park factors — venueTeamId:', venueTeamId, 'batterTeam:', row.batterTeam, 'opp:', row.opp, 'isHome:', row.isHome);

    // Batter MLB lookup + splits (parallel)
    const [batterPlayer, pitcherPlayer] = await Promise.all([
      getMlbPlayer(row.batterName, 'batter'),
      row.pitcherName ? getMlbPlayer(row.pitcherName, 'pitcher') : Promise.resolve(null),
    ]);

    if (!batterPlayer) return { ...base, grade: '?' };
    if (!pitcherPlayer) console.warn('[yfbs] pitcher not found:', row.pitcherName);

    const [splits, pitcherStats] = await Promise.all([
      getBatterSplits(batterPlayer.id),
      pitcherPlayer ? getPitcherSeasonStats(pitcherPlayer.id) : Promise.resolve(null),
    ]);

    const pitcherXERA = pitcherPlayer ? (xeraMap?.[pitcherPlayer.id] ?? null) : null;

    const scoreData = computeScore({
      batSide:      batterPlayer.batSide,
      pitcherHand:  row.pitcherHand,
      splits,
      parkFactors,
      pitcherStats,
      pitcherXERA,
      pitcherHomePark,
      starterLeague: starterData?.league ?? null,
      bullpenStats,
      bullpenLeague: bullpenData?.league ?? null,
      weather,
    });

    return {
      rowId: row.rowId,
      grade: scoreData.grade,
      tooltipData: {
        batSide:      batterPlayer.batSide,
        pitcherHand:  row.pitcherHand,
        pitcherName:  row.pitcherName,
        year:         YEAR,
        index:        Math.round(scoreData.index),
        factors:      scoreData.factors,
        splitData:    scoreData.splitData,
        // Side-resolved, not the raw multi-side object: the tooltip should show
        // the indexes the grade was computed from, labelled with which side.
        parkFactors:  scoreData.parkData,
        pitcherStats,
        pitcherXERA,
        pitcherAdj:   scoreData.pitcherAdj,
        pitcherHomePark,
        // Read by buildTooltip's bullpen section, which shows the pen's own
        // ERA/K-BB%/HR9 the way the starter section does. factors.bullpen alone
        // can't distinguish an exactly-average pen from a missing one — both
        // render +0%, since every factor here is centered on 1.0.
        bullpenStats,
        bullpenAdj:   scoreData.bullpenAdj,
        opp:          row.opp,
        weather:      scoreData.weather,
      },
    };
  } catch (err) {
    console.error('[yfbs] Error processing row', row.batterName, err);
    return base;
  }
}
