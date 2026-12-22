// ============================================================
// DODEKA SPORT – Statistics Page Logic
// ============================================================

let allSeasons    = [];
let currentSeason = null;
let statsData     = [];
let sortCol       = 'doelpunten';
let sortAsc       = false;
let isAdmin       = false;   // set true once admin is confirmed
let last5Data     = null;    // cached last-5 data, loaded on page boot
let last5Loading  = false;
let last5Sort     = 'name';  // 'name' (A→Z) or 'pct_desc' (🔄% hoog→laag)

// ── Boot ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  // Auth gate: check login first — redirect if not logged in
  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) {
    window.location.href = 'login.html?redirect=statistieken.html';
    return;
  }

  // User is logged in — reveal the page
  document.getElementById('auth-gate').style.display = 'none';

  await checkAuthState(user);

  showSpinner(true);
  await loadSeasons();
  // Independent of the season selector: show the last-5-games section (if the page has one)
  if (document.getElementById('last5-list')) loadLast5();
  showSpinner(false);

  // Listen for modal open event
  document.getElementById('gameModal')
    .addEventListener('show.bs.modal', guOpen);
  document.getElementById('playersPanel')
    .addEventListener('show.bs.offcanvas', plOpen);
});

// ── Auth ──────────────────────────────────────────────────────
async function checkAuthState(user) {
  if (!user) {
    const { data: { user: u } } = await supabaseClient.auth.getUser();
    user = u;
  }
  const navAuth = document.getElementById('nav-auth');
  if (!user) {
    navAuth.innerHTML = `<a href="login.html" class="nav-auth__btn">Inloggen</a>`;
    return;
  }

  const { data: adminRow } = await supabaseClient
    .from('admins').select('user_id').eq('user_id', user.id).maybeSingle();

  if (adminRow) {
    isAdmin = true;
    navAuth.innerHTML =
      `<a href="admin.html" class="nav-auth__btn nav-auth__btn--accent">⚙ Beheer</a>
       <button type="button" onclick="signOut()" class="nav-auth__btn">Uitloggen</button>`;
    document.getElementById('admin-fab').style.display = 'block';
    // Show the edit-actions column header in the matches table
    document.getElementById('matches-actions-th')?.classList.remove('d-none');
    await guLoadPlayers();  // pre-load players for the panel
  } else {
    navAuth.innerHTML =
      `<button type="button" onclick="signOut()" class="nav-auth__btn">Uitloggen</button>`;
  }
}

async function signOut() {
  await supabaseClient.auth.signOut();
  window.location.reload();
}

// ── Seasons ───────────────────────────────────────────────────
async function loadSeasons() {
  const { data, error } = await supabaseClient
    .from('seasons').select('*').order('naam', { ascending: false });

  if (error) {
    showDbError(`Fout bij laden: ${error.message}`);
    return;
  }
  if (!data || data.length === 0) {
    showDbError();   // shows the seed_data.sql hint
    return;
  }

  allSeasons = data;
  renderSeasonButtons();

  const current = data.find(s => s.is_current) || data[0];
  if (current) await selectSeason(current);
}

function renderSeasonButtons() {
  const container = document.getElementById('season-buttons');
  const allBtn = `<button class="btn btn-sm btn-outline-secondary season-btn"
           data-id="all" onclick="selectAllSeasons()">
     🏆 Alle seizoenen
   </button>`;
  const seasonBtns = allSeasons.map(s =>
    `<button class="btn btn-sm btn-outline-secondary season-btn"
             data-id="${s.id}" onclick="selectSeason_id('${s.id}')">
       ${s.naam}
     </button>`
  ).join('');
  // "Alle seizoenen" only makes sense where the player-stats table is shown
  container.innerHTML = (document.getElementById('stats-tbody') ? allBtn : '') + seasonBtns;
}

async function selectSeason_id(id) {
  const season = allSeasons.find(s => s.id === id);
  if (season) await selectSeason(season);
}

// Show or hide the season-only sections (laatste 5 + wedstrijden)
function setSeasonSections(show) {
  ['sec-last5', 'sec-matches'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.hidden = !show;
  });
  document.getElementById('main')?.classList.toggle('is-all-seasons', !show);
}

