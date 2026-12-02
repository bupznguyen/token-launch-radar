// Launch Radar page logic: renders window.RADAR (written by main.ts beside this page),
// with search, filters, sorting, and a per-protocol detail view. No network, no framework.
'use strict';

const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function money(n) {
  if (n === null || n === undefined) return '—';
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n}`;
}
function pct(n) {
  if (n === null || n === undefined) return '<span class="flat">n/a</span>';
  const cls = n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
  return `<span class="${cls}">${n > 0 ? '+' : ''}${n.toFixed(1)}%</span>`;
}
function ageText(days) {
  if (days === null || days === undefined) return 'unreported';
  if (days < 90) return `${days}d`;
  if (days < 730) return `${(days / 30.44).toFixed(1)} mo`;
  return `${(days / 365.25).toFixed(1)} yrs`;
}

/* ---------- header + model note ---------- */
$('stats').innerHTML = [
  ['Board rows', R.board_size],
  ['Watchlist covered', `${R.rows.filter((r) => r.on_watchlist).length} / ${R.watchlist_size}`],
  ['Protocols scanned', R.scanned],
  ['Snapshot', R.as_of],
].map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');

$('model-note').innerHTML = `
  <h2>How a launch gets priced here</h2>
  <p>The snapshot's own traded protocols are the yardstick: ${R.peer_count} of them carry a market cap, and their
  median market value is <strong>${R.market_median.toFixed(3)}× TVL</strong>. Each category's multiple is the median
  mcap/TVL of its traded peers, shrunk toward that market median by sample size, so a category with two peers
  borrows the market's verdict and one with fifteen keeps most of its own. Momentum and maturity then adjust for the
  protocol's own record — never its name.</p>
  <p class="formula">implied value = TVL × category multiple × momentum (7d TVL change) × maturity (time tracked, still no token)</p>
  <p>Open any row for its full breakdown: the multiple it was priced with, the peers behind it, and its farm plan.</p>`;

/* ---------- filter state ---------- */
const state = { q: '', cat: '', chain: '', tvl: 0, watch: false, sort: 'rank' };

function fillSelect(el, values, allLabel) {
  el.innerHTML = `<option value="">${allLabel}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
}
fillSelect($('f-category'), [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort(), 'All categories');
fillSelect($('f-chain'), [...new Set(R.rows.flatMap((r) => r.chains))].sort(), 'All chains');

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  let rows = R.rows.filter((r) =>
    (q === '' || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (state.cat === '' || r.category === state.cat) &&
    (state.chain === '' || r.chains.includes(state.chain)) &&
    (r.tvl_usd >= state.tvl) &&
    (!state.watch || r.on_watchlist));
  const by = {
    rank: (a, b) => a.rank - b.rank,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    growth: (a, b) => (b.change_7d ?? -Infinity) - (a.change_7d ?? -Infinity),
    age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
  }[state.sort];
  return rows.sort(by);
}

function renderBoard() {
  const rows = visibleRows();
  $('count').textContent = `${rows.length} of ${R.board_size} ranked protocols shown`;
  $('empty').hidden = rows.length > 0;
  $('rows').innerHTML = rows.map((r) => `
    <tr class="row" data-slug="${esc(r.slug)}" tabindex="0" title="Open the full breakdown for ${esc(r.name)}">
      <td class="num rank">${r.rank}</td>
      <td><span class="pname">${esc(r.name)}</span>${r.on_watchlist ? '<span class="badge">Watchlist</span>' : ''}<br><span class="pslug">${esc(r.slug)}</span></td>
      <td>${esc(r.category ?? '—')}</td>
      <td class="chains">${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</td>
      <td class="num">${money(r.tvl_usd)}</td>
      <td class="num">${pct(r.change_7d)}</td>
      <td class="num">${ageText(r.age_days)}</td>
      <td class="num implied">${money(r.implied_value_usd)}</td>
      <td class="num">${r.tvl_usd > 0 ? `${(r.implied_value_usd / r.tvl_usd).toFixed(2)}×` : '—'}</td>
    </tr>`).join('');
  for (const tr of document.querySelectorAll('tr.row')) {
    tr.addEventListener('click', () => { location.hash = `#/p/${tr.dataset.slug}`; });
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); location.hash = `#/p/${tr.dataset.slug}`; }
    });
  }
}

function renderLive() {
  $('live-rows').innerHTML = R.live.map((r) => `
    <tr>
      <td><span class="pname">${esc(r.name)}</span><br><span class="pslug">${esc(r.slug)}</span></td>
      <td>${esc(r.symbol ?? '—')}</td>
      <td>${esc(r.category ?? '—')}</td>
      <td class="num">${money(r.mcap_usd)}</td>
      <td class="num">${money(r.tvl_usd)}</td>
      <td class="num">${pct(r.change_7d)}</td>
    </tr>`).join('');
}

