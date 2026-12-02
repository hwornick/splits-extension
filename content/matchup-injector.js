'use strict';

(function () {

// ─── Page detection ───────────────────────────────────────────────────────────

function isMyTeamMatchupPage() {
  return !!document.getElementById('statTable0');
}

// ─── DOM helpers ──────────────────────────────────────────────────────────────

// Locate the "Rating" column. Returns the 0-based index, the row it was found
// in, and the cell itself. All three callers need a different piece of that:
// extractRows wants the index, injectHeader wants the exact cell to insert
// after, and findPlayersTable only wants to know whether it exists.
//
// Searches every row because some tables carry a two-row header group where
// only the second row has "Rating". injectHeader used to re-implement this
// whole scan to recover the header row; two copies of a selector this
// brittle drift the moment Yahoo restyles the header.
function findRatingCol(table) {
  for (const row of table.querySelectorAll('tr')) {
    const cells = row.querySelectorAll('th, td');
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].textContent.trim() === 'Rating') {
        return { index: i, row, cell: cells[i] };
      }
    }
  }
  return null;
}

// Find the matchup table on any page — identified by having a "Rating" column header
function findPlayersTable() {
  for (const t of document.querySelectorAll('table')) {
    if (findRatingCol(t)) return t;
  }
  return null;
}

// ─── Row data extraction ──────────────────────────────────────────────────────

function extractPlayerCell(cells) {
  for (const cell of cells) {
    if (
      cell.querySelector('a') &&
      /[A-Z]{2,3}\s*-/.test(cell.textContent)
    ) return cell;
  }
  return null;
}

function extractPitcherCell(cells) {
  for (const cell of cells) {
    if (
      cell.querySelector('a') &&
      /[LR]HP/.test(cell.textContent)
    ) return cell;
  }
  return null;
}

function extractOppCell(cells) {
  for (const cell of cells) {
    if (/^@?\s*[A-Z]{2,3}$/.test(cell.textContent.trim())) return cell;
  }
  return null;
}

// Fallback: parse home/away + opponent from game-time text in batter cell
// Handles "vs CLE" (home) and "@ DET" (away) embedded in batter cell
function parseOppFromBatterCell(playerCell) {
  const text = playerCell.textContent || '';
  const m = text.match(/\b(vs|@)\s+([A-Z]{2,3})\b/);
  if (!m) return null;
  return { opp: m[2], isHome: m[1] === 'vs' };
}

function parseBatterTeam(playerCell) {
  const text  = playerCell.textContent || '';
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  // e.g. "COL - C" or "KC - 2B,3B"
  const line = lines.find(l => /^[A-Z]{2,3}\s*-\s*[A-Z1-9]/.test(l));
  return line ? (line.match(/^([A-Z]{2,3})/)?.[1] ?? '') : '';
}

function extractRows(table, pageId) {
  const rating = findRatingCol(table);
  if (!rating) return [];
  const ratingIdx = rating.index;

  // Data rows: have at least 3 <td> cells (header rows use only <th>)
  const dataRows = Array.from(table.querySelectorAll('tr')).filter(row =>
    row.querySelectorAll('td').length >= 3
  );

  return dataRows.map((row, idx) => {
    const cells = Array.from(row.querySelectorAll('td'));

    const playerCell  = extractPlayerCell(cells);
    const pitcherCell = extractPitcherCell(cells);

    if (!playerCell) return null;

    // Batter
    const playerLink = playerCell.querySelector('a');
    const batterName = playerLink?.textContent?.trim();
    if (!batterName) return null;

    const batterTeam = parseBatterTeam(playerCell);

    // Opponent / home-away — dedicated Opp cell or embedded in batter cell
    let opp, isHome;
    const oppCell = extractOppCell(cells);
    if (oppCell) {
      const oppText = oppCell.textContent.trim();
      isHome = !oppText.startsWith('@');
      opp    = oppText.replace(/^@\s*/, '').trim();
      // Guard: some page layouts have a separate Team column whose abbreviation
      // matches the same pattern. If we picked up the batter's own team instead
      // of the opponent, discard and fall through to the batter-cell parse.
      if (opp === batterTeam) { opp = undefined; isHome = undefined; }
    }
    if (!opp) {
      const parsed = parseOppFromBatterCell(playerCell);
      if (!parsed) return null;
      ({ opp, isHome } = parsed);
    }
    if (!opp) return null; // off day

    // Pitcher — may be absent (TBD / no starter listed yet)
    let pitcherName = null, pitcherHand = null;
    if (pitcherCell) {
      const pitcherLink = Array.from(pitcherCell.querySelectorAll('a'))
        .find(a => a.textContent.trim().length > 2 && !/^[A-Z]{2,3}$/.test(a.textContent.trim()));
      pitcherName = pitcherLink?.textContent?.trim() || null;
      if (pitcherName) {
        const handMatch = pitcherCell.textContent.match(/([LR])HP/);
        pitcherHand = handMatch?.[1] ?? 'R';
      }
    }

    return {
      rowId:       `${pageId}_${idx}`,
      row,
      ratingIdx,
      batterName,
      batterTeam,
      opp,
      isHome,
      pitcherName,
      pitcherHand,
    };
  }).filter(Boolean);
}

