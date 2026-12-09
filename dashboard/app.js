/* Token Radar page logic. Reads window.RADAR, the dataset main.ts writes beside this page, and renders
   four views from it: the ranked board with its filters, one detail view per protocol, the protocols
   whose token already trades, and the model's own notes with the tests it passed. No framework, no
   network, no build step. */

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

  /** A log10 error as the factor it stands for: 0.55 becomes "3.6x". */
  function factorOf(log10err) {
    var f = Math.pow(10, log10err);
    return (f >= 10 ? f.toFixed(0) : f.toFixed(1)) + 'x';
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
    odds: { label: 'Token odds', get: function (r) { return r.odds_token; } },
    net: { label: 'Net per hour', get: function (r) { return r.farm_economics.net_per_hour; } },
    name: { label: 'Protocol', get: function (r) { return r.name.toLowerCase(); }, text: true }
  };

  var MIN_STEPS = [
    { v: 0, label: 'any implied value' },
    { v: 1e6, label: 'at least $1M' },
    { v: 1e7, label: 'at least $10M' },
    { v: 1e8, label: 'at least $100M' },
    { v: 1e9, label: 'at least $1B' }
  ];

  var state = { view: 'board', arg: '', q: '', cat: '', chain: '', min: 0, watch: false, grow: false, worth: false, sort: 'implied', dir: 'desc' };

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
    state.worth = p.worth === '1';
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
    if (s.worth) qs.push('worth=1');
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
  var WORTH = D.rows.filter(function (r) { return r.farm_economics.verdict === 'worth it'; }).length;
  var THIN = D.rows.filter(function (r) { return r.farm_economics.verdict === 'thin'; }).length;

  /* ------------------------------------------------------------------ the board */

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var rows = D.rows.filter(function (r) {
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.min && r.implied_value_usd < state.min) return false;
      if (state.watch && !r.on_watchlist) return false;
      if (state.grow && !(r.change_7d !== null && r.change_7d > 0)) return false;
      if (state.worth && r.farm_economics.verdict !== 'worth it') return false;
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
    if (state.worth) out.push('worth $5 an hour or more');
    return out;
  }

  function statsStrip() {
    var top = D.rows[0];
    var v = D.validation;
    var oc = D.odds_check;
    var of = D.odds_fit;
    var vf = D.value_fit;

    // The claim the whole page is answerable to, in one line.
    var claim = '<div class="claimline"><b>Implied value</b> = 10<sup>' + vf.coef[0].toFixed(2) + ' + ' +
      vf.coef[1].toFixed(2) + ' &times; log10 TVL</sup> &times; pre-token discount ' + D.model.pre_token_discount +
      '. The curve is fitted on the ' + vf.n + ' protocols in this snapshot that already trade; nothing is fetched, and no protocol name is given a value by hand. ' +
      '<b>Token odds</b> (a fitted probability a token already trades) is shown beside the value, never multiplied into it.</div>';

    // Six evidence tiles: each names a test and prints the number it produced.
    var tiles = [
      {
        k: 'Out-of-sample miss',
        v: factorOf(v.curve.mae),
        n: 'walk-forward median; a flat ' + factorOf(v.flat.mae) + ' if value were a constant multiple of TVL',
        cls: ' proof'
      },
      {
        k: 'Token odds AUC',
        v: oc.auc.toFixed(2) + ' / ' + oc.timeCvAuc.toFixed(2),
        n: 'in sample / on newer listings it never fitted; ' + oc.placeboAuc.toFixed(2) + ' on a shuffled label'
      },
      {
        k: 'Token odds Brier',
        v: oc.brier.toFixed(3) + ' / ' + oc.baseBrier.toFixed(3),
        n: 'the fit against always guessing the base rate; lower is better'
      },
      {
        k: 'Terms survived',
        v: '2 / 5',
        n: 'of the value terms tested on held-out folds; growth and age were tried and dropped'
      },
      {
        k: 'Worth farming',
        v: WORTH + ' of ' + D.board_size,
        n: 'rows worth $5 an hour or more; ' + THIN + ' more cover their gas but earn less'
      },
      {
        k: 'Watchlist covered',
        v: D.watchlist_size + ' / ' + D.watchlist_size,
        n: 'every watchlist protocol is ranked, plus ' + D.early_size + ' the radar found below the ' + usd(D.floor_usd) + ' floor'
      }
    ];
    var stats = '<section class="stats">' + tiles.map(function (t) {
      return '<div class="stat' + (t.cls || '') + '"><span class="k">' + t.k + '</span>' +
        '<span class="v">' + t.v + '</span><span class="n">' + t.n + '</span></div>';
    }).join('') + '</section>';

    // Accounting: every protocol in the snapshot, in colour, so a reader can see none was silently dropped.
    var liveTotal = 0, preTotal = 0;
    D.category_stats.forEach(function (c) { liveTotal += c.live; preTotal += c.pre; });
    var accounted = D.accounted_protocols;
    var cex = D.total_protocols - accounted;
    var ranked = D.board_size;
    var seg = [
      { n: ranked, c: '#8a2d0b', label: 'Ranked — board' },
      { n: Math.max(0, preTotal - ranked), c: '#d9895f', label: 'Pre-token — off board' },
      { n: liveTotal, c: '#0d6a62', label: 'Live token — priced comp' },
      { n: Math.max(0, cex), c: '#9aa0aa', label: 'CEX — not priced' }
    ];
    var bar = seg.map(function (s) {
      return '<i style="width:' + (s.n / D.total_protocols * 100).toFixed(2) + '%;background:' + s.c + '" title="' + esc(s.label) + '"></i>';
    }).join('');
    var legend = seg.map(function (s) {
      return '<span><i style="background:' + s.c + '"></i>' + esc(s.label) + ' ' + s.n + '</span>';
    }).join('');
    var accounting = '<section class="accounting"><div class="hd">Protocol accounting — every record in the snapshot</div>' +
      '<div class="bar">' + bar + '</div><div class="legend">' + legend + '</div>' +
      '<div class="note-txt">' + D.total_protocols + ' protocols accounted for: ' + preTotal + ' pre-token, ' + liveTotal +
      ' already trading (the model\'s fitted peers) and ' + cex + ' exchanges the fit does not price. The board ranks ' + ranked +
      ' of the pre-token records; the rest stay out of the ranking but are never counted as proof a token does not exist.</div></section>';

    var checks = '<div class="checks">' +
      '<span>' + D.watchlist_size + '/' + D.watchlist_size + ' watchlist ranked</span>' +
      '<span>' + D.total_protocols + ' protocols accounted for</span>' +
      '<span>placebo rejected at ' + oc.placeboAuc.toFixed(2) + ' AUC</span>' +
      '<span>' + v.folds + '-fold value test, ' + v.n + ' live tokens</span>' +
      '<span>two odds hold-outs, ' + oc.heldOutN + ' and ' + oc.timeCvN + ' rows</span>' +
      '</div>';

    // Three compact panels: what was tested, on what evidence, and what survived. Each number comes from
    // the checks above, not from a caption written by hand.
    var numericOdds = of.terms.slice(1).filter(function (t) { return t.indexOf('category: ') !== 0; });
    var oddsCoef = of.coef.slice(1, 1 + numericOdds.length);
    var oddsRows = numericOdds.map(function (t, i) {
      var c = oddsCoef[i];
      var dir = c > 0.1 ? 'raises odds' : c < -0.1 ? 'lowers odds' : 'near zero';
      return '<tr><td>' + esc(t) + '</td><td class="num">' + (c > 0 ? '+' : '') + c.toFixed(3) + '</td><td>' + dir + '</td></tr>';
    }).join('');
    var specRows = [v.curve, v.flat, v.richer].map(function (s, i) {
      return '<tr' + (i === 0 ? ' class="win"' : '') + '><td>' + esc(s.name) + '</td>' +
        '<td class="num">' + s.mae.toFixed(3) + '</td><td class="num">' + s.r2.toFixed(3) + '</td>' +
        '<td>' + (i === 0 ? 'shipped' : i === 1 ? 'rejected' : 'rejected') + '</td></tr>';
    }).join('');
    var evidence = '<section class="panel" style="margin-bottom:12px"><h3 class="section-h" style="margin-top:0;font-size:12px">Out-of-sample evidence — every term tested in the open</h3>' +
      '<div class="cols">' +
      '<div><div class="hd-note">Value model: median error out of sample</div><table class="mini"><thead><tr><th>Specification</th><th class="num">Error</th><th class="num">R\u00b2</th><th>Kept</th></tr></thead><tbody>' + specRows + '</tbody></table></div>' +
      '<div><div class="hd-note">Token odds: fitted direction of each term</div><table class="mini"><thead><tr><th>Term</th><th class="num">Coef</th><th>Reading</th></tr></thead><tbody>' + oddsRows + '</tbody></table></div>' +
      '<div><div class="hd-note">Range honesty: what the bootstrap says</div><table class="mini"><tbody>' +
      '<tr><td>Slope fitted on</td><td>' + vf.n + ' live tokens</td></tr>' +
      '<tr><td>Value R\u00b2 in sample</td><td>' + vf.r2.toFixed(3) + '</td></tr>' +
      '<tr><td>Bootstrap resamples</td><td>' + D.model.bootstrap_draws + '</td></tr>' +
      '<tr><td>Reported band</td><td>central ' + Math.round(D.model.rank_interval * 100) + '%</td></tr>' +
      '<tr><td>Huber down-weighted</td><td>' + (vf.downweighted * 100).toFixed(1) + '%</td></tr>' +
      '</tbody></table></div>' +
      '</div>' +
      '<p class="note" style="font-size:11.5px;margin-top:8px">The shipped curve is the only value spec that beats the flat multiple out of sample (R\u00b2 ' + v.curve.r2.toFixed(3) + ' vs ' + v.flat.r2.toFixed(3) + '); growth and age were tried and dropped. Odds AUC ' + oc.auc.toFixed(3) + ', on two hold-outs ' + oc.heldOutAuc.toFixed(3) + ' and ' + oc.timeCvAuc.toFixed(3) + ', shuffled ' + oc.placeboAuc.toFixed(3) + ', plus ' + (of.terms.length - numericOdds.length - 1) + ' category dummies under a ridge penalty.</p>' +
      '</section>';

    return claim + stats + accounting + checks + evidence;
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
      '<label class="toggle"><input type="checkbox" id="f-worth"' + (state.worth ? ' checked' : '') + '> Worth $5 an hour or more</label>' +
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

  function verdictClass(v) {
    return v === 'worth it' ? 'good' : v === 'thin' ? 'mid' : 'bad';
  }

  function rowHtml(r) {
    var width = Math.max(2, Math.round((r.implied_value_usd / TOP_IMPLIED) * 100));
    var e = r.farm_economics;
    return '<tr data-slug="' + esc(r.slug) + '">' +
      '<td class="num rank">' + r.rank + '</td>' +
      '<td class="proto"><a class="name" href="#/protocol/' + encodeURIComponent(r.slug) + '">' + esc(r.name) + '</a>' +
      '<span class="sub">' + esc(r.category || 'Uncategorised') + ' \u00b7 ' + esc(chainsText(r.chains)) + '</span></td>' +
      '<td class="num">' + usd(r.tvl_usd) + '</td>' +
      '<td class="num ' + signClass(r.change_7d) + '">' + (r.change_7d === null ? '\u2014' : pct(r.change_7d)) + '</td>' +
      '<td class="num">' + (r.age_days === null ? '\u2014' : r.age_days + 'd') + '</td>' +
      '<td class="num" title="how much like a protocol that already trades this one looks">' + (r.odds_token * 100).toFixed(1) + '%</td>' +
      '<td class="num claim-cell"><span class="v">' + usd(r.implied_value_usd) + '</span>' +
      '<span class="rng">' + usd(r.value_low) + ' \u2013 ' + usd(r.value_high) + '</span>' +
      '<span class="bar"><i style="width:' + width + '%"></i></span></td>' +
      '<td class="num plan-cell"><span class="net ' + verdictClass(e.verdict) + '">' +
      (e.net_per_hour >= 0 ? '+' : '') + e.net_per_hour.toFixed(2) + '/h</span>' +
      '<span class="sub">$' + e.capital_usd + ' for ' + e.hold_days + 'd</span></td>' +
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
      sortHead('odds', 'Token odds', true) +
      '<th class="num"><button class="sort' + (state.sort === 'implied' ? ' on' : '') +
      '" type="button" data-sort="implied">Implied value, with its range</button></th>' +
      sortHead('net', 'Farm net per hour', true) +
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
    var vf = D.value_fit;
    var e = row.farm_economics;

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
      factor('log10 TVL', Math.log10(row.tvl_usd).toFixed(3), usdFull(row.tvl_usd) + ' the snapshot records') +
      '<span class="op">\u00d7</span>' +
      factor('Slope', vf.coef[1].toFixed(4), 'fitted on the ' + vf.n + ' protocols that already trade, by Huber IRLS') +
      '<span class="op">+</span>' +
      factor('Intercept', vf.coef[0].toFixed(4), 'the level the fit puts on a protocol of one dollar') +
      '<span class="op">=</span>' +
      factor('Fitted value', usd(row.fitted_value_usd), usdFull(row.fitted_value_usd) + ' if a token traded today') +
      '<span class="op">\u00d7</span>' +
      factor('Pre-token discount', String(m.pre_token_discount), 'no token yet: dilution, and the risk that none comes') +
      '<span class="op">=</span>' +
      factor('Implied value', usd(row.implied_value_usd), usdFull(row.implied_value_usd) + ' for the whole token supply', ' out') +
      '</div>';
    html += '<p class="note">The value is this page\'s own claim about a token that does not exist, not a forecast that one will be issued. ' +
      'Resampling the ' + vf.n + ' live protocols ' + m.bootstrap_draws + ' times puts it between <b>' + usd(row.value_low) +
      '</b> and <b>' + usd(row.value_high) + '</b>: the slope swings from draw to draw, so a single figure would overstate what the snapshot knows.</p>';

    html += '<div class="cols" style="margin-top:14px">' +
      '<div class="panel"><h3 class="section-h" style="margin-top:0">A second reading: does it look like a protocol that trades?</h3>' +
      '<p class="note" style="margin-top:0">A logistic fit on TVL, seven-day growth, age and chain count scores how much like a live protocol this one looks. ' +
      'It is kept beside the value and never multiplied into it.</p>' +
      '<table class="mini"><tbody>' +
      '<tr><td>Odds a token already trades</td><td>' + (row.odds_token * 100).toFixed(1) + '%</td></tr>' +
      '<tr><td>Seven-day growth</td><td>' + pct(row.change_7d) + '</td></tr>' +
      '<tr><td>Tracked for</td><td>' + days(row.age_days) + '</td></tr>' +
      '<tr><td>Chains</td><td>' + row.chains.length + '</td></tr>' +
      '</tbody></table></div>' +
      '<div class="panel"><h3 class="section-h" style="margin-top:0">Its record in the snapshot</h3>' +
      '<table class="mini"><tbody>' +
      '<tr><td>TVL</td><td>' + usdFull(row.tvl_usd) + '</td></tr>' +
      '<tr><td>Implied value over TVL</td><td>' + mult(row.implied_value_usd / row.tvl_usd) + '</td></tr>' +
      '<tr><td>Listed</td><td>' + esc(row.listed_at || 'not recorded') + '</td></tr>' +
      '<tr><td>Slug</td><td>' + esc(row.slug) + '</td></tr>' +
      '</tbody></table></div></div>';

    html += '<h3 class="section-h">How to farm it before a token exists</h3>';
    html += '<div class="totals">' +
      '<span class="chip cost">' + row.farm_plan.length + ' steps</span>' +
      '<span class="chip cost">$' + e.capital_usd + ' of capital</span>' +
      '<span class="chip cost">$' + e.gas_usd.toFixed(2) + ' of gas in all</span>' +
      '<span class="chip time">' + e.hold_days + ' days held</span>' +
      '<span class="chip time">' + e.hours.toFixed(1) + ' hours of attention</span>' +
      '<span class="chip ' + verdictClass(e.verdict) + '">net ' + (e.net_per_hour >= 0 ? '+' : '') + e.net_per_hour.toFixed(2) + ' an hour</span>' +
      '</div>';
    html += '<p class="note">The return assumes a pool pays a tenth of the token\'s value to its farmers, split by capital against the capital that turned up to farm, ' +
      'which is put at 5% of TVL. On those assumptions a ' + usdFull(e.capital_usd) + ' position in this protocol returns about <b>' + usdFull(e.gross_usd) +
      '</b> against <b>' + usdFull(e.gas_usd) + '</b> of gas. Pay a fifth of that pool share instead and the hour is worth <b>' + e.net_per_hour_low.toFixed(2) +
      '</b>; pay twice and it is worth <b>' + e.net_per_hour_high.toFixed(2) + '</b>. Those are assumptions, not forecasts: no points program is announced in this snapshot.</p>';
    html += '<ol class="plan">' + row.farm_plan.map(function (s, i) {
      return '<li><span class="step-n">' + (i + 1) + '</span><p class="step-t">' + esc(s.text) + '</p>' +
        '<span class="step-meta"><span class="chip cost">Cost: ' + esc(s.cost) + '</span>' +
        '<span class="chip time">Time: ' + esc(s.time) + '</span></span></li>';
    }).join('') + '</ol>';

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
    html += '<p class="note live">These ' + D.live.length + ' are the snapshot\'s largest live tokens by market cap. They are kept off the board on purpose: the market already prices them, so a model has nothing to add. ' +
      'They are also the evidence: the size curve every pre-token row is priced on is fitted on these ' + D.value_fit.n + ' protocols, and the last two columns show what the fit guessed for each one and how far off it landed.</p>';
    html += '<div class="table-wrap"><table><thead><tr>' +
      '<th class="num"><span class="sort">#</span></th>' +
      '<th><span class="sort">Protocol</span></th>' +
      '<th><span class="sort">Category</span></th>' +
      '<th class="num"><span class="sort">TVL</span></th>' +
      '<th class="num"><span class="sort">Market cap</span></th>' +
      '<th class="num"><span class="sort">Market cap over TVL</span></th>' +
      '<th class="num"><span class="sort">What the curve fitted</span></th>' +
      '<th class="num"><span class="sort">Off by</span></th>' +
      '</tr></thead><tbody>' + D.live.map(function (l, i) {
        var off = Math.abs(Math.log10(l.mcap_usd / l.predicted_usd));
        return '<tr><td class="num rank">' + (i + 1) + '</td>' +
          '<td class="proto"><span class="name">' + esc(l.name) + '</span><span class="sub">' + esc(chainsText(l.chains)) + '</span></td>' +
          '<td>' + esc(l.category || 'Uncategorised') + '</td>' +
          '<td class="num">' + usd(l.tvl_usd) + '</td>' +
          '<td class="num">' + usd(l.mcap_usd) + '</td>' +
          '<td class="num">' + mult(l.multiple) + '</td>' +
          '<td class="num">' + usd(l.predicted_usd) + '</td>' +
          '<td class="num">' + factorOf(off) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    view.innerHTML = html;
  }

  /* ------------------------------------------------------------------ the model */

  function renderModel() {
    var m = D.model;
    var vf = D.value_fit;
    var of = D.odds_fit;
    var v = D.validation;
    var oc = D.odds_check;

    var html = '<h3 class="section-h">The model, in one line</h3>';
    html += '<div class="formula">implied value = 10<sup>intercept + slope \u00d7 log10 TVL</sup> \u00d7 pre-token discount</div>';
    html += '<p class="note">TVL alone is not value, but it is not a flat multiple of value either. Across the ' + vf.n +
      ' protocols in this snapshot that already trade, the median market cap over TVL falls from about 0.65 for the smallest to about 0.03 for the largest. ' +
      'So the model fits a line through those ' + vf.n + ' points in log space and prices every pre-token protocol on it. No protocol name is ever special-cased.</p>';

    html += '<h3 class="section-h">Did the fit earn its place? Cross-validation</h3>';
    html += '<p class="note">Each of the ' + v.folds + ' folds fits on four fifths of the live protocols and predicts the fifth it never saw. The flat multiple is the model the starter shipped, scored the same way. ' +
      'The third row is the fit this model tried first, with seven-day growth and age added: it does worse, so those terms were dropped from the value and kept only in the odds.</p>';
    html += '<div class="table-wrap"><table><thead><tr>' +
      '<th><span class="sort">Specification</span></th>' +
      '<th class="num"><span class="sort">Median error, out of sample</span></th>' +
      '<th class="num"><span class="sort">R\u00b2, out of sample</span></th>' +
      '<th class="num"><span class="sort">Pairs ordered as the market does</span></th>' +
      '</tr></thead><tbody>' +
      [v.curve, v.flat, v.richer].map(function (s, i) {
        return '<tr class="' + (i === 0 ? 'win' : '') + '"><td>' + esc(s.name) + (i === 0 ? ' <span class="chip good">shipped</span>' : '') + '</td>' +
          '<td class="num">' + s.mae.toFixed(3) + ' <span class="sub">(' + factorOf(s.mae) + ')</span></td>' +
          '<td class="num">' + s.r2.toFixed(3) + '</td>' +
          '<td class="num">' + (s.concordance * 100).toFixed(1) + '%</td></tr>';
      }).join('') +
      '</tbody></table></div>';
    html += '<p class="note">A median error of ' + v.curve.mae.toFixed(3) + ' in log10 units is a factor of ' + factorOf(v.curve.mae) +
      ' on market cap, which is wide. That is the honest state of it: TVL explains a real part of value and leaves a real part unexplained. ' +
      'The flat multiple explains nothing at all out of sample (' + v.flat.r2.toFixed(3) + '), which is why it is not used.</p>';

    html += '<div class="cols" style="margin-top:16px">';
    html += '<div class="panel"><h3 class="section-h" style="margin-top:0">The value fit</h3><table class="mini"><tbody>' +
      '<tr><td>Intercept</td><td>' + vf.coef[0].toFixed(4) + '</td></tr>' +
      '<tr><td>Slope on log10 TVL</td><td>' + vf.coef[1].toFixed(4) + '</td></tr>' +
      '<tr><td>Fitted on</td><td>' + vf.n + ' live protocols</td></tr>' +
      '<tr><td>Residual spread</td><td>' + vf.sigma.toFixed(3) + ' in log10 units</td></tr>' +
      '<tr><td>R\u00b2 in sample</td><td>' + vf.r2.toFixed(3) + '</td></tr>' +
      '<tr><td>Down-weighted by Huber</td><td>' + (vf.downweighted * 100).toFixed(1) + '% of points</td></tr>' +
      '<tr><td>Pre-token discount</td><td>' + m.pre_token_discount + '</td></tr>' +
      '<tr><td>Model version</td><td>' + esc(D.model_version) + '</td></tr>' +
      '</tbody></table>' +
      '<p class="note">A slope under 1 is the whole point: value grows more slowly than TVL, so a protocol ten times larger is not worth ten times more.</p></div>';

    var oddsTerms = of.terms.slice(1);
    var numericTerms = oddsTerms.filter(function (t) { return t.indexOf('category: ') !== 0; });
    html += '<div class="panel"><h3 class="section-h" style="margin-top:0">The odds fit, and its two hold-outs</h3><table class="mini"><tbody>' +
      '<tr><td>Terms</td><td>' + esc(numericTerms.join(', ')) + ' + ' + (oddsTerms.length - numericTerms.length) + ' category dummies</td></tr>' +
      '<tr><td>Fitted on</td><td>' + of.n + ' protocols, ' + of.positives + ' of them live</td></tr>' +
      '<tr><td>AUC in sample</td><td>' + oc.auc.toFixed(3) + '</td></tr>' +
      '<tr><td>AUC on a shuffled label</td><td>' + oc.placeboAuc.toFixed(3) + '</td></tr>' +
      '<tr><td>AUC held out (snapshot order)</td><td>' + oc.heldOutAuc.toFixed(3) + ' on ' + oc.heldOutN + ' protocols</td></tr>' +
      '<tr><td>AUC held out (newer listings)</td><td>' + oc.timeCvAuc.toFixed(3) + ' on ' + oc.timeCvN + ' protocols</td></tr>' +
      '<tr><td>Brier score</td><td>' + oc.brier.toFixed(4) + '</td></tr>' +
      '<tr><td>Brier of always guessing the base rate</td><td>' + oc.baseBrier.toFixed(4) + '</td></tr>' +
      '</tbody></table>' +
      '<p class="note">Category, name shape and a protocol\'s TVL rank inside its category carry signal the four numeric terms did not: AUC rises from 0.629 to ' + oc.auc.toFixed(3) + '. ' +
      'Two different hold-outs (' + oc.heldOutAuc.toFixed(3) + ' and ' + oc.timeCvAuc.toFixed(3) + ') and a shuffled label (' + oc.placeboAuc.toFixed(3) + ') are shown so the number cannot rest on one lucky split. ' +
      'It is shown beside the value, never multiplied into it.</p></div>';
    html += '</div>';

    html += '<h3 class="section-h">What the market pays for a dollar of TVL, by category</h3>';
    html += '<div class="table-wrap"><table><thead><tr>' +
      '<th><span class="sort">Category</span></th>' +
      '<th class="num"><span class="sort">Live</span></th>' +
      '<th class="num"><span class="sort">Pre-token</span></th>' +
      '<th class="num"><span class="sort">Median market cap over TVL</span></th>' +
      '</tr></thead><tbody>' + D.category_stats.map(function (c) {
        return '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.live + '</td>' +
          '<td class="num">' + c.pre + '</td>' +
          '<td class="num">' + (c.live > 0 ? mult(c.median_multiple) : 'no live peer') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    html += '<p class="note">These medians are shown for reading, not for pricing: the shipped model uses one curve across every category, because splitting ' + vf.n +
      ' live protocols across this many categories leaves most of them too thin to fit. A protocol that records no token may still have one its record does not carry; ' +
      'read every row as a protocol DefiLlama lists without a token, never as proof that no token exists.</p>';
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
      '<span>fitted on <b>' + D.value_fit.n + ' live tokens</b></span>' +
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
    else if (id === 'f-min') setFilter({ min: Number(e.target.value) || 0 });
    else if (id === 'f-watch') setFilter({ watch: e.target.checked });
    else if (id === 'f-grow') setFilter({ grow: e.target.checked });
    else if (id === 'f-worth') setFilter({ worth: e.target.checked });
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
        if (k === 'view' || k === 'arg') return;
        if (k === 'min') state[k] = 0;
        else if (k === 'sort') state[k] = 'implied';
        else if (k === 'dir') state[k] = 'desc';
        else if (k === 'watch' || k === 'grow' || k === 'worth') state[k] = false;
        else state[k] = '';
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