async function selectAllSeasons() {
  currentSeason = null;

  // Hide the post-game button — it only applies to a specific season
  if (isAdmin) document.getElementById('admin-fab').style.display = 'none';

  document.querySelectorAll('.season-btn').forEach(b => {
    const active = b.dataset.id === 'all';
    b.classList.toggle('active',               active);
    b.classList.toggle('btn-danger',           active);
    b.classList.toggle('btn-outline-secondary', !active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  // All seasons: only the player-stats table is shown
  setSeasonSections(false);
  const sumEl = document.getElementById('season-summary');
  if (sumEl) sumEl.innerHTML = '';
  loadAllSummary();
  const standEl = document.getElementById('standings-body');
  if (standEl) standEl.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">Selecteer een seizoen voor de stand.</td></tr>';

  showSpinner(true);
  await loadAllStats();
  showSpinner(false);
}

async function selectSeason(season) {
  currentSeason = season;

  // Show the post-game button when a specific season is selected
  if (isAdmin) document.getElementById('admin-fab').style.display = 'block';

  document.querySelectorAll('.season-btn').forEach(b => {
    const active = b.dataset.id === season.id;
    b.classList.toggle('active',              active);
    b.classList.toggle('btn-danger',          active);
    b.classList.toggle('btn-outline-secondary', !active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  setSeasonSections(true);

  showSpinner(true);
  await Promise.all([
    loadStats(season.id),
    loadMatches(season.id),
    loadStandings(season.id),
  ]);
  showSpinner(false);
}

// ── Player Stats (per seizoen) ────────────────────────────────
async function loadStats(seasonId) {
  // Step 1: match IDs for this season (for attendance).
  // Friendly games are excluded — they never count toward statistics.
  const { data: matches, error: mErr } = await supabaseClient
    .from('matches').select('id, is_friendly').eq('season_id', seasonId);

  if (mErr) { showError('Kon wedstrijden niet laden: ' + mErr.message); return; }

  const matchIds = (matches || []).filter(m => !m.is_friendly).map(m => m.id);
  if (!matchIds.length) {
    statsData = [];
    renderStats();
    return;
  }

  // Step 2: aanwezigheid (per match) + historical stats (goals/assists/cards/motm per season)
  const [playersRes, aanwRes, histRes] = await Promise.all([
    supabaseClient.from('players').select('id, naam, nummer, started_season_id, ended_season_id').order('naam'),
    supabaseClient.from('aanwezigheid').select('player_id, status, match_id').in('match_id', matchIds),
    supabaseClient.from('historical_season_stats').select('player_id, doelpunten, assists, gele_kaarten, motm').eq('season_id', seasonId),
  ]);

  const aanw = aanwRes.data  || [];
  const hist = histRes.data  || [];

  // Helper: get season naam by id from allSeasons
  const seasonNaam = id => allSeasons.find(s => s.id === id)?.naam || null;
  const currentNaam = currentSeason.naam;

  // Filter players active in this season
  const seasonPlayers = (playersRes.data || []).filter(p => {
    const startNaam = seasonNaam(p.started_season_id);
    const endNaam   = seasonNaam(p.ended_season_id);
    const startOk = !p.started_season_id || (startNaam !== null && startNaam <= currentNaam);
    const endOk   = !p.ended_season_id   || (endNaam   !== null && currentNaam <= endNaam);
    return startOk && endOk;
  });

  // Step 3: build per-match team size (volledig + gewisseld + keeper ≥ 11 → qualifies for wissel%)
  const matchTeamSize = {};
  for (const r of aanw) {
    if (['volledig', 'gewisseld', 'keeper'].includes(r.status)) {
      matchTeamSize[r.match_id] = (matchTeamSize[r.match_id] || 0) + 1;
    }
  }

  // Step 4: aggregate per player
  statsData = seasonPlayers.map(p => {
    const pRows     = aanw.filter(r => r.player_id === p.id);
    const volledig  = pRows.filter(r => r.status === 'volledig').length;
    const gewisseld = pRows.filter(r => r.status === 'gewisseld').length;
    const keeper    = pRows.filter(r => r.status === 'keeper').length;
    const gespeeld  = volledig + gewisseld + keeper;
    const aanwezig  = gespeeld + pRows.filter(r => ['toeschouwer','aanwezig'].includes(r.status)).length;

    // Wissel % — only count matches where team had ≥ 11 players; exclude keeper games
    const qualGespeeld  = pRows.filter(r =>
      ['volledig', 'gewisseld'].includes(r.status) && (matchTeamSize[r.match_id] || 0) >= 11
    ).length;
    const qualGewisseld = pRows.filter(r =>
      r.status === 'gewisseld' && (matchTeamSize[r.match_id] || 0) >= 11
    ).length;

    const h = hist.find(r => r.player_id === p.id) || {};
    return {
      player_id:            p.id,
      naam:                 p.naam,
      nummer:               p.nummer,
      wedstrijden_gespeeld: matchIds.length,
      aanwezig,
      gewisseld,
      gespeeld,
      wissel_pct:   qualGespeeld > 0 ? Math.round(qualGewisseld / qualGespeeld * 100) : null,
      doelpunten:   h.doelpunten   || 0,
      assists:      h.assists      || 0,
      gele_kaarten: h.gele_kaarten || 0,
      rode_kaarten: 0,
      motm:         h.motm         || 0,
      keeper,
    };
  }).filter(p => p.aanwezig > 0 || p.doelpunten > 0 || p.assists > 0 || p.motm > 0 || p.gele_kaarten > 0);

  renderStats();
}

// ── Player Stats (alle seizoenen) ─────────────────────────────
async function loadAllStats() {
  // Query only historical_season_stats (pre-aggregated) — avoids
  // Supabase's 1000-row limit on aanwezigheid and the URL-length
  // issue when passing 190+ match UUIDs to an .in() filter.
  const [playersRes, histRes] = await Promise.all([
    supabaseClient.from('players').select('id, naam, nummer').order('naam'),
    supabaseClient.from('historical_season_stats')
      .select('player_id, aanwezig, gespeeld, gewisseld, keeper_games, doelpunten, assists, gele_kaarten, motm'),
  ]);

  const hist = histRes.data || [];

  // Sum all seasons per player
  const byPlayer = {};
  for (const r of hist) {
    if (!byPlayer[r.player_id]) byPlayer[r.player_id] = {
      aanwezig: 0, gespeeld: 0, gewisseld: 0, keeper_games: 0,
      doelpunten: 0, assists: 0, gele_kaarten: 0, motm: 0,
    };
    const b = byPlayer[r.player_id];
    b.aanwezig     += r.aanwezig     || 0;
    b.gespeeld     += r.gespeeld     || 0;
    b.gewisseld    += r.gewisseld    || 0;
    b.keeper_games += r.keeper_games || 0;
    b.doelpunten   += r.doelpunten   || 0;
    b.assists      += r.assists      || 0;
    b.gele_kaarten += r.gele_kaarten || 0;
    b.motm         += r.motm         || 0;
  }

  statsData = (playersRes.data || []).map(p => {
    const b = byPlayer[p.id] || {};
    const gespeeld  = b.gespeeld  || 0;
    const gewisseld = b.gewisseld || 0;
    return {
      player_id:            p.id,
      naam:                 p.naam,
      nummer:               p.nummer,
      aanwezig:             b.aanwezig     || 0,
      gespeeld,
      gewisseld,
      keeper:               b.keeper_games || 0,
      wissel_pct:   gespeeld > 0 ? Math.round(gewisseld / gespeeld * 100) : null,
      doelpunten:   b.doelpunten   || 0,
      assists:      b.assists      || 0,
      gele_kaarten: b.gele_kaarten || 0,
      rode_kaarten: 0,
      motm:         b.motm         || 0,
    };
  }).filter(p => p.aanwezig > 0 || p.doelpunten > 0 || p.assists > 0 || p.motm > 0 || p.gele_kaarten > 0);

  renderStats();
}

function renderStats() {
  const tbody = document.getElementById('stats-tbody');
  if (!tbody) return;   // page without the player-stats table (data still feeds the admin panel)
  if (!statsData.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Geen data voor dit seizoen.</td></tr>';
    return;
  }

  const sorted = [...statsData].sort((a, b) => {
    const va = a[sortCol], vb = b[sortCol];
    // Nulls always sink to the bottom regardless of sort direction
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'number') return sortAsc ? va - vb : vb - va;
    return sortAsc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
  });

  tbody.innerHTML = sorted.map(p => {
    const wPct = p.wissel_pct !== null ? `${p.wissel_pct}%` : '–';
    const wColor = p.wissel_pct !== null
      ? (p.wissel_pct >= 50 ? '#dc3545' : p.wissel_pct >= 25 ? '#fd7e14' : '#6c757d')
      : '';
    return `<tr>
      <td>${p.naam}</td>
      <td class="text-center">
        <span class="badge bg-success stat-badge">${p.aanwezig}</span>
      </td>
      <td class="text-center">
        <span class="text-muted" style="font-size:.8rem;${wColor ? `color:${wColor}!important;font-weight:600` : ''}">${wPct}</span>
      </td>
      <td class="text-center fw-bold">${p.doelpunten || 0}</td>
      <td class="text-center">${p.assists || 0}</td>
      <td class="text-center">${p.gele_kaarten ? `<span class="badge text-dark stat-badge" style="background:#ffc107">${p.gele_kaarten}</span>` : '–'}</td>
      <td class="text-center">${p.rode_kaarten ? `<span class="badge bg-danger stat-badge">${p.rode_kaarten}</span>` : '–'}</td>
      <td class="text-center">${p.motm ? `<span class="badge stat-badge" style="background:#a00a30">⭐ ${p.motm}</span>` : '–'}</td>
      <td class="text-center">${p.keeper ? `<span class="badge stat-badge bg-secondary">🧤 ${p.keeper}</span>` : '–'}</td>
    </tr>`;
  }).join('');
}

// ── Export spelersstatistieken naar Excel ─────────────────────
function exportStats() {
  if (!statsData || !statsData.length) return;

  // Zelfde sortering als de tabel
  const sorted = [...statsData].sort((a, b) => {
    const va = a[sortCol], vb = b[sortCol];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'number') return sortAsc ? va - vb : vb - va;
    return sortAsc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
  });

  // Rijen opbouwen met leesbare kolomnamen
  const rows = sorted.map(p => ({
    'Naam':              p.naam,
    'Aanwezig':          p.aanwezig,
    'Gespeeld':          p.gespeeld,
    'Gewisseld %':       p.wissel_pct !== null ? p.wissel_pct : '',
    'Doelpunten':        p.doelpunten || 0,
    'Assists':           p.assists    || 0,
    'Gele kaarten':      p.gele_kaarten || 0,
    'Rode kaarten':      p.rode_kaarten || 0,
    'Man of the Match':  p.motm        || 0,
    'Keeper':            p.keeper      || 0,
  }));

  const ws = XLSX.utils.json_to_sheet(rows);

  // Kolombreedte automatisch aanpassen
  const colWidths = Object.keys(rows[0]).map(k => ({ wch: Math.max(k.length, 10) }));
  ws['!cols'] = colWidths;

  const wb = XLSX.utils.book_new();
  const sheetName = currentSeason ? currentSeason.naam : 'Alle seizoenen';
  XLSX.utils.book_append_sheet(wb, ws, sheetName.substring(0, 31));

  const seizoenLabel = currentSeason ? currentSeason.naam.replace(/\//g, '-') : 'alle-seizoenen';
  XLSX.writeFile(wb, `Dodeka-statistieken-${seizoenLabel}.xlsx`);
}

// ── Sort ──────────────────────────────────────────────────────
document.querySelectorAll('th.sortable').forEach(th => {
  th.addEventListener('click', () => {
    const col = th.dataset.col;
    if (sortCol === col) sortAsc = !sortAsc;
    else { sortCol = col; sortAsc = col === 'naam'; }
    renderStats();
    document.querySelectorAll('th.sortable .sort-icon').forEach(el => el.textContent = '↕');
    th.querySelector('.sort-icon').textContent = sortAsc ? '↑' : '↓';
  });
});

// ── Matches (wedstrijdhistoriek) ──────────────────────────────
const RESULT_LABEL = { w: 'Gewonnen', g: 'Gelijk', v: 'Verloren' };

async function loadMatches(seasonId) {
  const list  = document.getElementById('matches-list');
  const sumEl = document.getElementById('season-summary');
  if (!list) return;

  const { data, error } = await supabaseClient
    .from('matches').select('*').eq('season_id', seasonId).order('datum', { ascending: false });

  if (error) {
    list.innerHTML = `<li class="match-empty text-danger">Kon wedstrijden niet laden: ${escHtml(error.message)}</li>`;
    return;
  }
  if (!data || !data.length) {
    list.innerHTML = '<li class="match-empty">Geen wedstrijden gevonden.</li>';
    if (sumEl) sumEl.innerHTML = '';
    return;
  }

  const sum = summarizeMatches(data);

  list.innerHTML = data.map(m => {
    const sd = m.score_dodeka, st = m.score_tegenstander;
    const has = sd !== null && sd !== undefined && st !== null && st !== undefined;
    const u = m.uitslag || '';
    const forfait = u.startsWith('f');
    // Use the stored uitslag (handles forfait); fall back to the score
    const base = u ? (forfait ? u[1] : u) : (has ? (sd > st ? 'w' : sd === st ? 'g' : 'v') : '');

    const datum = m.datum
      ? new Date(m.datum).toLocaleDateString('nl-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '?';
    const opp   = escHtml(m.tegenstander);
    // Conventional order: home team first
    const teams = m.is_thuis ? `Dodeka – ${opp}` : `${opp} – Dodeka`;
    const score = has ? (m.is_thuis ? `${sd}–${st}` : `${st}–${sd}`) : '–';
    const label = RESULT_LABEL[base]
      ? RESULT_LABEL[base] + (forfait ? ' (forfait)' : '')
      : 'Nog te spelen';
    const friendly = m.is_friendly
      ? ' <span class="match__tag" title="Telt niet mee in de statistieken">Vriendschappelijk</span>'
      : '';
    const editBtn = isAdmin
      ? `<button type="button" class="match__edit" onclick="guOpenMatch('${m.id}')"
                 title="Statistieken bewerken" aria-label="Statistieken bewerken: ${datum} ${opp}">✏</button>`
      : '';

    return `<li class="match${m.is_friendly ? ' match--friendly' : ''}">
      <div class="match__head">
        <button type="button" class="match__toggle" aria-expanded="false" aria-controls="md-${m.id}"
                data-match-id="${m.id}" data-played="${has ? '1' : '0'}" onclick="toggleMatchDetail(this)">
          <span class="match__date">${datum}<small>${m.is_thuis ? 'Thuis' : 'Uit'}</small></span>
          <span class="match__teams">${teams}${friendly}</span>
          <span class="match__score">${score}</span>
          <span class="match__result match__result--${RESULT_LABEL[base] ? base : 'open'}">${label}</span>
          <span class="match__chev" aria-hidden="true">+</span>
        </button>
        ${editBtn}
      </div>
      <div class="match__detail" id="md-${m.id}" hidden></div>
    </li>`;
  }).join('');

  renderSeasonSummary(sum, false);
}

// ── Seizoensoverzicht (gespeeld, W/G/V, doelpunten, punten) ──
// Punten: gewonnen = 3, gelijk = 1, verloren = 0. Vriendschappelijke
// wedstrijden en wedstrijden zonder score tellen niet mee.
function matchBase(m) {
  const sd = m.score_dodeka, st = m.score_tegenstander;
  const has = sd !== null && sd !== undefined && st !== null && st !== undefined;
  const u = m.uitslag || '';
  const base = u ? (u.startsWith('f') ? u[1] : u) : (has ? (sd > st ? 'w' : sd === st ? 'g' : 'v') : '');
  return { has, base, sd, st };
}

function summarizeMatches(matches) {
  const sum = { played: 0, w: 0, g: 0, v: 0, gf: 0, ga: 0 };
  (matches || []).forEach(m => {
    const { has, base, sd, st } = matchBase(m);
    if (has && !m.is_friendly && RESULT_LABEL[base]) {
      sum.played++; sum[base]++; sum.gf += sd; sum.ga += st;
    }
  });
  return sum;
}

function renderSeasonSummary(sum, withAverage) {
  const sumEl = document.getElementById('season-summary');
  if (!sumEl) return;
  const punten = sum.w * 3 + sum.g;
  const gem = sum.played ? (punten / sum.played).toLocaleString('nl-BE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '–';
  sumEl.innerHTML = `
    <div><b>${sum.played}</b><span>${withAverage ? 'Wedstrijden' : 'Gespeeld'}</span></div>
    <div><b class="is-w">${sum.w}</b><span>Gewonnen</span></div>
    <div><b>${sum.g}</b><span>Gelijk</span></div>
    <div><b class="is-v">${sum.v}</b><span>Verloren</span></div>
    <div><b>${sum.gf}<small> – ${sum.ga}</small></b><span>Doelpunten voor – tegen</span></div>
    <div><b class="is-pts">${punten}</b><span>Punten</span></div>
    ${withAverage ? `<div><b>${gem}</b><span>Punten per wedstrijd</span></div>` : ''}`;
}

// Totaal over alle seizoenen
async function loadAllSummary() {
  const { data, error } = await supabaseClient
    .from('matches').select('score_dodeka, score_tegenstander, uitslag, is_friendly');
  if (error) { console.error('Overzicht alle seizoenen:', error.message); return; }
  if (currentSeason) return;   // intussen een ander seizoen gekozen
  renderSeasonSummary(summarizeMatches(data), true);
}

// Open the modal pre-selected on a specific match (from the edit button)
async function guOpenMatch(matchId) {
  if (!isAdmin) return;
  // Always refresh so newly added players show up
  await guLoadPlayers();

  // Flag so guOpen() knows which match to pre-select
  guPendingMatchId = matchId;

  // Open the fullscreen modal
  bootstrap.Modal.getOrCreateInstance(
    document.getElementById('gameModal')
  ).show();
}

let guPendingMatchId = null;  // set by guOpenMatch, consumed by guOpen

// ── Match details (klik op een wedstrijd) ─────────────────────
let playerNameCache = null;   // player_id → naam

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function getPlayerNames() {
  if (playerNameCache) return playerNameCache;
  const { data } = await supabaseClient.from('players').select('id, naam');
  playerNameCache = {};
  (data || []).forEach(p => { playerNameCache[p.id] = p.naam; });
  return playerNameCache;
}

async function toggleMatchDetail(btn) {
  const detail = document.getElementById(btn.getAttribute('aria-controls'));
  if (!detail) return;
  const open = btn.getAttribute('aria-expanded') === 'true';
  btn.setAttribute('aria-expanded', open ? 'false' : 'true');
  btn.querySelector('.match__chev').textContent = open ? '+' : '−';
  btn.closest('.match').classList.toggle('is-open', !open);
  detail.hidden = open;
  if (open || detail.dataset.loaded) return;

  detail.innerHTML = '<p class="match__note">Laden…</p>';
  const matchId = btn.dataset.matchId;

  const [names, doelRes, assRes, kaartRes] = await Promise.all([
    getPlayerNames(),
    supabaseClient.from('doelpunten').select('player_id, aantal').eq('match_id', matchId),
    supabaseClient.from('assists').select('player_id, aantal').eq('match_id', matchId),
    supabaseClient.from('kaarten').select('player_id, geel, rood').eq('match_id', matchId),
  ]);

  const err = doelRes.error || assRes.error || kaartRes.error;
  if (err) {
    detail.innerHTML = `<p class="match__note text-danger">Kon details niet laden: ${escHtml(err.message)}</p>`;
    return;
  }
  detail.dataset.loaded = '1';

  const naam = id => escHtml(names[id] || 'Onbekende speler');
  const fmt  = (id, n) => n > 1 ? `${naam(id)} <span class="match__x">(${n}x)</span>` : naam(id);
  const byName = (a, b) => (names[a.player_id] || '').localeCompare(names[b.player_id] || '', 'nl');

  const goals   = (doelRes.data  || []).filter(r => r.aantal > 0).sort(byName).map(r => fmt(r.player_id, r.aantal));
  const assists = (assRes.data   || []).filter(r => r.aantal > 0).sort(byName).map(r => fmt(r.player_id, r.aantal));
  const geel    = (kaartRes.data || []).filter(r => r.geel > 0).sort(byName).map(r => fmt(r.player_id, r.geel));
  const rood    = (kaartRes.data || []).filter(r => r.rood > 0).sort(byName).map(r => fmt(r.player_id, r.rood));

  if (!goals.length && !assists.length && !geel.length && !rood.length) {
    detail.innerHTML = `<p class="match__note">${
      btn.dataset.played === '1'
        ? 'Voor deze wedstrijd zijn geen details per speler beschikbaar.'
        : 'Deze wedstrijd moet nog gespeeld worden.'}</p>`;
    return;
  }

  const panel = (cls, title, items, none) => `<div class="match__panel match__panel--${cls}">
      <h3>${title}</h3>
      ${items.length ? `<ul>${items.map(i => `<li>${i}</li>`).join('')}</ul>` : `<p>${none}</p>`}
    </div>`;

  detail.innerHTML = `<div class="match__panels">
    ${panel('goals', 'Doelpunten', goals, 'Geen doelpunten')}
    ${panel('assists', 'Assists', assists, 'Geen assists')}
    ${panel('yellow', 'Gele kaarten', geel, 'Geen')}
    ${panel('red', 'Rode kaarten', rood, 'Geen')}
  </div>`;
}

// ── Standings ─────────────────────────────────────────────────
async function loadStandings(seasonId) {
  if (!document.getElementById('standings-container')) return;
  const { data } = await supabaseClient
    .from('standings').select('*').eq('season_id', seasonId).order('positie');

  const container = document.getElementById('standings-container');
  if (!data || !data.length) {
    container.innerHTML = '<p class="text-muted small">Klassement nog niet beschikbaar.<br>Activeer de GitHub Actions sync om het automatisch op te halen.</p>';
    return;
  }
  container.innerHTML = `
    <div class="table-responsive">
      <table class="table table-sm table-bordered align-middle mb-0" style="font-size:.82rem">
        <thead><tr><th>#</th><th>Team</th><th class="text-center">W</th><th class="text-center">Pt</th></tr></thead>
        <tbody>
          ${data.map(r => `
            <tr class="${r.team_naam.toLowerCase().includes('dodeka') ? 'standing-highlight' : ''}">
              <td>${r.positie}</td><td>${r.team_naam}</td>
              <td class="text-center">${r.gespeeld}</td>
              <td class="text-center fw-bold">${r.punten}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// ════════════════════════════════════════════════════════════
// POST-GAME UPDATE PANEL
// ════════════════════════════════════════════════════════════
let guPlayers    = [];   // all active players
let guAttendance = {};   // player_id → status string
let guGoals      = {};   // player_id → number
let guAssists    = {};   // player_id → number
let guGeel       = {};   // player_id → number
let guRood       = {};   // player_id → number
let guMotm       = new Set(); // Set of player_ids (multiple MOTM allowed)
let guAangemeld  = new Set(); // Set of player_ids who signed up before the match
let guAanmeldOk  = true;      // false when the aanmeldingen table is missing
let guIsThuis   = true; // home (true) or away (false)
let guIsFriendly = false; // friendly game (excluded from all statistics)

async function guLoadPlayers() {
  const { data } = await supabaseClient
    .from('players').select('id, naam, started_season_id, ended_season_id')
    .eq('active', true).order('naam');

  // Filter to players active in the current season
  const currentNaam = currentSeason?.naam || '9999';
  guPlayers = (data || []).filter(p => {
    const startNaam = allSeasons.find(s => s.id === p.started_season_id)?.naam || null;
    const endNaam   = allSeasons.find(s => s.id === p.ended_season_id)?.naam   || null;
    const startOk = !p.started_season_id || (startNaam !== null && startNaam <= currentNaam);
    const endOk   = !p.ended_season_id   || (endNaam   !== null && currentNaam <= endNaam);
    return startOk && endOk;
  });
}

async function guOpen() {
  if (!isAdmin || !currentSeason) return;
  guResetState();
  await guLoadPlayers();  // always refresh so newly added players show up

  // Fill match dropdown with this season's matches (include is_thuis)
  const { data: matches } = await supabaseClient
    .from('matches').select('id, datum, tegenstander, score_dodeka, score_tegenstander, is_thuis, is_friendly')
    .eq('season_id', currentSeason.id).order('datum', { ascending: false });

  const sel = document.getElementById('gu-match');
  if (!matches || !matches.length) {
    sel.innerHTML = '<option value="">Geen wedstrijden — voeg er eerst een toe in Beheer</option>';
    guRenderTable();
    return;
  }
  sel.innerHTML = matches.map(m => {
    const d = m.datum ? new Date(m.datum).toLocaleDateString('nl-BE') : '?';
    const friendlyTag = m.is_friendly ? ' (vriendschappelijk)' : '';
    return `<option value="${m.id}"
                    data-teg="${m.tegenstander}"
                    data-sd="${m.score_dodeka ?? ''}"
                    data-st="${m.score_tegenstander ?? ''}"
                    data-thuis="${m.is_thuis ? '1' : '0'}"
                    data-friendly="${m.is_friendly ? '1' : '0'}">${d} – ${m.tegenstander}${friendlyTag}</option>`;
  }).join('');

  // If opened via edit button, jump to that match; otherwise default to first
  if (guPendingMatchId) {
    sel.value = guPendingMatchId;
    guPendingMatchId = null;
  }

  await guLoadMatchData();
}

async function guLoadMatchData() {
  guResetState();
  const sel     = document.getElementById('gu-match');
  const opt     = sel.options[sel.selectedIndex];
  const matchId = sel.value;
  if (!matchId) return;

  // Pre-fill home/away first (guSetThuis updates labels)
  guSetThuis(opt.dataset.thuis !== '0');
  guSetFriendly(opt.dataset.friendly === '1');

  // Pre-fill score in conventional order: home team first
  // Home: left=Dodeka (sd), right=Teg (st)
  // Away: left=Teg (st), right=Dodeka (sd)
  const sd = opt.dataset.sd || '';
  const st = opt.dataset.st || '';
  const isThuis = opt.dataset.thuis !== '0';
  document.getElementById('gu-score-left').value  = isThuis ? sd : st;
  document.getElementById('gu-score-right').value = isThuis ? st : sd;

  // Load existing stats for this match
  const [aanwRes, doelRes, assRes, kaartRes, motmRes, aanmRes] = await Promise.all([
    supabaseClient.from('aanwezigheid').select('player_id, status').eq('match_id', matchId),
    supabaseClient.from('doelpunten').select('player_id, aantal').eq('match_id', matchId),
    supabaseClient.from('assists').select('player_id, aantal').eq('match_id', matchId),
    supabaseClient.from('kaarten').select('player_id, geel, rood').eq('match_id', matchId),
    supabaseClient.from('motm').select('player_id').eq('match_id', matchId),
    supabaseClient.from('aanmeldingen').select('player_id').eq('match_id', matchId),
  ]);

  // aanmeldingen is optional: if the migration hasn't run yet, keep the rest working
  guAanmeldOk = !aanmRes.error;
  guAangemeld = new Set((aanmRes.data || []).map(r => r.player_id));

  (aanwRes.data  || []).forEach(r => { guAttendance[r.player_id] = r.status; });
  (doelRes.data  || []).forEach(r => { guGoals[r.player_id]      = r.aantal; });
  (assRes.data   || []).forEach(r => { guAssists[r.player_id]    = r.aantal; });
  (kaartRes.data || []).forEach(r => { guGeel[r.player_id]       = r.geel; guRood[r.player_id] = r.rood; });
  guMotm = new Set((motmRes.data || []).map(r => r.player_id));

  guRenderTable();
}

function guResetState() {
  guAttendance = {}; guGoals = {}; guAssists = {}; guGeel = {}; guRood = {}; guMotm = new Set(); guAangemeld = new Set(); guIsThuis = true; guIsFriendly = false;
}

function guSetFriendly(val) {
  guIsFriendly = !!val;
  const cb = document.getElementById('gu-friendly');
  if (cb) cb.checked = guIsFriendly;
}

function guSetThuis(val) {
  guIsThuis = val;
  document.getElementById('gu-thuis-btn').classList.toggle('btn-primary',  val);
  document.getElementById('gu-thuis-btn').classList.toggle('btn-outline-secondary', !val);
  document.getElementById('gu-uit-btn').classList.toggle('btn-primary',  !val);
  document.getElementById('gu-uit-btn').classList.toggle('btn-outline-secondary', val);

  // Update labels: home = [Dodeka]–[Teg], away = [Teg]–[Dodeka] (conventional home-first)
  const sel = document.getElementById('gu-match');
  const teg = sel.options[sel.selectedIndex]?.dataset?.teg || 'Teg.';
  document.getElementById('gu-label-left').textContent  = val ? 'Dodeka' : teg;
  document.getElementById('gu-label-right').textContent = val ? teg       : 'Dodeka';
  guUpdateTotals();
}

/// Attendance options: label, icon, color
const GU_STATUSES = [
  { v: 'volledig',    label: 'Volledig',    icon: '✅', color: '#2E8B57' },
  { v: 'gewisseld',   label: 'Gewisseld',   icon: '🔄', color: '#3C8DBC' },
  { v: 'toeschouwer', label: 'Toeschouwer', icon: '👁', color: '#7E57C2' },
  { v: 'keeper',      label: 'Keeper',      icon: '🧤', color: '#D9822B' },
];

// ── Combined attendance + stats table ────────────────────────
function guRenderTable() {
  const div = document.getElementById('gu-table');
  if (!guPlayers.length) {
    div.innerHTML = '<p class="text-muted small">Geen actieve spelers.</p>';
    return;
  }

  // Wissel % this season, from the already-loaded season stats
  const wisselByPlayer = {};
  (statsData || []).forEach(s => { wisselByPlayer[s.player_id] = s; });

  // Aangemelde spelers bovenaan, oplopend op wissel % (zonder % achteraan);
  // de rest blijft alfabetisch eronder.
  const wKey = id => wisselByPlayer[id]?.wissel_pct ?? Infinity;
  const rowPlayers = [...guPlayers].sort((a, b) => {
    const aa = guAangemeld.has(a.id), ab = guAangemeld.has(b.id);
    if (aa !== ab) return aa ? -1 : 1;
    if (aa && wKey(a.id) !== wKey(b.id)) return wKey(a.id) - wKey(b.id);
    return a.naam.localeCompare(b.naam);
  });

  div.innerHTML = `
    <div id="gu-summary"
         class="gu-summary"></div>
    <div class="table-responsive">
      <table class="table table-sm gu-grid mb-2">
        <thead>
          <tr>
            <th style="min-width:110px">Speler</th>
            <th class="text-center" style="white-space:nowrap"
                title="Heeft zich voor deze match aangemeld">Aangem.</th>
            <th class="text-center" style="white-space:nowrap"
                title="Wisselpercentage dit seizoen (enkel matchen met ≥ 11 spelers, zonder keeperbeurten)">Wissel %</th>
            <th class="text-center" style="white-space:nowrap">Aanw.</th>
            <th class="text-center">⚽</th>
            <th class="text-center">🅰</th>
            <th class="text-center">🟡</th>
            <th class="text-center">🔴</th>
            <th class="text-center">⭐</th>
          </tr>
        </thead>
        <tbody>
          ${rowPlayers.map(p => {
            const s = guAttendance[p.id] || null;
            const canPlay = ['volledig','gewisseld','keeper','aanwezig'].includes(s);
            const dis = canPlay ? '' : 'disabled';
            const inputStyle = 'width:40px;margin:auto';
            const aanwBtns = GU_STATUSES.map(({ v, label, icon, color }) => {
              const active = s === v;
              return `<button type="button"
                style="width:26px;height:26px;border-radius:5px;border:1px solid ${active ? color : 'rgba(110,100,105,.35)'};
                       background:${active ? color : 'transparent'};color:${active ? '#fff' : '#6B6166'};
                       font-size:.7rem;padding:0;line-height:1;"
                title="${label}" onclick="guToggleAanw('${p.id}','${v}')">${icon}</button>`;
            }).join('');
            const aangemeld = guAangemeld.has(p.id);
            const ws = wisselByPlayer[p.id];
            const wPct = ws?.wissel_pct;
            const wColor = wPct == null ? '#6B6166' : wPct >= 50 ? '#A00A30' : wPct >= 25 ? '#A86A12' : '#1F6E96';
            const wTip = ws ? `${ws.gewisseld} keer gewisseld op ${ws.gespeeld} gespeelde matchen dit seizoen`
                            : 'Nog niet gespeeld dit seizoen';
            return `<tr>
              <td style="min-width:110px;font-size:.9rem;vertical-align:middle;white-space:nowrap;
                         ${aangemeld ? 'background:rgba(124,200,238,.22);font-weight:600' : ''}">${escHtml(p.naam)}</td>
              <td class="text-center" style="vertical-align:middle">
                <input type="checkbox" ${aangemeld ? 'checked' : ''} ${guAanmeldOk ? '' : 'disabled'}
                       title="${guAanmeldOk ? 'Aangemeld voor deze match' : 'Voer eerst add_aanmeldingen.sql uit in Supabase'}"
                       onchange="guToggleAangemeld('${p.id}', this.checked)"
                       style="width:16px;height:16px;cursor:pointer">
              </td>
              <td class="text-center" style="vertical-align:middle;white-space:nowrap;color:${wColor};font-weight:600"
                  title="${wTip}">${wPct == null ? '–' : wPct + '%'}</td>
              <td class="text-center" style="vertical-align:middle">
                <div class="d-flex gap-1 justify-content-center">${aanwBtns}</div>
              </td>
              <td style="vertical-align:middle">
                <input type="number" class="form-control form-control-sm text-center p-0"
                       style="${inputStyle}" min="0" value="${canPlay ? (guGoals[p.id] || 0) : ''}"
                       ${dis} oninput="guGoals['${p.id}']=+this.value;guUpdateTotals()">
              </td>
              <td style="vertical-align:middle">
                <input type="number" class="form-control form-control-sm text-center p-0"
                       style="${inputStyle}" min="0" value="${canPlay ? (guAssists[p.id] || 0) : ''}"
                       ${dis} oninput="guAssists['${p.id}']=+this.value;guUpdateTotals()">
              </td>
              <td style="vertical-align:middle">
                <input type="number" class="form-control form-control-sm text-center p-0"
                       style="${inputStyle}" min="0" value="${canPlay ? (guGeel[p.id] || 0) : ''}"
                       ${dis} oninput="guGeel['${p.id}']=+this.value;guUpdateTotals()">
              </td>
              <td style="vertical-align:middle">
                <input type="number" class="form-control form-control-sm text-center p-0"
                       style="${inputStyle}" min="0" value="${canPlay ? (guRood[p.id] || 0) : ''}"
                       ${dis} oninput="guRood['${p.id}']=+this.value;guUpdateTotals()">
              </td>
              <td class="text-center" style="vertical-align:middle">
                <input type="checkbox" value="${p.id}"
                       ${guMotm.has(p.id) ? 'checked' : ''} ${canPlay ? '' : 'disabled'}
                       onchange="guToggleMotm('${p.id}', this.checked)"
                       style="width:16px;height:16px;cursor:${canPlay ? 'pointer' : 'default'}">
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
  guUpdateTotals();
}

// ── Vaste overzichtsbalk boven de invultabel ─────────────────
// Telt live wat er al is aangeduid (zelfde regels als bij opslaan).
function guUpdateTotals() {
  const tf = document.getElementById('gu-summary');
  if (!tf) return;
  const ids = guPlayers.map(p => p.id);
  const sum = obj => ids.reduce((t, id) => t + (+obj[id] || 0), 0);

  const counts = {};
  GU_STATUSES.forEach(s => { counts[s.v] = 0; });
  let aanwezig = 0;
  ids.forEach(id => {
    const s = guAttendance[id];
    if (!s) return;
    if (counts[s] != null) counts[s]++;
    if (['volledig','gewisseld','keeper','toeschouwer','aanwezig'].includes(s)) aanwezig++;
  });
  const gespeeld = ids.filter(id => ['volledig','gewisseld','keeper','aanwezig'].includes(guAttendance[id])).length;

  // Controle doelpunten vs. score van Dodeka
  const goals   = sum(guGoals);
  const leftEl  = document.getElementById('gu-score-left');
  const rightEl = document.getElementById('gu-score-right');
  const raw     = guIsThuis ? leftEl?.value : rightEl?.value;
  let goalCell  = `${goals}`;
  if (raw !== undefined && raw !== '' && !isNaN(+raw)) {
    const score = +raw;
    const ok    = goals === score;
    const tip   = ok ? 'Doelpunten komen overeen met de score'
                     : `Opgelet: ${goals} doelpunt(en) aangeduid, maar Dodeka scoorde ${score} (eigen doelpunt tegenstander?)`;
    goalCell = `<span title="${tip}" style="color:${ok ? '#1F6E96' : '#A86A12'}">${goals}<span style="font-weight:400">/${score}</span>${ok ? '' : ' ⚠️'}</span>`;
  }

  const statusBits = GU_STATUSES
    .map(({ v, label, icon }) => `<span title="${label}" style="white-space:nowrap">${icon}&nbsp;${counts[v]}</span>`)
    .join(' ');

  const sep = '<span class="text-muted mx-1">·</span>';
  tf.innerHTML = `
    <div class="d-flex flex-wrap align-items-center gap-1" style="font-size:.85rem">
      <strong title="Aangemeld voor deze match">📋 ${ids.filter(id => guAangemeld.has(id)).length} aangemeld</strong>
      <span class="text-muted mx-1">·</span>
      <strong>${aanwezig} aanwezig</strong>
      <span class="text-muted">(${gespeeld} gespeeld)</span>
      <span class="ms-1 d-flex gap-2 flex-wrap">${statusBits}</span>
    </div>
    <div class="d-flex flex-wrap align-items-center mt-1" style="font-size:.9rem;font-weight:600">
      <span title="Doelpunten">⚽ ${goalCell}</span>${sep}
      <span title="Assists">🅰 ${sum(guAssists)}</span>${sep}
      <span title="Gele kaarten">🟡 ${sum(guGeel)}</span>${sep}
      <span title="Rode kaarten">🔴 ${sum(guRood)}</span>${sep}
      <span title="Man of the Match">⭐ ${guMotm.size}</span>
    </div>`;
}

function guToggleAanw(playerId, status) {
  // Toggle off if clicking same button again
  guAttendance[playerId] = guAttendance[playerId] === status ? null : status;
  guRenderTable();
}

function guToggleAangemeld(playerId, checked) {
  if (checked) guAangemeld.add(playerId);
  else         guAangemeld.delete(playerId);
  guRenderTable();
}

function guToggleMotm(playerId, checked) {
  if (checked) guMotm.add(playerId);
  else         guMotm.delete(playerId);
  guUpdateTotals();
}

// ── Sync historical_season_stats after editing match stats ────
async function refreshHistoricalStatsForSeason(seasonId) {
  const { data: seasonMatches } = await supabaseClient
    .from('matches').select('id, is_friendly').eq('season_id', seasonId);
  // Friendly games are excluded from the aggregated season totals.
  const mIds = (seasonMatches || []).filter(m => !m.is_friendly).map(m => m.id);
  if (!mIds.length) {
    // No counting matches left — clear any stale rollup for this season.
    await supabaseClient.from('historical_season_stats').delete().eq('season_id', seasonId);
    return;
  }

  const [doelRes, assRes, kaartRes, motmRes, aanwRes] = await Promise.all([
    supabaseClient.from('doelpunten').select('player_id, aantal').in('match_id', mIds),
    supabaseClient.from('assists').select('player_id, aantal').in('match_id', mIds),
    supabaseClient.from('kaarten').select('player_id, geel').in('match_id', mIds),
    supabaseClient.from('motm').select('player_id').in('match_id', mIds),
    supabaseClient.from('aanwezigheid').select('player_id, status').in('match_id', mIds),
  ]);

  const byPlayer = {};
  const ensure = pid => {
    if (!byPlayer[pid]) byPlayer[pid] = {
      doelpunten: 0, assists: 0, gele_kaarten: 0, motm: 0,
      aanwezig: 0, gespeeld: 0, gewisseld: 0, keeper_games: 0,
    };
  };

  (doelRes.data  || []).forEach(r => { ensure(r.player_id); byPlayer[r.player_id].doelpunten   += r.aantal || 0; });
  (assRes.data   || []).forEach(r => { ensure(r.player_id); byPlayer[r.player_id].assists      += r.aantal || 0; });
  (kaartRes.data || []).forEach(r => { ensure(r.player_id); byPlayer[r.player_id].gele_kaarten += r.geel   || 0; });
  (motmRes.data  || []).forEach(r => { ensure(r.player_id); byPlayer[r.player_id].motm         += 1; });

  for (const r of (aanwRes.data || [])) {
    ensure(r.player_id);
    const b = byPlayer[r.player_id];
    if (['volledig','gewisseld','keeper','toeschouwer','aanwezig'].includes(r.status)) b.aanwezig++;
    if (['volledig','gewisseld','keeper'].includes(r.status)) b.gespeeld++;
    if (r.status === 'gewisseld') b.gewisseld++;
    if (r.status === 'keeper')    b.keeper_games++;
  }

  // Delete all existing rows for this season first so that players
  // whose stats were cleared don't keep stale totals in the summary.
  await supabaseClient.from('historical_season_stats').delete().eq('season_id', seasonId);

  const records = Object.entries(byPlayer).map(([pid, v]) => ({
    player_id: pid, season_id: seasonId, ...v
  }));
  if (records.length)
    await supabaseClient.from('historical_season_stats').insert(records);
}

// ── Save all ──────────────────────────────────────────────────
async function guSaveAll() {
  if (!isAdmin) { guShowMsg('Geen toegang: alleen admins kunnen statistieken opslaan.', 'danger'); return; }
  const matchId = document.getElementById('gu-match').value;
  if (!matchId) return;

  document.getElementById('gu-spinner').classList.remove('d-none');
  document.getElementById('gu-msg').classList.add('d-none');

  try {
    // Phase 1: update match metadata
    const leftVal  = parseInt(document.getElementById('gu-score-left').value);
    const rightVal = parseInt(document.getElementById('gu-score-right').value);
    const sd = guIsThuis ? leftVal  : rightVal;  // Dodeka score
    const st = guIsThuis ? rightVal : leftVal;   // Tegenstander score
    const matchUpdate = { is_thuis: guIsThuis, is_friendly: guIsFriendly };
    if (!isNaN(sd) && !isNaN(st)) {
      matchUpdate.score_dodeka = sd;
      matchUpdate.score_tegenstander = st;
    }
    await supabaseClient.from('matches').update(matchUpdate).eq('id', matchId);

    // Keep the dropdown option in sync so toggling again without reopening works.
    const selOpt = document.getElementById('gu-match').selectedOptions[0];
    if (selOpt) selOpt.dataset.friendly = guIsFriendly ? '1' : '0';

    // Phase 2: wipe all existing per-match stats so cleared values don't linger
    await Promise.all([
      supabaseClient.from('aanwezigheid').delete().eq('match_id', matchId),
      supabaseClient.from('doelpunten').delete().eq('match_id', matchId),
      supabaseClient.from('assists').delete().eq('match_id', matchId),
      supabaseClient.from('kaarten').delete().eq('match_id', matchId),
      supabaseClient.from('motm').delete().eq('match_id', matchId),
      guAanmeldOk ? supabaseClient.from('aanmeldingen').delete().eq('match_id', matchId) : null,
    ]);

    // Phase 3: insert the current values
    const insertOps = [];

    // Aanmeldingen (who signed up before the match)
    if (guAanmeldOk && guAangemeld.size > 0) {
      const aanmRecords = guPlayers.filter(p => guAangemeld.has(p.id))
        .map(p => ({ match_id: matchId, player_id: p.id }));
      if (aanmRecords.length)
        insertOps.push(supabaseClient.from('aanmeldingen').insert(aanmRecords));
    }

    // Attendance
    const aanwRecords = guPlayers
      .filter(p => guAttendance[p.id])
      .map(p => ({ match_id: matchId, player_id: p.id, status: guAttendance[p.id] }));
    if (aanwRecords.length)
      insertOps.push(supabaseClient.from('aanwezigheid').insert(aanwRecords));

    // Goals
    const doelRecords = guPlayers.filter(p => guGoals[p.id] > 0)
      .map(p => ({ match_id: matchId, player_id: p.id, aantal: guGoals[p.id] }));
    if (doelRecords.length)
      insertOps.push(supabaseClient.from('doelpunten').insert(doelRecords));

    // Assists
    const assRecords = guPlayers.filter(p => guAssists[p.id] > 0)
      .map(p => ({ match_id: matchId, player_id: p.id, aantal: guAssists[p.id] }));
    if (assRecords.length)
      insertOps.push(supabaseClient.from('assists').insert(assRecords));

    // Cards
    const kaartRecords = guPlayers.filter(p => (guGeel[p.id] || 0) + (guRood[p.id] || 0) > 0)
      .map(p => ({ match_id: matchId, player_id: p.id, geel: guGeel[p.id] || 0, rood: guRood[p.id] || 0 }));
    if (kaartRecords.length)
      insertOps.push(supabaseClient.from('kaarten').insert(kaartRecords));

    // MOTM (multiple allowed)
    if (guMotm.size > 0) {
      const motmRecords = [...guMotm].map(pid => ({ match_id: matchId, player_id: pid }));
      insertOps.push(supabaseClient.from('motm').insert(motmRecords));
    }

    const insertResults = await Promise.all(insertOps);
    const insertErr = insertResults.find(r => r && r.error);
    if (insertErr) throw new Error(insertErr.error.message);

    // Show success + sync historical stats + refresh display
    guShowMsg('✓ Statistieken opgeslagen!', 'success');
    invalidateLast5Cache();  // force refetch on next toggle
    if (currentSeason) {
      await refreshHistoricalStatsForSeason(currentSeason.id);
      await Promise.all([loadStats(currentSeason.id), loadMatches(currentSeason.id)]);
    }

  } catch (err) {
    guShowMsg('Fout: ' + err.message, 'danger');
  } finally {
    document.getElementById('gu-spinner').classList.add('d-none');
  }
}

function guShowMsg(text, type) {
  const el = document.getElementById('gu-msg');
  el.className = `alert alert-${type} mt-2 p-2 small`;
  el.textContent = text;
  el.classList.remove('d-none');
}

// ════════════════════════════════════════════════════════════
// LAST 5 GAMES VIEW (standalone section, always visible)
// ════════════════════════════════════════════════════════════
const LAST5_STATUS_META = {
  volledig:  { icon: '✅', label: 'Volledig'  },
  gewisseld: { icon: '🔄', label: 'Gewisseld' },
  keeper:    { icon: '🧤', label: 'Keeper'    },
};
const LAST5_PLAYED_STATUSES = ['volledig', 'gewisseld', 'keeper'];

async function loadLast5() {
  if (!document.getElementById('last5-list')) return;
  if (last5Loading) return;
  last5Loading = true;
  const listEl = document.getElementById('last5-list');
  listEl.innerHTML = '<p class="text-muted small mb-0">Laden…</p>';
  try {
    // Wait for seasons to be loaded so we know which one is_current
    if (!allSeasons.length) {
      const { data } = await supabaseClient.from('seasons').select('*');
      allSeasons = data || [];
    }
    const activeSeason = allSeasons.find(s => s.is_current) || null;
    const labelEl = document.getElementById('last5-season-label');
    if (labelEl) labelEl.textContent = activeSeason ? activeSeason.naam : 'huidig seizoen';

    // Fetch active players + all matches (id → datum + tegenstander + season_id).
    const [playersRes, matchesRes] = await Promise.all([
      supabaseClient.from('players').select('id, naam').eq('active', true).order('naam'),
      supabaseClient.from('matches').select('id, datum, tegenstander, season_id, is_friendly'),
    ]);

    const players = playersRes.data || [];
    const matchById = {};
    const activeSeasonMatchIds = new Set();
    for (const m of (matchesRes.data || [])) {
      if (m.is_friendly) continue;   // friendlies never count toward the last-5 view or wissel%
      matchById[m.id] = m;
      if (activeSeason && m.season_id === activeSeason.id) activeSeasonMatchIds.add(m.id);
    }

    // Paginate aanwezigheid (played statuses only) to dodge Supabase's 1000-row cap
    const pageSize = 1000;
    const aanwRows = [];
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabaseClient
        .from('aanwezigheid')
        .select('player_id, status, match_id')
        .in('status', LAST5_PLAYED_STATUSES)
        .range(from, from + pageSize - 1);
      if (error) throw error;
      if (!data || !data.length) break;
      aanwRows.push(...data);
      if (data.length < pageSize) break;
    }

    // Per-match team size for active season (counts volledig+gewisseld+keeper).
    // Only matches with ≥11 players qualify for the wissel% calc — same as main stats table.
    const activeSeasonTeamSize = {};
    for (const r of aanwRows) {
      if (activeSeasonMatchIds.has(r.match_id)) {
        activeSeasonTeamSize[r.match_id] = (activeSeasonTeamSize[r.match_id] || 0) + 1;
      }
    }

    // Group by player: last-5 games across all seasons + per-player active-season sub% counters
    const byPlayer = {};
    const ensure = pid => {
      if (!byPlayer[pid]) byPlayer[pid] = {
        games: [],
        qualGespeeld: 0,   // volledig+gewisseld in active-season matches with ≥11 players
        qualGewisseld: 0,  // gewisseld in same matches
      };
      return byPlayer[pid];
    };
    for (const r of aanwRows) {
      const m = matchById[r.match_id];
      if (!m || !m.datum) continue;
      const b = ensure(r.player_id);
      b.games.push({ datum: m.datum, tegenstander: m.tegenstander, status: r.status });

      if (activeSeasonMatchIds.has(r.match_id) && (activeSeasonTeamSize[r.match_id] || 0) >= 11) {
        if (r.status === 'volledig' || r.status === 'gewisseld') b.qualGespeeld++;
        if (r.status === 'gewisseld') b.qualGewisseld++;
      }
    }

    last5Data = players.map(p => {
      const b = byPlayer[p.id] || { games: [], qualGespeeld: 0, qualGewisseld: 0 };
      const games = b.games
        .sort((a, b) => (a.datum < b.datum ? 1 : a.datum > b.datum ? -1 : 0))
        .slice(0, 5);
      const wissel_pct = b.qualGespeeld > 0
        ? Math.round(b.qualGewisseld / b.qualGespeeld * 100)
        : null;
      return { player_id: p.id, naam: p.naam, games, wissel_pct };
    });
  } catch (err) {
    listEl.innerHTML = `<p class="text-danger small mb-0">Fout bij laden: ${err.message}</p>`;
    last5Loading = false;
    return;
  }
  last5Loading = false;
  renderLast5();
}

function renderLast5() {
  const listEl = document.getElementById('last5-list');
  if (!listEl) return;
  if (!last5Data || !last5Data.length) {
    listEl.innerHTML = '<p class="text-muted small mb-0">Geen spelers gevonden.</p>';
    return;
  }

  const sorted = [...last5Data].sort((a, b) => {
    const ag = a.games.length, bg = b.games.length;
    // Zero-game players always sink to the bottom, both views
    if (ag === 0 && bg > 0) return 1;
    if (bg === 0 && ag > 0) return -1;

    if (last5Sort === 'pct_desc' || last5Sort === 'pct_asc') {
      const ap = a.wissel_pct, bp = b.wissel_pct;
      // null (no qualifying matches) always sinks below numeric values
      if (ap == null && bp == null) return a.naam.localeCompare(b.naam);
      if (ap == null) return 1;
      if (bp == null) return -1;
      if (ap !== bp) return last5Sort === 'pct_desc' ? bp - ap : ap - bp;
      return a.naam.localeCompare(b.naam);  // tiebreaker
    }
    // default: alphabetical
    return a.naam.localeCompare(b.naam);
  });

  listEl.innerHTML = sorted.map(p => {
    const pctCell = p.wissel_pct !== null
      ? `<div class="last5-pct" title="Wisselpercentage huidig seizoen">${p.wissel_pct}%</div>`
      : `<div class="last5-pct muted" title="Geen gekwalificeerde wedstrijden in huidig seizoen">–</div>`;

    if (!p.games.length) {
      return `<div class="last5-row">
        <div class="last5-name">${p.naam}</div>
        ${pctCell}
        <div class="last5-empty">Nog geen wedstrijden</div>
      </div>`;
    }
    const tiles = p.games.map(g => {
      const meta = LAST5_STATUS_META[g.status] || { icon: '•', label: g.status };
      const dateStr = new Date(g.datum).toLocaleDateString('nl-BE', { day:'2-digit', month:'2-digit', year:'2-digit' });
      const tegSafe = (g.tegenstander || '?').replace(/"/g, '&quot;');
      const title   = `${meta.label} · ${dateStr} · ${tegSafe}`;
      return `<div class="last5-game" title="${title}">
        <span class="ico" aria-label="${meta.label}">${meta.icon}</span>
      </div>`;
    }).join('');
    return `<div class="last5-row">
      <div class="last5-name">${p.naam}</div>
      ${pctCell}
      <div class="last5-games">${tiles}</div>
    </div>`;
  }).join('');
}

// ── Export laatste 5 wedstrijden naar Excel ───────────────────
function exportLast5() {
  if (!last5Data || !last5Data.length) return;

  // Zelfde sortering als de weergave
  const sorted = [...last5Data].sort((a, b) => {
    const ag = a.games.length, bg = b.games.length;
    if (ag === 0 && bg > 0) return 1;
    if (bg === 0 && ag > 0) return -1;
    if (last5Sort === 'pct_desc' || last5Sort === 'pct_asc') {
      const ap = a.wissel_pct, bp = b.wissel_pct;
      if (ap == null && bp == null) return a.naam.localeCompare(b.naam);
      if (ap == null) return 1;
      if (bp == null) return -1;
      if (ap !== bp) return last5Sort === 'pct_desc' ? bp - ap : ap - bp;
    }
    return a.naam.localeCompare(b.naam);
  });

  const statusLabel = { volledig: 'Volledig', gewisseld: 'Gewisseld', keeper: 'Keeper' };

  const rows = sorted.map(p => {
    const row = {
      'Naam':        p.naam,
      'Wisselpercentage (%)': p.wissel_pct !== null ? p.wissel_pct : '',
    };
    // Voeg de laatste 5 wedstrijden toe als aparte kolommen
    for (let i = 0; i < 5; i++) {
      const g = p.games[i];
      const prefix = `Wedstrijd ${i + 1}`;
      row[`${prefix} – Datum`]       = g ? new Date(g.datum).toLocaleDateString('nl-BE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
      row[`${prefix} – Tegenstander`] = g ? (g.tegenstander || '') : '';
      row[`${prefix} – Status`]       = g ? (statusLabel[g.status] || g.status) : '';
    }
    return row;
  });

  const ws = XLSX.utils.json_to_sheet(rows);

  // Kolombreedte
  const colWidths = Object.keys(rows[0]).map(k => ({ wch: Math.max(k.length, 12) }));
  ws['!cols'] = colWidths;

  const wb = XLSX.utils.book_new();
  const activeSeason = allSeasons.find(s => s.is_current);
  const seizoenLabel = activeSeason ? activeSeason.naam.replace(/\//g, '-') : 'huidig';
  XLSX.utils.book_append_sheet(wb, ws, 'Laatste 5');
  XLSX.writeFile(wb, `Dodeka-laatste5-${seizoenLabel}.xlsx`);
}

function setLast5Sort(mode) {
  last5Sort = mode;
  document.querySelectorAll('[data-last5-sort]').forEach(b => {
    b.classList.toggle('active', b.dataset.last5Sort === mode);
  });
  renderLast5();
}

// Called after an admin saves match stats so the section picks up the new data
function invalidateLast5Cache() { last5Data = null; loadLast5(); }

// ── Helpers ───────────────────────────────────────────────────
function showSpinner(on) {
  document.getElementById('spinner').style.display = on ? 'block' : 'none';
}

function showDbError(msg) {
  const el = document.getElementById('db-error-msg');
  if (msg) el.innerHTML = `<strong>Fout:</strong> ${msg}`;
  el.classList.remove('d-none');
  const tbody = document.getElementById('stats-tbody');
  if (tbody) tbody.innerHTML =
    '<tr><td colspan="7" class="text-center text-muted py-4">Geen data beschikbaar.</td></tr>';
}

function showError(msg) {
  console.error(msg);
  const tbody = document.getElementById('stats-tbody');
  if (tbody) tbody.innerHTML =
    `<tr><td colspan="7" class="text-center text-danger py-4">${msg}</td></tr>`;
}

// ════════════════════════════════════════════════════════════
// PLAYERS PANEL (activate / deactivate)
// ════════════════════════════════════════════════════════════
let plAllPlayers = [];

async function plOpen() {
  await plLoad();
}

async function plLoad() {
  const div = document.getElementById('pl-list');
  div.innerHTML = '<div class="text-center py-3"><span class="spinner-border spinner-border-sm"></span></div>';

  const { data, error } = await supabaseClient
    .from('players').select('id, naam, nummer, active').order('naam');

  if (error || !data) {
    div.innerHTML = '<p class="text-danger small">Kon spelers niet laden.</p>';
    return;
  }
  plAllPlayers = data;
  plRender();
}

function plRender() {
  const div = document.getElementById('pl-list');
  // Active first, then inactive; both sorted alphabetically
  const sorted = [...plAllPlayers].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.naam.localeCompare(b.naam);
  });

  if (!sorted.length) {
    div.innerHTML = '<p class="text-muted small">Geen spelers gevonden.</p>';
    return;
  }

  div.innerHTML = sorted.map(p => `
    <div class="pl-row">
      <div style="min-width:0;flex:1">
        <span class="fw-semibold" style="font-size:.95rem">${escHtml(p.naam)}</span>
        ${p.nummer ? `<span class="text-muted ms-1" style="font-size:.78rem">#${p.nummer}</span>` : ''}
      </div>
      <button type="button" class="pl-toggle${p.active ? ' is-active' : ''}"
              onclick="plToggle('${p.id}', ${p.active})">
        ${p.active ? '✓ Actief' : '✗ Inactief'}
      </button>
    </div>`).join('');
}

async function plToggle(id, currentlyActive) {
  const { error } = await supabaseClient
    .from('players').update({ active: !currentlyActive }).eq('id', id);

  if (error) { alert('Opslaan mislukt: ' + error.message); return; }

  // Update local state + re-render without full reload
  const p = plAllPlayers.find(x => x.id === id);
  if (p) p.active = !currentlyActive;
  plRender();

  // Also refresh the guPlayers list so next panel open is up to date
  await guLoadPlayers();
}