/* ---------- detail view ---------- */
function renderDetail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) { location.hash = '#/'; return; }
  const base = r.tvl_usd * r.model.category_multiple;
  const cat = R.categories.find((c) => c.category === (r.category ?? '(uncategorised)'));
  $('detail-view').innerHTML = `
    <button class="back" id="back">← Back to the board</button>
    <div class="detail-head">
      <div>
        <h2>${esc(r.name)}${r.on_watchlist ? '<span class="badge">Watchlist</span>' : ''}</h2>
        <div class="sub">${esc(r.slug)} · rank #${r.rank} of ${R.board_size} · records no token</div>
      </div>
      <div class="detail-implied"><div class="k">Implied launch value</div><div class="v">${money(r.implied_value_usd)}</div></div>
    </div>
    <div class="detail-grid">
      <div class="card">
        <h3>The record</h3>
        <dl class="facts">
          <dt>Category</dt><dd>${esc(r.category ?? 'uncategorised')}</dd>
          <dt>TVL</dt><dd>${money(r.tvl_usd)}</dd>
          <dt>7d TVL change</dt><dd>${r.change_7d === null ? 'unreported' : `${r.change_7d.toFixed(1)}%`}</dd>
          <dt>Chains</dt><dd>${esc(r.chains.join(', ') || 'none named')}</dd>
          <dt>Tracked since</dt><dd>${esc(r.listed_at ?? 'unreported')}</dd>
          <dt>Age</dt><dd>${ageText(r.age_days)}</dd>
          <dt>On watchlist</dt><dd>${r.on_watchlist ? 'yes' : 'no — surfaced by the full scan'}</dd>
        </dl>
      </div>
      <div class="card">
        <h3>The price, step by step</h3>
        <table class="val-table">
          <tr><td>TVL</td><td class="num">${money(r.tvl_usd)}</td></tr>
          <tr><td>× category multiple${cat ? ` (${esc(cat.category)}: median ${cat.median_ratio.toFixed(3)}× over ${cat.peers} traded peer${cat.peers === 1 ? '' : 's'}, shrunk toward the market)` : ''}</td><td class="num">${r.model.category_multiple.toFixed(4)}×</td></tr>
          <tr><td>= base value</td><td class="num">${money(Math.round(base))}</td></tr>
          <tr><td>× momentum (7d change)</td><td class="num">${r.model.momentum_multiplier.toFixed(2)}×</td></tr>
          <tr><td>× maturity (age with no token)</td><td class="num">${r.model.maturity_multiplier.toFixed(2)}×</td></tr>
          <tr class="total"><td>Implied launch value</td><td class="num">${money(r.implied_value_usd)}</td></tr>
        </table>
        <p class="val-note">The implied value is priced at full precision; the factors above are shown rounded, so multiplying them back lands within a few hundredths of a percent of it.</p>
      </div>
    </div>
    <div class="card farm-card">
      <h3>How to farm it</h3>
      <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </div>`;
  $('back').addEventListener('click', () => { location.hash = '#/'; });
  window.scrollTo(0, 0);
}

/* ---------- routing ---------- */
function route() {
  const hash = location.hash;
  const detail = hash.match(/^#\/p\/(.+)$/);
  if (detail) {
    $('board-view').hidden = true;
    $('model-note').hidden = true;
    $('detail-view').hidden = false;
    renderDetail(decodeURIComponent(detail[1]));
    return;
  }
  $('detail-view').hidden = true;
  $('model-note').hidden = false;
  $('board-view').hidden = false;
  const qmark = hash.indexOf('?');
  if (qmark >= 0) {
    const params = new URLSearchParams(hash.slice(qmark + 1));
    state.cat = params.get('cat') ?? '';
    state.chain = params.get('chain') ?? '';
    state.watch = params.get('watch') === '1';
    state.q = params.get('q') ?? '';
    state.sort = params.get('sort') ?? 'rank';
    state.tvl = Number(params.get('tvl') ?? 0) || 0;
    $('f-category').value = state.cat;
    $('f-chain').value = state.chain;
    $('f-watch').checked = state.watch;
    $('q').value = state.q;
    $('f-sort').value = state.sort;
    $('f-tvl').value = String(state.tvl);
  }
  renderBoard();
}

for (const [id, key, parse] of [['q', 'q', (v) => v], ['f-category', 'cat', (v) => v], ['f-chain', 'chain', (v) => v], ['f-tvl', 'tvl', (v) => Number(v) || 0], ['f-sort', 'sort', (v) => v]]) {
  $(id).addEventListener('input', (e) => { state[key] = parse(e.target.value); renderBoard(); });
}
$('f-watch').addEventListener('input', (e) => { state.watch = e.target.checked; renderBoard(); });

window.addEventListener('hashchange', route);
renderLive();
route();
