/* Token Radar page logic. Reads window.RADAR, the dataset main.ts writes beside this page, and renders
   four views from it: the ranked board with its filters, one detail view per protocol, the protocols
   whose token already trades, and the model's own notes. No framework, no network, no build step. */

(function () {
  'use strict';

  var D = window.RADAR;
  var view = document.getElementById('view');
  var metaEl = document.getElementById('meta');
  var footEl = document.getElementById('foot');
  var tabsEl = document.getElementById('tabs');

  if (!D) {
    view.innerHTML = '<p class="empty">data.js did not load: run main.ts so it writes the dataset beside this page.</p>';
    return;
  }

  /* ------------------------------------------------------------------ formatting */

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** Whole dollars, short: $1.91B, $705M, $144K. */
  function usd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'not recorded';
    var a = Math.abs(n);
    if (a >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(a >= 1e10 ? 1 : 2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }

  function usdFull(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function pct(n) {
    if (n === null || n === undefined) return 'not reported';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  function signClass(n) {
    if (n === null || n === undefined) return '';
    return n > 0 ? 'pos' : n < 0 ? 'neg' : '';
  }

  /** A multiple with enough digits to tell 0.0406 from 0.3424. */
  function mult(n) {
    if (n >= 100) return n.toFixed(0) + 'x';
    if (n >= 10) return n.toFixed(1) + 'x';
    if (n >= 1) return n.toFixed(2) + 'x';
    return n.toFixed(4) + 'x';
  }

  function days(n) {
    return n === null || n === undefined ? 'not recorded' : n + ' days';
  }

  function chainsText(list) {
    if (!list || list.length === 0) return 'no chain recorded';
    if (list.length <= 3) return list.join(', ');
    return list.slice(0, 3).join(', ') + ' +' + (list.length - 3);
  }

  /* ------------------------------------------------------------------ state in the hash */

  var SORTS = {
    implied: { label: 'Implied value', get: function (r) { return r.implied_value_usd; } },
    tvl: { label: 'TVL', get: function (r) { return r.tvl_usd; } },
    change: { label: '7d change', get: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; } },
    age: { label: 'Age', get: function (r) { return r.age_days === null ? -1 : r.age_days; } },
    multiple: { label: 'Peer multiple', get: function (r) { return r.peer_multiple; } },
    name: { label: 'Protocol', get: function (r) { return r.name.toLowerCase(); }, text: true }
  };

  var MIN_STEPS = [
    { v: 0, label: 'any implied value' },
    { v: 1e6, label: 'at least $1M' },
    { v: 1e7, label: 'at least $10M' },
    { v: 1e8, label: 'at least $100M' },
    { v: 1e9, label: 'at least $1B' }
  ];

  var state = { view: 'board', arg: '', q: '', cat: '', chain: '', min: 0, watch: false, grow: false, sort: 'implied', dir: 'desc' };

  /** The hash as {view, arg, params}: #/board?cat=Lending, #/protocol/<slug>, #/live, #/model. */
  function parseHash() {
    var raw = location.hash.replace(/^#/, '');
    if (raw === '' || raw === '/') raw = '/board';
    var cut = raw.indexOf('?');
    var path = cut < 0 ? raw : raw.slice(0, cut);
    var query = cut < 0 ? '' : raw.slice(cut + 1);
    var params = {};
    query.split('&').forEach(function (kv) {
      if (kv === '') return;
      var i = kv.indexOf('=');
      var k = i < 0 ? kv : kv.slice(0, i);
      params[decodeURIComponent(k)] = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1));
    });
    var parts = path.split('/').filter(function (s) { return s !== ''; });
    return { view: parts[0] || 'board', arg: parts.length > 1 ? decodeURIComponent(parts[1]) : '', params: params };
  }

  function loadState() {
    var h = parseHash();
    var p = h.params;
    state.view = h.view;
    state.arg = h.arg;
    state.q = p.q || '';
    state.cat = p.cat || '';
    state.chain = p.chain || '';
    state.min = Number(p.min || 0) || 0;
    state.watch = p.watch === '1';
    state.grow = p.grow === '1';
    state.sort = SORTS[p.sort] ? p.sort : 'implied';
    state.dir = p.dir === 'asc' ? 'asc' : 'desc';
  }

  /** The hash that would show the state, with any field overridden. */
  function hashFor(over) {
    var s = {};
    Object.keys(state).forEach(function (k) { s[k] = state[k]; });
    if (over) Object.keys(over).forEach(function (k) { s[k] = over[k]; });
    var qs = [];
    if (s.q) qs.push('q=' + encodeURIComponent(s.q));
    if (s.cat) qs.push('cat=' + encodeURIComponent(s.cat));
    if (s.chain) qs.push('chain=' + encodeURIComponent(s.chain));
    if (s.min) qs.push('min=' + s.min);
    if (s.watch) qs.push('watch=1');
    if (s.grow) qs.push('grow=1');
    if (s.sort !== 'implied') qs.push('sort=' + s.sort);
    if (s.dir !== 'desc') qs.push('dir=' + s.dir);
    var path = s.view === 'protocol' ? '/protocol/' + encodeURIComponent(s.arg) : '/' + s.view;
    return '#' + path + (qs.length ? '?' + qs.join('&') : '');
  }

  /* ------------------------------------------------------------------ derived lists */

  function tally(pick) {
    var m = {};
    D.rows.forEach(function (r) {
      [].concat(pick(r)).forEach(function (k) {
        if (k === null || k === undefined || k === '') return;
        m[k] = (m[k] || 0) + 1;
      });
    });
    return Object.keys(m)
      .sort(function (a, b) { return m[b] - m[a] || (a < b ? -1 : 1); })
      .map(function (k) { return { name: k, n: m[k] }; });
  }

  var CATS = tally(function (r) { return r.category || 'Uncategorised'; });
  var CHAINS = tally(function (r) { return r.chains; });
  var BY_SLUG = {};
  D.rows.forEach(function (r) { BY_SLUG[r.slug] = r; });
  var TOP_IMPLIED = D.rows.length > 0 ? D.rows[0].implied_value_usd : 1;

  /* ------------------------------------------------------------------ the board */

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.min && r.implied_value_usd < state.min) return false;
      if (state.watch && !r.on_watchlist) return false;
      if (state.grow && !(r.change_7d !== null && r.change_7d > 0)) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    var key = SORTS[state.sort];
    var sign = state.dir === 'asc' ? 1 : -1;
    rows.sort(function (a, b) {
      var x = key.get(a);
      var y = key.get(b);
      if (key.text) return sign * (x < y ? -1 : x > y ? 1 : 0);
      if (x !== y) return sign * (x < y ? -1 : 1);
      return a.rank - b.rank;
    });
    return rows;
  }

  function activeFilters() {
    var out = [];
    if (state.q) out.push('search "' + state.q + '"');
    if (state.cat) out.push('category ' + state.cat);
    if (state.chain) out.push('chain ' + state.chain);
    if (state.min) out.push('implied value ' + usd(state.min) + ' or more');
    if (state.watch) out.push('watchlist only');
    if (state.grow) out.push('growing this week');
    return out;
  }

  function statsStrip() {
    var top = D.rows[0];
    var tiles = [
      {
        k: 'Ranked',
        v: String(D.board_size),
        n: D.watchlist_size + ' from the watchlist and ' + D.early_size + ' the radar found below the ' + usd(D.floor_usd) + ' floor'
      },
      {
        k: 'Top implied value',
        v: usd(top.implied_value_usd),
        n: esc(top.name) + ', rank 1 of ' + D.board_size,
        cls: ' claim'
      },
      {
        k: 'Market multiple',
        v: mult(D.market_multiple),
        n: 'median market cap over TVL across ' + D.market_peers + ' protocols that already trade'
      },
      {
        k: 'Set aside',
        v: String(D.live_size),
        n: 'protocols whose token already trades: the board prices none of them'
      }
    ];
    return '<section class="stats">' + tiles.map(function (t) {
      return '<div class="stat' + (t.cls || '') + '"><span class="k">' + t.k + '</span>' +
        '<span class="v">' + t.v + '</span><span class="n">' + t.n + '</span></div>';
    }).join('') + '</section>';
  }

  function options(list, current, allLabel) {
    var html = '<option value="">' + allLabel + '</option>';
    list.forEach(function (o) {
      html += '<option value="' + esc(o.name) + '"' + (o.name === current ? ' selected' : '') + '>' +
        esc(o.name) + ' (' + o.n + ')</option>';
    });
    return html;
  }

  function filterBar() {
    var mins = MIN_STEPS.map(function (m) {
      return '<option value="' + m.v + '"' + (m.v === state.min ? ' selected' : '') + '>' + m.label + '</option>';
    }).join('');
    return '<section class="panel" aria-label="Filters">' +
      '<div class="filters">' +
      '<div class="field grow"><label for="f-q">Search</label>' +
      '<input id="f-q" type="search" placeholder="protocol, category or chain" value="' + esc(state.q) + '"></div>' +
      '<div class="field"><label for="f-cat">Category</label><select id="f-cat">' + options(CATS, state.cat, 'all categories') + '</select></div>' +
      '<div class="field"><label for="f-chain">Chain</label><select id="f-chain">' + options(CHAINS, state.chain, 'all chains') + '</select></div>' +
      '<div class="field"><label for="f-min">Implied value</label><select id="f-min">' + mins + '</select></div>' +
      '<label class="toggle"><input type="checkbox" id="f-watch"' + (state.watch ? ' checked' : '') + '> Watchlist only</label>' +
      '<label class="toggle"><input type="checkbox" id="f-grow"' + (state.grow ? ' checked' : '') + '> Growing this week</label>' +
      '<button class="btn" id="f-reset" type="button">Reset</button>' +
      '</div>' +
      '<div class="bar-line"><span class="count" id="count"></span><span class="af" id="af"></span></div>' +
      '</section>';
  }

  function sortHead(key, label, numeric) {
    var on = state.sort === key;
    var arrow = on ? (state.dir === 'asc' ? ' \u2191' : ' \u2193') : '';
    return '<th' + (numeric ? ' class="num"' : '') + '><button class="sort' + (on ? ' on' : '') +
      '" type="button" data-sort="' + key + '">' + label + arrow + '</button></th>';
  }

  function rowHtml(r) {
    var width = Math.max(2, Math.round((r.implied_value_usd / TOP_IMPLIED) * 100));
    var capital = planTotals(r.farm_plan).capital;
    return '<tr data-slug="' + esc(r.slug) + '">' +
      '<td class="num rank">' + r.rank + '</td>' +
      '<td class="proto"><a class="name" href="#/protocol/' + encodeURIComponent(r.slug) + '">' + esc(r.name) + '</a>' +
      '<span class="sub">' + esc(r.category || 'Uncategorised') + ' \u00b7 ' + esc(chainsText(r.chains)) + '</span></td>' +
      '<td class="num">' + usd(r.tvl_usd) + '</td>' +
      '<td class="num ' + signClass(r.change_7d) + '">' + (r.change_7d === null ? '\u2014' : pct(r.change_7d)) + '</td>' +
      '<td class="num">' + (r.age_days === null ? '\u2014' : r.age_days + 'd') + '</td>' +
      '<td class="num" title="' + esc(r.peer_category) + ', ' + r.peer_count + ' live peers">' + mult(r.peer_multiple) + '</td>' +
      '<td class="num claim-cell"><span class="v">' + usd(r.implied_value_usd) + '</span>' +
      '<span class="bar"><i style="width:' + width + '%"></i></span></td>' +
      '<td class="plan-cell"><span class="chip ' + (r.on_watchlist ? 'watch' : 'early') + '">' +
      (r.on_watchlist ? 'watchlist' : 'below floor') + '</span>' +
      '<span class="chip">' + r.farm_plan.length + ' steps' + (capital === null ? '' : ', $' + capital) + '</span></td>' +
      '</tr>';
  }

  function tableHtml(rows) {
    if (rows.length === 0) {
      return '<div class="table-wrap"><p class="empty">No protocol matches these filters.</p></div>';
    }
    return '<div class="table-wrap"><table><thead><tr>' +
      '<th class="num"><button class="sort' + (state.sort === 'implied' ? ' on' : '') +
      '" type="button" data-sort="implied">Rank</button></th>' +
      sortHead('name', 'Protocol', false) +
      sortHead('tvl', 'TVL', true) +
      sortHead('change', '7d', true) +
      sortHead('age', 'Age', true) +
      sortHead('multiple', 'Peer multiple', true) +
      '<th class="num"><button class="sort' + (state.sort === 'implied' ? ' on' : '') +
      '" type="button" data-sort="implied">Implied value</button></th>' +
      '<th><span class="sort">Farm plan</span></th>' +
      '</tr></thead><tbody>' + rows.map(rowHtml).join('') + '</tbody></table></div>';
  }

  /** The count line, the active-filter chips and the table: re-rendered on every filter change. */
  function renderTable() {
    var rows = filtered();
    var count = document.getElementById('count');
    var af = document.getElementById('af');
    var body = document.getElementById('board-body');
    if (!count || !af || !body) return;
    var sum = rows.reduce(function (n, r) { return n + r.implied_value_usd; }, 0);
    count.innerHTML = 'Showing <b>' + rows.length + '</b> of <b>' + D.board_size + '</b> protocols, ' +
      '<b>' + usd(sum) + '</b> of implied value between them';
    var active = activeFilters();
    af.innerHTML = active.map(function (a) { return '<span class="af-chip">' + esc(a) + '</span>'; }).join('');
    body.innerHTML = tableHtml(rows);
  }

  function renderBoard() {
    view.innerHTML = statsStrip() + filterBar() + '<div id="board-body"></div>';
    renderTable();
  }

  /* ------------------------------------------------------------------ the detail view */

  /** Capital, gas and holding time read back out of the plan's own cost and time strings. */
  function planTotals(plan) {
    var out = { capital: null, gas: 0, hold: null };
    plan.forEach(function (s) {
      var c = s.cost.match(/\$(\d+) of capital/);
      if (c) out.capital = Number(c[1]);
      var g = s.cost.match(/\$(\d+) of gas/);
      if (g) out.gas += Number(g[1]);
      var d = s.time.match(/^(\d+) days$/);
      if (d) out.hold = Number(d[1]);
    });
    return out;
  }

  function factor(k, v, n, cls) {
    return '<div class="fac' + (cls || '') + '"><span class="k">' + k + '</span><span class="v">' + v +
      '</span><span class="n">' + n + '</span></div>';
  }

  function renderDetail() {
    var row = BY_SLUG[state.arg];
    if (!row) {
      view.innerHTML = '<a class="crumb" href="' + hashFor({ view: 'board', arg: '' }) + '">\u2190 Back to the board</a>' +
        '<p class="empty">This board holds no protocol with that slug.</p>';
      return;
    }
    var m = D.model;
    var totals = planTotals(row.farm_plan);
    var peerNote = row.peer_count === 0
      ? 'no live peer in this category, so the market multiple stands in'
      : row.peer_blended
        ? row.peer_count + ' live ' + esc(row.peer_category) + ' peer' + (row.peer_count === 1 ? '' : 's') +
          ', too few to trust alone, so the multiple is shrunk toward the market\'s in log space'
        : row.peer_count + ' live ' + esc(row.peer_category) + ' peers already trade';
    var growthNote = row.change_7d === null
      ? 'no seven-day change reported, so growth counts as flat'
      : pct(row.change_7d) + ' of TVL over seven days, weighted ' + m.growth_weight;
    var maturityNote = row.age_days === null
      ? 'no listing date, so ' + m.unknown_age_days + ' days stand in'
      : row.age_days + ' days tracked with no token';

    var neighbours = [];
    var prev = D.rows[row.rank - 2];
    var next = D.rows[row.rank];
    if (prev) neighbours.push({ r: prev, label: '\u2191 #' + prev.rank + ' ' });
    if (next) neighbours.push({ r: next, label: '\u2193 #' + next.rank + ' ' });

    var html = '';
    html += '<a class="crumb" href="' + hashFor({ view: 'board', arg: '' }) + '">\u2190 Back to the board</a>';
    html += '<div class="detail-head"><h2>' + esc(row.name) + '</h2>' +
      '<span class="chip">rank ' + row.rank + ' of ' + D.board_size + '</span></div>';
    html += '<div class="chips">' +
      '<span class="chip ' + (row.on_watchlist ? 'watch' : 'early') + '">' +
      (row.on_watchlist ? 'on the watchlist' : 'found below the ' + usd(D.floor_usd) + ' floor') + '</span>' +
      '<span class="chip">' + esc(row.category || 'Uncategorised') + '</span>' +
      '<span class="chip">records no token</span>' +
      '<span class="chip">listed ' + esc(row.listed_at || 'not recorded') + '</span>' +
      '<span class="chip">' + esc(chainsText(row.chains)) + '</span>' +
      '</div>';

    html += '<h3 class="section-h">How the implied value is built</h3>';
    html += '<div class="eq">' +
      factor('TVL', usd(row.tvl_usd), usdFull(row.tvl_usd) + ' the snapshot records') +
      '<span class="op">\u00d7</span>' +
      factor('Peer multiple', mult(row.peer_multiple), peerNote) +
      '<span class="op">\u00d7</span>' +
      factor('Pre-token discount', String(m.pre_token_discount), 'no token yet: dilution, and the risk that none comes') +
      '<span class="op">\u00d7</span>' +
      factor('Growth', row.growth_multiplier.toFixed(4), growthNote) +
      '<span class="op">\u00d7</span>' +
      factor('Maturity', row.maturity_multiplier.toFixed(4), maturityNote) +
      '<span class="op">=</span>' +
      factor('Implied value', usd(row.implied_value_usd), usdFull(row.implied_value_usd) + ' for the whole token supply', ' out') +
      '</div>';
    html += '<p class="note">This is the value the token would carry if the record stayed as it is. It is this page\'s own claim about a token that does not exist, not a forecast of when one is issued and not a price anyone quotes.</p>';

    html += '<h3 class="section-h">How to farm it before a token exists</h3>';
    html += '<div class="totals">' +
      '<span class="chip cost">' + row.farm_plan.length + ' steps</span>' +
      (totals.capital === null ? '' : '<span class="chip cost">$' + totals.capital + ' of capital</span>') +
      '<span class="chip cost">about $' + totals.gas + ' of gas in all</span>' +
      (totals.hold === null ? '' : '<span class="chip time">' + totals.hold + ' days held</span>') +
      '</div>';
    html += '<ol class="plan">' + row.farm_plan.map(function (s, i) {
      return '<li><span class="step-n">' + (i + 1) + '</span><p class="step-t">' + esc(s.text) + '</p>' +
        '<span class="step-meta"><span class="chip cost">Cost: ' + esc(s.cost) + '</span>' +
        '<span class="chip time">Time: ' + esc(s.time) + '</span></span></li>';
    }).join('') + '</ol>';

    html += '<h3 class="section-h">Where it sits</h3>';
    html += '<div class="cols"><div class="panel"><table class="mini"><thead><tr><th>Peer set</th><th>Live peers</th><th>Multiple</th></tr></thead><tbody>' +
      '<tr><td>' + esc(row.peer_category) + '</td><td>' + row.peer_count + '</td><td>' + mult(row.peer_multiple) + '</td></tr>' +
      '<tr><td>The whole market</td><td>' + D.market_peers + '</td><td>' + mult(D.market_multiple) + '</td></tr>' +
      '</tbody></table></div>' +
      '<div class="panel"><table class="mini"><thead><tr><th>Record</th><th>Value</th></tr></thead><tbody>' +
      '<tr><td>TVL</td><td>' + usdFull(row.tvl_usd) + '</td></tr>' +
      '<tr><td>Seven-day change</td><td>' + pct(row.change_7d) + '</td></tr>' +
      '<tr><td>Tracked for</td><td>' + days(row.age_days) + '</td></tr>' +
      '<tr><td>Implied value over TVL</td><td>' + mult(row.implied_value_usd / row.tvl_usd) + '</td></tr>' +
      '</tbody></table></div></div>';

    if (neighbours.length > 0) {
      html += '<h3 class="section-h">Next on the board</h3><div class="neighbours">' + neighbours.map(function (n) {
        return '<a href="#/protocol/' + encodeURIComponent(n.r.slug) + '">' + esc(n.label + n.r.name) + ' \u00b7 ' +
          usd(n.r.implied_value_usd) + '</a>';
      }).join('') + '</div>';
    }

    view.innerHTML = html;
  }

  /* ------------------------------------------------------------------ the live tokens */

  function renderLive() {
    var html = '<h3 class="section-h">Protocols whose token already trades</h3>';
    html += '<p class="note live">These ' + D.live_size + ' are the snapshot\'s largest live tokens by market cap. They are kept off the board on purpose: the market already prices them, so a model has nothing to add. Their multiples are what sets the peer multiple every pre-token row is priced at.</p>';
    html += '<div class="table-wrap"><table><thead><tr>' +
      '<th class="num"><span class="sort">#</span></th>' +
      '<th><span class="sort">Protocol</span></th>' +
      '<th><span class="sort">Category</span></th>' +
      '<th class="num"><span class="sort">TVL</span></th>' +
      '<th class="num"><span class="sort">Market cap</span></th>' +
      '<th class="num"><span class="sort">Market cap over TVL</span></th>' +
      '<th class="num"><span class="sort">7d</span></th>' +
      '</tr></thead><tbody>' + D.live.map(function (l, i) {
        return '<tr><td class="num rank">' + (i + 1) + '</td>' +
          '<td class="proto"><span class="name">' + esc(l.name) + '</span><span class="sub">' + esc(chainsText(l.chains)) + '</span></td>' +
          '<td>' + esc(l.category || 'Uncategorised') + '</td>' +
          '<td class="num">' + usd(l.tvl_usd) + '</td>' +
          '<td class="num">' + usd(l.mcap_usd) + '</td>' +
          '<td class="num">' + mult(l.multiple) + '</td>' +
          '<td class="num ' + signClass(l.change_7d) + '">' + (l.change_7d === null ? '\u2014' : pct(l.change_7d)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    view.innerHTML = html;
  }

  /* ------------------------------------------------------------------ the model */

  function renderModel() {
    var m = D.model;
    var html = '<h3 class="section-h">The model, in one line</h3>';
    html += '<div class="formula">implied value = TVL \u00d7 peer multiple \u00d7 pre-token discount \u00d7 growth \u00d7 maturity</div>';
    html += '<p class="note">TVL alone is not value. A lending market and a liquid staking pool holding the same TVL carry very different tokens, and this snapshot says so: the ' +
      D.market_peers + ' protocols that already trade price a dollar of TVL anywhere from ' +
      mult(Math.min.apply(null, D.peer_table.map(function (p) { return p.multiple; }))) + ' to ' +
      mult(Math.max.apply(null, D.peer_table.map(function (p) { return p.multiple; }))) +
      ' depending on the category. So each pre-token protocol is priced against its own category\'s live peers, never against a flat multiple and never against a list of names.</p>';

    html += '<div class="cols" style="margin-top:16px">';
    html += '<div class="panel"><h3 class="section-h" style="margin-top:0">Constants</h3><table class="mini"><tbody>' +
      '<tr><td>Pre-token discount</td><td>' + m.pre_token_discount + '</td></tr>' +
      '<tr><td>Growth weight</td><td>' + m.growth_weight + '</td></tr>' +
      '<tr><td>Growth floor and cap</td><td>' + m.growth_floor + '% to +' + m.growth_cap + '%</td></tr>' +
      '<tr><td>Maturity</td><td>' + m.maturity_floor + ' rising by ' + m.maturity_range + ' over ' + m.maturity_days + ' days</td></tr>' +
      '<tr><td>Age when no listing date</td><td>' + m.unknown_age_days + ' days</td></tr>' +
      '<tr><td>Peers before a category stands alone</td><td>' + m.min_peers + '</td></tr>' +
      '<tr><td>Model version</td><td>' + esc(D.model_version) + '</td></tr>' +
      '</tbody></table></div>';
    html += '<div class="panel"><h3 class="section-h" style="margin-top:0">What each term does</h3><table class="mini"><tbody>' +
      '<tr><td>Peer multiple</td><td>the median market cap over TVL of the live protocols in the same category, shrunk toward the market in log space when fewer than ' + m.min_peers + ' peers trade</td></tr>' +
      '<tr><td>Pre-token discount</td><td>a protocol with no token is worth less than its live peers: dilution, and the risk that no token comes</td></tr>' +
      '<tr><td>Growth</td><td>the seven-day TVL change, clamped and weighted, because a growing pool earns a better multiple</td></tr>' +
      '<tr><td>Maturity</td><td>the longer a protocol has run with no token, the more of its value the market can already see</td></tr>' +
      '</tbody></table></div>';
    html += '</div>';

    html += '<h3 class="section-h">What the market pays for a dollar of TVL</h3>';
    html += '<div class="table-wrap"><table><thead><tr>' +
      '<th><span class="sort">Category</span></th>' +
      '<th class="num"><span class="sort">Live peers</span></th>' +
      '<th class="num"><span class="sort">Median market cap over TVL</span></th>' +
      '<th><span class="sort">How it is used</span></th>' +
      '</tr></thead><tbody>' + D.peer_table.map(function (p) {
        return '<tr><td>' + esc(p.category) + '</td><td class="num">' + p.peers + '</td>' +
          '<td class="num">' + mult(p.multiple) + '</td>' +
          '<td>' + (p.blended ? 'shrunk toward the market: only ' + p.peers + ' of ' + D.model.min_peers + ' peers' : 'used as it stands') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    html += '<p class="note">A protocol that records no token may still have one its record does not carry. Read every row as a protocol DefiLlama lists without a token, never as proof that no token exists.</p>';
    view.innerHTML = html;
  }

  /* ------------------------------------------------------------------ chrome and routing */

  function renderChrome() {
    var tab = state.view === 'protocol' ? 'board' : state.view;
    Array.prototype.forEach.call(tabsEl.querySelectorAll('a'), function (a) {
      a.className = a.getAttribute('data-view') === tab ? 'on' : '';
    });
    metaEl.innerHTML =
      '<span>snapshot <b>' + esc(D.as_of) + '</b></span>' +
      '<span>source <b>' + esc(D.source.replace(/^DefiLlama\s+/, 'DefiLlama, ')) + '</b></span>' +
      '<span>watchlist floor <b>' + usd(D.floor_usd) + '</b></span>' +
      '<span>model <b>' + esc(D.model_version) + '</b></span>';
    footEl.innerHTML = 'Implied value is this page\'s own claim about a token that does not exist yet, never one make.fun makes, and never a forecast that a token will be issued. ' +
      'A protocol that records no token may still have one. Every figure comes from the sealed snapshot of ' + esc(D.as_of) + '; nothing here is fetched.';
  }

  function render() {
    loadState();
    renderChrome();
    if (state.view === 'protocol') renderDetail();
    else if (state.view === 'live') renderLive();
    else if (state.view === 'model') renderModel();
    else renderBoard();
  }

  /** A filter control changed: keep the bar and its focus, refresh the count and the table, and record the
      choice in the hash so the view can be linked to or reloaded. */
  function setFilter(over) {
    Object.keys(over).forEach(function (k) { state[k] = over[k]; });
    history.replaceState(null, '', hashFor());
    renderTable();
  }

  view.addEventListener('input', function (e) {
    if (e.target.id === 'f-q') setFilter({ q: e.target.value });
  });

  view.addEventListener('change', function (e) {
    var id = e.target.id;
    if (id === 'f-cat') setFilter({ cat: e.target.value });
    else if (id === 'f-chain') setFilter({ chain: e.target.value });
    else if (id === 'f-min') setFilter({ min: Number(e.target.value) });
    else if (id === 'f-watch') setFilter({ watch: e.target.checked });
    else if (id === 'f-grow') setFilter({ grow: e.target.checked });
  });

  view.addEventListener('click', function (e) {
    var sortBtn = e.target.closest('[data-sort]');
    if (sortBtn) {
      var key = sortBtn.getAttribute('data-sort');
      if (state.sort === key) setFilter({ dir: state.dir === 'desc' ? 'asc' : 'desc' });
      else setFilter({ sort: key, dir: key === 'name' ? 'asc' : 'desc' });
      return;
    }
    if (e.target.id === 'f-reset') {
      Object.keys(state).forEach(function (k) {
        if (k !== 'view' && k !== 'arg') state[k] = k === 'min' ? 0 : k === 'sort' ? 'implied' : k === 'dir' ? 'desc' : k === 'watch' || k === 'grow' ? false : '';
      });
      history.replaceState(null, '', hashFor());
      renderBoard();
      return;
    }
    if (e.target.closest('a')) return;
    var tr = e.target.closest('tr[data-slug]');
    if (tr) location.hash = '#/protocol/' + encodeURIComponent(tr.getAttribute('data-slug'));
  });

  window.addEventListener('hashchange', render);
  render();
})();