// ─── Column injection ─────────────────────────────────────────────────────────

function injectHeader(table) {
  if (table.querySelector('.yfbs-th')) return; // already done
  const rating = findRatingCol(table);
  if (!rating) return;
  const th = document.createElement('th');
  th.className = 'yfbs-th';
  th.innerHTML = 'Edge <span class="yfbs-star">✦</span>';
  rating.cell.insertAdjacentElement('afterend', th);
}

function injectCell(row, ratingIdx, html) {
  // Remove any previously injected cell first
  row.querySelector('.yfbs-cell')?.remove();

  const cells = row.querySelectorAll('td');
  const ratingCell = cells[ratingIdx];
  if (!ratingCell) return;

  const td = document.createElement('td');
  td.className = 'yfbs-cell';
  td.innerHTML  = html;
  ratingCell.insertAdjacentElement('afterend', td);
}

// ─── Badge + tooltip HTML ─────────────────────────────────────────────────────

function gradeClass(grade) {
  const first = grade[0];
  if (first === 'A') return 'yfbs-grade-a';
  if (first === 'B') return 'yfbs-grade-b';
  if (first === 'C') return 'yfbs-grade-c';
  if (first === 'F') return 'yfbs-grade-f';
  return 'yfbs-grade-d';
}

// Green = good for batter; higher val = better
function opsColor(val) {
  if (val === null || val === undefined) return 'yfbs-dim';
  if (val >= 0.850) return 'yfbs-good';
  if (val >= 0.700) return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = good for batter; higher index = better
function indexColor(val) {
  if (val === null || val === undefined) return 'yfbs-dim';
  if (val >= 108) return 'yfbs-good';
  if (val >= 92)  return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = good for batter; HIGHER xERA = worse pitcher = easier for batter
function xeraColor(val) {
  if (val === null || val === undefined) return 'yfbs-dim';
  if (val >= 4.5) return 'yfbs-good';
  if (val >= 3.5) return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = good for batter; LOWER K-BB% = weaker pitcher = easier for batter
function invertColor(val, goodBelow, midBelow) {
  if (val === null || val === undefined) return 'yfbs-dim';
  if (val <= goodBelow) return 'yfbs-good';
  if (val <= midBelow)  return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = good for batter; HIGHER HR/9 = easier pitcher
function hrColor(val) {
  if (val === null || val === undefined) return 'yfbs-dim';
  if (val >= 1.2) return 'yfbs-good';
  if (val >= 0.8) return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = good for batter; higher temp delta = warmer than seasonal average = better
function tempDeltaColor(delta) {
  if (delta === null || delta === undefined) return 'yfbs-dim';
  if (delta >= 8)  return 'yfbs-good';
  if (delta >= -5) return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = wind blowing out toward CF; red = blowing in
function windOutColor(windOut) {
  if (windOut === null || windOut === undefined) return 'yfbs-dim';
  if (windOut >= 5)  return 'yfbs-good';
  if (windOut >= -3) return 'yfbs-mid';
  return 'yfbs-bad';
}

// Green = this factor helps the batter. Factors are centered on 1.0.
function factorColor(f) {
  if (f === null || f === undefined) return 'yfbs-dim';
  if (f >= 1.04) return 'yfbs-good';
  if (f >= 0.96) return 'yfbs-mid';
  return 'yfbs-bad';
}

// Render a multiplicative factor as a signed percentage away from neutral.
function fmtPct(f) {
  if (f === null || f === undefined) return '—';
  const d = (f - 1) * 100;
  return `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(0)}%`;
}

function fmt3(v) { return v !== null && v !== undefined ? v.toFixed(3) : '—'; }
function fmt2(v) { return v !== null && v !== undefined ? v.toFixed(2) : '—'; }
function fmt1(v) { return v !== null && v !== undefined ? v.toFixed(1) : '—'; }

// Player and venue names reach this file from two scraped third parties —
// Yahoo's DOM and a JS variable embedded in a Savant page — and every tooltip
// string is handed to innerHTML. A stray '&' or '<' silently truncates the
// section it appears in; a tag executes in the Yahoo page context. Neither
// source is under our control, and neither is validated at the message
// boundary, so escape at the point of interpolation.
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function tipRow(label, valueHtml, colorCls) {
  return `<div class="yfbs-tip-row">
    <span class="yfbs-tip-label">${label}</span>
    <span class="yfbs-tip-val ${colorCls}">${valueHtml}</span>
  </div>`;
}

function buildTooltip(td) {
  if (!td) return '';
  const {
    batSide, pitcherHand, pitcherName, year,
    index, factors, splitData, parkFactors,
    pitcherStats, pitcherXERA, pitcherAdj, pitcherHomePark,
    bullpenStats, bullpenAdj, opp, weather,
  } = td;

  const vsLabel  = pitcherHand === 'L' ? 'vs LHP' : 'vs RHP';
  const batLabel = batSide === 'S' ? 'switch hitter' : (batSide === 'L' ? 'L batter' : 'R batter');
  const handLabel = pitcherHand === 'L' ? 'LHP' : 'RHP';
  const yr = year ?? new Date().getFullYear();

  // ── Edge breakdown ────────────────────────────────────────────────────────
  // The four factors multiply out to the index, so the grade is fully explained
  // by these rows. Without them a multiplicative score is impossible to trust.
  //
  // "Pitcher" is the whole opposing STAFF, PA-weighted: the batter takes ~2-3 of
  // his PAs against the listed starter and the rest against the bullpen, so the
  // model blends the two segments rather than charging the game to the starter.
  // factors.pitcher is defined to make the four-way product close exactly; the
  // Starter/Bullpen rows below break it open.
  let edgeSection = '';
  if (factors) {
    const spPct  = factors.spShare !== undefined
      ? ` <span class="yfbs-note">${Math.round(factors.spShare * 100)}% PA</span>` : '';
    const penPct = factors.spShare !== undefined
      ? ` <span class="yfbs-note">${Math.round((1 - factors.spShare) * 100)}% PA</span>` : '';

    const segmentRows = factors.starter !== undefined
      ? tipRow(`&nbsp;&nbsp;Starter${spPct}`, fmtPct(factors.starter), factorColor(factors.starter)) +
        tipRow(`&nbsp;&nbsp;Bullpen${penPct}`, fmtPct(factors.bullpen), factorColor(factors.bullpen))
      : '';

    edgeSection = `
      <div class="yfbs-tip-section">
        <div class="yfbs-tip-header">Edge — index ${index ?? '—'}</div>
        ${tipRow('Bat',     fmtPct(factors.bat),     factorColor(factors.bat))}
        ${tipRow('Park',    fmtPct(factors.park),    factorColor(factors.park))}
        ${tipRow('Staff',   fmtPct(factors.pitcher), factorColor(factors.pitcher))}
        ${segmentRows}
        ${tipRow('Weather', fmtPct(factors.weather), factorColor(factors.weather))}
      </div>`;
  }

  // ── Splits section ────────────────────────────────────────────────────────
  let splitsSection = '';
  if (splitData) {
    const sPA  = splitData.seasonPA ?? 0;
    const cPA  = splitData.careerPA ?? 0;
    const sOPS = splitData.seasonOPS;
    const cOPS = splitData.careerOPS;
    const proj = splitData.projOPS;
    const base = splitData.baselineOPS;

    const sVal = sOPS !== null ? fmt3(sOPS) : '<em class="yfbs-note">—</em>';
    const cVal = cOPS !== null ? fmt3(cOPS) : '<em class="yfbs-note">—</em>';

    const headLabel = pitcherHand ? `${vsLabel} (${batLabel})` : `all pitchers (${batLabel})`;

    // Projected is NOT a blend of the two rows above it — it comes from overall
    // talent (both hands) plus a regressed platoon adjustment, so it won't
    // always fall between the Season and Career values.
    splitsSection = `
      <div class="yfbs-tip-section">
        <div class="yfbs-tip-header">Splits — ${headLabel}</div>
        ${tipRow(`${yr} (${sPA} PA)`, sVal, sOPS !== null ? opsColor(sOPS) : 'yfbs-dim')}
        ${tipRow(`Career (${cPA} PA)`, cVal, cOPS !== null ? opsColor(cOPS) : 'yfbs-dim')}
        ${tipRow('Projected', fmt3(proj), factorColor(base ? proj / base : null))}
      </div>`;
  }

  // ── Park section ──────────────────────────────────────────────────────────
  let parkSection;
  if (parkFactors) {
    // Savant's indexes differ by bat side — Citizens Bank is a 130 HR park for a
    // lefty and a 101 for a righty — so the header names the side these are for.
    const sideNote = parkFactors.sideLabel
      ? ` <span class="yfbs-note">(${esc(parkFactors.sideLabel)})</span>`
      : '';
    const idx = v => (v === null || v === undefined || !isFinite(v)) ? '—' : String(v);

    parkSection = `
      <div class="yfbs-tip-section">
        <div class="yfbs-tip-header">Park — ${esc(parkFactors.venueName)}${sideNote}</div>
        ${tipRow('HR index',   idx(parkFactors.indexHR),   indexColor(parkFactors.indexHR))}
        ${tipRow('Runs index', idx(parkFactors.indexRuns), indexColor(parkFactors.indexRuns))}
        ${tipRow('Hits index', idx(parkFactors.indexHits), indexColor(parkFactors.indexHits))}
      </div>`;
  } else {
    parkSection = `
      <div class="yfbs-tip-section">
        <div class="yfbs-tip-header">Park</div>
        <div class="yfbs-tip-row"><span class="yfbs-dim">data unavailable</span></div>
      </div>`;
  }

  // ── Pitcher section (omitted when no starter listed) ─────────────────────
  let pitcherSection = '';
  if (pitcherName) {
    if (pitcherStats) {
      const kbbVal = pitcherStats.kMinusBB ?? null;

      // Prefer the park-adjusted values — they are what the score uses, so the
      // colors agree with the grade. Raw is shown alongside when the adjustment
      // is large enough to notice (e.g. a Coors pitcher).
      const isXera   = pitcherXERA !== null && pitcherXERA !== undefined;
      const rawRate  = isXera ? pitcherXERA : (pitcherStats.era ?? null);
      const adjRate  = (isXera ? pitcherAdj?.xeraAdj : pitcherAdj?.eraAdj) ?? rawRate;
      const rawHr9   = pitcherStats.hrPer9 ?? null;
      const adjHr9   = pitcherAdj?.hr9Adj ?? rawHr9;

      const rateLabel   = isXera ? 'xERA' : 'ERA';
      const rateDisplay = adjRate !== null ? fmt2(adjRate) : '—';

      const parkNote = pitcherAdj?.adjusted && pitcherHomePark?.venueName
        ? `<div class="yfbs-tip-row"><span class="yfbs-dim">home park removed: ${esc(pitcherHomePark.venueName)}</span></div>`
        : '';

      pitcherSection = `
        <div class="yfbs-tip-section">
          <div class="yfbs-tip-header">${esc(pitcherName)} — ${handLabel}</div>
          ${tipRow(rateLabel, rateDisplay, xeraColor(adjRate))}
          ${tipRow('K-BB%',  kbbVal !== null ? fmt1(kbbVal) + '%' : '—', invertColor(kbbVal, 10, 20))}
          ${tipRow('HR/9',   adjHr9 !== null ? fmt1(adjHr9) : '—', hrColor(adjHr9))}
          ${parkNote}
        </div>`;
    } else {
      pitcherSection = `
        <div class="yfbs-tip-section">
          <div class="yfbs-tip-header">${esc(pitcherName)} — ${handLabel}</div>
          <div class="yfbs-tip-row"><span class="yfbs-dim">data unavailable</span></div>
        </div>`;
    }
  }

  // ── Bullpen section ───────────────────────────────────────────────────────
  // Mirrors the starter section, for the same reason it exists: the Edge rows
  // show WHAT each segment did to the grade, not why. It also disambiguates the
  // one thing the Edge rows genuinely cannot — a bullpen at +0% is either
  // exactly league-average or missing, and those read identically by design,
  // since every factor in this model is centered on 1.0.
  //
  // Thresholds are the starter-calibrated ones. Reliever league rates run close
  // enough (ERA 4.17 vs xERA 4.10, K-BB% 12.5 vs 13.0) that they land an average
  // pen in the middle band, which is what the colors need to mean.
  let bullpenSection = '';
  {
    const penLabel = opp ? `${esc(opp)} bullpen` : 'Opposing bullpen';
    if (bullpenStats) {
      const penKbb = bullpenStats.kMinusBB ?? null;
      const penRaw = bullpenStats.era ?? null;
      // The pen has no xERA — Savant's leaderboard is per-player — so this is
      // always the ERA path, and always park-adjusted.
      const penEra = bullpenAdj?.eraAdj ?? penRaw;
      const penHr9 = bullpenAdj?.hr9Adj ?? (bullpenStats.hrPer9 ?? null);

      const penParkNote = bullpenAdj?.adjusted && pitcherHomePark?.venueName
        ? `<div class="yfbs-tip-row"><span class="yfbs-dim">home park removed: ${esc(pitcherHomePark.venueName)}</span></div>`
        : '';

      bullpenSection = `
        <div class="yfbs-tip-section">
          <div class="yfbs-tip-header">${penLabel}</div>
          ${tipRow('ERA',    penEra !== null ? fmt2(penEra) : '—', xeraColor(penEra))}
          ${tipRow('K-BB%',  penKbb !== null ? fmt1(penKbb) + '%' : '—', invertColor(penKbb, 10, 20))}
          ${tipRow('HR/9',   penHr9 !== null ? fmt1(penHr9) : '—', hrColor(penHr9))}
          ${penParkNote}
        </div>`;
    } else {
      bullpenSection = `
        <div class="yfbs-tip-section">
          <div class="yfbs-tip-header">${penLabel}</div>
          <div class="yfbs-tip-row"><span class="yfbs-dim">data unavailable — scored neutral</span></div>
        </div>`;
    }
  }

  // ── Weather section ───────────────────────────────────────────────────────
  let weatherSection = '';
  if (weather) {
    if (weather.dome) {
      weatherSection = `
        <div class="yfbs-tip-section">
          <div class="yfbs-tip-header">Weather</div>
          <div class="yfbs-tip-row"><span class="yfbs-dim">indoor venue</span></div>
        </div>`;
    } else {
      // Guard the reading itself, not only its baseline. weatherFactorOf gets
      // this right by running num() over both sides; this branch checked only
      // tempBaseline, so a null temp against the 72° fallback rendered
      // "0°F (−72° vs 72° ref)" — a precise, confident, entirely invented
      // number, colored red. A missing reading must read as missing.
      const isNum      = v => typeof v === 'number' && isFinite(v);
      const hasTemp    = isNum(weather.temp);
      const hasBase    = isNum(weather.tempBaseline);
      const tempDelta  = (hasTemp && hasBase) ? weather.temp - weather.tempBaseline : null;
      // Say which reference the delta is against — a league fallback is a
      // weaker signal than the venue's own seasonal mean, and hiding that would
      // make a degraded score look identical to a good one.
      const refLabel   = weather.tempBaselineFallback ? 'vs 72° ref' : 'vs avg';
      const tempDisp   = !hasTemp
        ? '—'
        : tempDelta !== null
          ? `${Math.round(weather.temp)}°F (${tempDelta >= 0 ? '+' : ''}${Math.round(tempDelta)}° ${refLabel})`
          : `${Math.round(weather.temp)}°F`;

      // windSpeed/windOut are null when the hourly window had no usable wind
      // hours, which is distinct from a genuine calm.
      const hasWind  = isNum(weather.windSpeed);
      const windOut  = weather.windOut ?? 0;
      const windDir  = windOut > 3 ? 'out' : windOut < -3 ? 'in' : 'cross';
      const windDisp = !hasWind
        ? '—'
        : weather.windSpeed < 2 ? 'calm' : `${Math.round(weather.windSpeed)} mph ${windDir}`;

      weatherSection = `
        <div class="yfbs-tip-section">
          <div class="yfbs-tip-header">Weather</div>
          ${tipRow('Temp', tempDisp, tempDelta !== null ? tempDeltaColor(tempDelta) : 'yfbs-dim')}
          ${tipRow('Wind', windDisp, hasWind ? windOutColor(windOut) : 'yfbs-dim')}
        </div>`;
    }
  }

  return `<div class="yfbs-tooltip">${edgeSection}${splitsSection}${parkSection}${pitcherSection}${bullpenSection}${weatherSection}</div>`;
}

function buildBadgeHTML(grade, tooltipData) {
  const cls     = gradeClass(grade);
  const tooltip = buildTooltip(tooltipData);
  return `<div class="yfbs-wrap">
    <span class="yfbs-badge ${cls}">${grade}</span>
    ${tooltip}
  </div>`;
}

// ─── Main injection flow ──────────────────────────────────────────────────────

let injecting = false;

async function runInjection() {
  if (injecting) return;
  injecting = true;
  try {
    await doInjection();
  } catch (err) {
    console.error('[yfbs] injection error:', err);
  } finally {
    injecting = false;
  }
}

async function doInjection() {
  let table, rows, pageId;

  if (isMyTeamMatchupPage()) {
    table  = document.getElementById('statTable0');
    pageId = 'myteam';
  } else {
    table  = findPlayersTable();
    if (!table) return;
    pageId = 'players';
  }

  if (!table) return;

  rows = extractRows(table, pageId);
  if (!rows.length) return;

  // Inject header (idempotent)
  injectHeader(table);

  // Show loading state in each row
  for (const r of rows) {
    injectCell(r.row, r.ratingIdx, '<span class="yfbs-loading">…</span>');
  }

  // Ask background for scored data
  const payload = rows.map(r => ({
    rowId:       r.rowId,
    batterName:  r.batterName,
    batterTeam:  r.batterTeam,
    opp:         r.opp,
    isHome:      r.isHome,
    pitcherName: r.pitcherName,
    pitcherHand: r.pitcherHand,
  }));

  // Whatever goes wrong from here on, the loading placeholders injected above
  // must not be what the user is left looking at. Returning early leaves every
  // row showing "…" indefinitely, which reads as "still working" forever rather
  // than as a failure.
  const clearRows = () => {
    for (const r of rows) {
      injectCell(r.row, r.ratingIdx, '<span class="yfbs-na">—</span>');
    }
  };

  let response;
  try {
    response = await chrome.runtime.sendMessage({ type: 'FETCH_MATCHUP_DATA', rows: payload });
  } catch (err) {
    console.error('[yfbs] sendMessage failed:', err);
    clearRows();
    return;
  }

  if (!response?.ok || !Array.isArray(response.results)) {
    console.error('[yfbs] scoring failed:', response?.error ?? 'no response');
    clearRows();
    return;
  }

  const byId = Object.fromEntries(response.results.map(r => [r.rowId, r]));

  for (const r of rows) {
    const result = byId[r.rowId];
    if (!result?.grade) {
      injectCell(r.row, r.ratingIdx, '<span class="yfbs-na">—</span>');
    } else {
      injectCell(r.row, r.ratingIdx, buildBadgeHTML(result.grade, result.tooltipData));
    }
  }

  // Attach flip-detector to all newly injected wraps
  attachFlipDetectors(table);
}

// ─── Tooltip flip: right-side → flip left ────────────────────────────────────

function attachFlipDetectors(table) {
  table.querySelectorAll('.yfbs-wrap').forEach(wrap => {
    if (wrap.dataset.yfbsBound) return; // listeners already attached
    wrap.dataset.yfbsBound = '1';
    const tooltip = wrap.querySelector('.yfbs-tooltip');
    if (!tooltip) return;

    wrap.addEventListener('mouseenter', () => {
      // Measure actual tooltip dimensions off-screen (visibility:hidden)
      tooltip.style.display    = 'block';
      tooltip.style.visibility = 'hidden';
      const tipW = tooltip.offsetWidth;
      const tipH = tooltip.offsetHeight;
      tooltip.style.visibility = '';

      const rect   = wrap.getBoundingClientRect();
      const gap    = 10;
      const margin = 8;

      // Horizontal: right of badge, flip left if near right edge
      const goRight = (rect.right + gap + tipW) <= (window.innerWidth - margin);
      const left    = goRight ? rect.right + gap : rect.left - gap - tipW;

      // Vertical: center on badge, clamped within viewport
      let top = rect.top + rect.height / 2 - tipH / 2;
      top = Math.max(margin, Math.min(top, window.innerHeight - tipH - margin));

      // Arrow: track actual badge midpoint relative to final tooltip position
      const badgeMidY  = rect.top + rect.height / 2;
      const arrowTopPx = Math.max(12, Math.min(tipH - 12, badgeMidY - top));
      tooltip.style.setProperty('--yfbs-arrow-top', arrowTopPx + 'px');

      tooltip.style.top  = top  + 'px';
      tooltip.style.left = left + 'px';

      wrap.classList.toggle('yfbs-flip', !goRight);
    });

    wrap.addEventListener('mouseleave', () => {
      tooltip.style.display = 'none';
    });
  });
}

// ─── SPA navigation handling ──────────────────────────────────────────────────

let debounceTimer = null;

function scheduleInjection() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(runInjection, 600);
}

// MutationObserver: fires when Yahoo dynamically loads tab content or the player table
let observer = null;

function startObserver() {
  if (observer) observer.disconnect();
  observer = new MutationObserver(mutations => {
    if (injecting) return;
    const hasNew = mutations.some(m => m.type === 'childList' && m.addedNodes.length > 0);
    if (!hasNew) return;

    const table = document.getElementById('statTable0') || findPlayersTable();
    if (!table) return;

    // Re-inject if our header is gone, or if any of our injected cells were
    // truly removed (e.g. Yahoo recreated rows during a player position swap).
    // Nodes that were merely moved within the table still pass table.contains(),
    // so they don't trigger a spurious re-inject.
    const cellRemoved = mutations.some(m =>
      m.type === 'childList' &&
      Array.from(m.removedNodes).some(n =>
        n.nodeType === 1 &&
        !table.contains(n) &&
        (n.classList.contains('yfbs-cell') || n.querySelector?.('.yfbs-cell') !== null)
      )
    );

    if (!table.querySelector('.yfbs-th') || cellRemoved) {
      scheduleInjection();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

// Hook pushState / replaceState for Players page URL changes
function hookHistory() {
  const wrap = fn => function (...args) {
    fn.apply(history, args);
    scheduleInjection();
  };
  history.pushState    = wrap(history.pushState);
  history.replaceState = wrap(history.replaceState);
  window.addEventListener('popstate', scheduleInjection);
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

function init() {
  hookHistory();
  startObserver();
  setTimeout(runInjection, 800); // initial run after page settles
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

})();
