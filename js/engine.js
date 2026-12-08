/**
 * リーグ戦シミュレーションの計算エンジン（DOM に依存しない）
 *
 * ブラウザ(メインスレッド)・Web Worker・Node.js のどれからでも読み込める。
 *
 * 順位の決め方:
 *   1. 勝ち点の多い順
 *   2. 同点者が複数いれば「同点者同士の対戦だけ」で勝ち点を再計算して分割
 *   3. 分割後に同点が残るグループには同じ処理を再帰的に適用
 *   4. それでも分割できない(三すくみなど)グループは「決定戦が必要」
 */
(function (root) {
  'use strict';

  // 勝ち点を整数で扱うための倍率（0.5点などの小数を浮動小数点誤差なしで比較するため）
  const SCALE = 1000;

  const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

  // ─────────────────────────────────────────────
  // 問題の組み立て（リーグ定義 → 計算用の配列）
  // ─────────────────────────────────────────────

  // 1試合の結果から [先に書いた側の点, 後の側の点] を返す。解釈できなければ null
  function matchPoints(outcome, result, idA, idB) {
    if (outcome.kind === 'shared') return [outcome.pts, outcome.pts];
    if (result.winner === idA) return [outcome.win, outcome.lose];
    if (result.winner === idB) return [outcome.lose, outcome.win];
    return null;
  }

  /**
   * league: { participants:[{id,name}], outcomes:[...], results:{ "idA|idB": {outcome, winner?} } }
   * 戻り値は structured clone で Worker に渡せるプレーンな形。
   */
  function compile(league) {
    const ps = league.participants;
    const n = ps.length;
    const outcomeById = new Map(league.outcomes.map(o => [o.id, o]));
    const basePts = new Float64Array(n);
    const h2h = new Float64Array(n * n); // h2h[i*n+j] = i が j との対戦で得た点（確定分）
    const pending = [];

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const r = league.results[pairKey(ps[i].id, ps[j].id)];
        const o = r && outcomeById.get(r.outcome);
        const mp = o && matchPoints(o, r, ps[i].id, ps[j].id);
        if (!mp) { pending.push({ i, j }); continue; }
        const a = Math.round(mp[0] * SCALE);
        const b = Math.round(mp[1] * SCALE);
        basePts[i] += a; basePts[j] += b;
        h2h[i * n + j] = a; h2h[j * n + i] = b;
      }
    }

    // 未実施試合1つあたりに取り得る結果（シミュレート対象にチェックが入った結果だけ）
    // winner: 'i'=先に書いた側の勝ち, 'j'=後の側の勝ち, null=双方同点
    const options = [];
    for (const o of league.outcomes) {
      if (!o.simulate) continue;
      if (o.kind === 'shared') {
        const p = Math.round(o.pts * SCALE);
        options.push({ outcome: o.id, winner: null, pi: p, pj: p });
      } else {
        const w = Math.round(o.win * SCALE), l = Math.round(o.lose * SCALE);
        options.push({ outcome: o.id, winner: 'i', pi: w, pj: l });
        options.push({ outcome: o.id, winner: 'j', pi: l, pj: w });
      }
    }

    return { n, names: ps.map(p => p.name), scale: SCALE, basePts, h2h, pending, options };
  }

  function countPatterns(problem) {
    const k = problem.pending.length;
    if (k === 0) return 1;
    return Math.pow(problem.options.length, k);
  }

  // ─────────────────────────────────────────────
  // 順位付け
  // ─────────────────────────────────────────────

  /**
   * pts / h2h を参照するだけの順位計算器。呼び出し側が pts と h2h を書き換えてから rank() を呼ぶ。
   * rank() 後、posStart[p] = 参加者 p の順位（同順位は先頭の順位）、
   *            posSize[p]  = p が属する「決着のつかない同順位グループ」の人数
   * 例: 3人が2位タイ → 3人とも posStart=2, posSize=3（2〜4位のどこに入るか未定）
   */
  function makeRanker(n, pts, h2h) {
    const order = new Int32Array(n);
    const posStart = new Int32Array(n);
    const posSize = new Int32Array(n);

    function assign(group, start) {
      const len = group.length;
      if (len === 1) { posStart[group[0]] = start; posSize[group[0]] = 1; return; }

      // グループ内の対戦だけで勝ち点を数え直す
      const sp = new Array(len);
      for (let x = 0; x < len; x++) {
        let t = 0;
        const a = group[x];
        for (let y = 0; y < len; y++) if (y !== x) t += h2h[a * n + group[y]];
        sp[x] = t;
      }
      const idx = group.map((_, x) => x).sort((x, y) => sp[y] - sp[x] || x - y);

      // 全員同じ → これ以上分けられない（三すくみ等）= 決定戦
      if (sp[idx[0]] === sp[idx[len - 1]]) {
        for (const a of group) { posStart[a] = start; posSize[a] = len; }
        return;
      }
      // 分けられた → 同じ値のクラスタごとに再帰
      let pos = start, s = 0;
      while (s < len) {
        let e = s + 1;
        while (e < len && sp[idx[e]] === sp[idx[s]]) e++;
        assign(idx.slice(s, e).map(x => group[x]), pos);
        pos += e - s;
        s = e;
      }
    }

    function rank() {
      // 挿入ソート(勝ち点降順・同点は参加者順)。n が小さいので十分速い
      for (let a = 0; a < n; a++) {
        const pv = pts[a];
        let b = a - 1;
        while (b >= 0 && pts[order[b]] < pv) { order[b + 1] = order[b]; b--; }
        order[b + 1] = a;
      }
      let s = 0;
      while (s < n) {
        const pv = pts[order[s]];
        let e = s + 1;
        while (e < n && pts[order[e]] === pv) e++;
        if (e - s === 1) {
          posStart[order[s]] = s + 1; posSize[order[s]] = 1;
        } else {
          const g = [];
          for (let x = s; x < e; x++) g.push(order[x]);
          assign(g, s + 1);
        }
        s = e;
      }
    }

    return { rank, posStart, posSize };
  }

  function createState(problem) {
    const pts = Float64Array.from(problem.basePts);
    const h2h = Float64Array.from(problem.h2h);
    return { pts, h2h, ranker: makeRanker(problem.n, pts, h2h) };
  }

  // 未実施試合 pend の全組み合わせを深さ優先で列挙する。
  // 各葉で onLeaf(code) を呼ぶ。code は結果番号を m 進数で並べた通し番号（昇順に呼ばれる）
  function enumerateAll(state, problem, pend, onLeaf) {
    const { pts, h2h } = state;
    const n = problem.n;
    const m = problem.options.length;
    const k = pend.length;
    const optPi = problem.options.map(o => o.pi);
    const optPj = problem.options.map(o => o.pj);
    const I = pend.map(p => p.i);
    const J = pend.map(p => p.j);

    function rec(d, code) {
      if (d === k) { onLeaf(code); return; }
      const i = I[d], j = J[d];
      const ij = i * n + j, ji = j * n + i;
      for (let o = 0; o < m; o++) {
        const a = optPi[o], b = optPj[o];
        pts[i] += a; pts[j] += b;
        h2h[ij] = a; h2h[ji] = b;
        rec(d + 1, code * m + o);
        pts[i] -= a; pts[j] -= b;
      }
    }
    rec(0, 0);
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ─────────────────────────────────────────────
  // 全体集計
  // ─────────────────────────────────────────────

  /**
   * opts: { lo, hi, mode:'exhaustive'|'sample', sampleN, seed }
   *   [lo, hi] が「狙う順位の範囲」（1位以内なら 1〜1、2位以内なら 1〜2、ちょうど2位なら 2〜2）
   *
   * 参加者 p の順位の幅 [s, e]（同点で決着しない場合は s〜s+人数-1）と比べて
   *   範囲に完全に収まる → certain（確定）
   *   一部だけ重なる     → playoff（決定戦が必要）
   *   重ならない         → 圏外
   */
  function run(problem, opts, onProgress) {
    const { n, pending, options } = problem;
    const k = pending.length, m = options.length;
    if (k > 0 && m === 0) throw new Error('未実施試合の予測に使う結果が選ばれていません');
    const { lo, hi } = opts;
    const total = countPatterns(problem);
    const sample = opts.mode === 'sample';
    const planned = sample ? opts.sampleN : total;

    const st = createState(problem);
    const { rank, posStart, posSize } = st.ranker;
    const hist = new Float64Array(n * (n + 1));
    const certain = new Float64Array(n);
    const playoff = new Float64Array(n);
    const ties = new Map();
    let processed = 0;
    // 終盤(全員の残り試合が少ない)だけ、全員分の「突破条件」も同じ列挙の中で集める
    const ov = !sample && k > 0 && maxLeft(problem) <= SUMMARY_MAX_LEFT ? createOverview(problem) : null;

    function leaf(code) {
      rank();
      let seen = 0;
      for (let p = 0; p < n; p++) {
        const s = posStart[p], e = s + posSize[p] - 1;
        hist[p * (n + 1) + s]++;
        if (s >= lo && e <= hi) {
          certain[p]++;
          if (ov) ov.add(p, code, true);
        } else if (e >= lo && s <= hi) {
          playoff[p]++;
          if (ov) ov.add(p, code, false);
          if (!(seen & (1 << s))) {
            seen |= 1 << s;
            let mask = 0;
            for (let q = 0; q < n; q++) if (posStart[q] === s) mask |= 1 << q;
            ties.set(mask, (ties.get(mask) || 0) + 1);
          }
        } else if (ov) {
          // 圏外になった理由も集める(突破条件に「勝ち点で届かない」などと添えるため)
          let why = WHY_HIGH;
          if (s > hi) {
            const pv = st.pts[p];
            let above = 0;
            for (let q = 0; q < n; q++) if (st.pts[q] > pv) above++;
            why = above >= hi ? WHY_PTS : WHY_TIE;
          }
          ov.miss(p, code, why);
        }
      }
      processed++;
      if (onProgress && (processed & 0xFFFF) === 0) onProgress(processed, planned);
    }

    if (sample) {
      const rng = mulberry32(opts.seed || 1);
      const { pts, h2h } = st;
      for (let s = 0; s < opts.sampleN; s++) {
        pts.set(problem.basePts);
        for (let d = 0; d < k; d++) {
          const o = options[Math.floor(rng() * m)];
          const { i, j } = pending[d];
          pts[i] += o.pi; pts[j] += o.pj;
          h2h[i * n + j] = o.pi; h2h[j * n + i] = o.pj;
        }
        leaf();
      }
    } else {
      enumerateAll(st, problem, pending, leaf);
    }

    return {
      mode: sample ? 'sample' : 'exhaustive',
      total, processed, lo, hi,
      hist, certain, playoff,
      ties: [...ties].map(([mask, count]) => ({ mask, count })),
      overview: ov ? ov.finish() : null,
    };
  }

  // ─────────────────────────────────────────────
  // 全員分の「突破条件」(終盤だけ)
  // ─────────────────────────────────────────────

  /**
   * 参加者ごとに、自分の残り試合の結果で場合分けして「確定 / 決定戦 / 他の試合しだい / 可能性なし」を集める。
   * run() の列挙の中から、入れるパターンでは add(p, code, isCertain)、圏外のパターンでは miss(p, code, 理由) を呼び、
   * 最後に finish() で次の形にまとめる。
   *
   * finish() の戻り値: 参加者ごとの配列
   *   status  'done'=どの結果でも確定 / 'none'=可能性なし / 'open'=まだ決まっていない
   *   own     自分の残り試合(pending の番号)
   *   level   まとめ方の粗さ。0=need まで書く / 1=need を省く / 2=見込みだけでまとめる(文の数を抑えるため)
   *   groups  同じ見込みになる「自分の結果」をまとめたもの。自分の勝ち点が多い順。前から順に読む
   *     cls     'C'=確定 / 'CP'=確定か決定戦 / 'P'=決定戦 / 'O'=他の試合しだい / 'X'=可能性なし
   *     result  'O' のとき入れた場合の中身: 'certain' / 'playoff' / 'both'(混ざる)
   *     need    'O' のとき、入れる全パターンに共通する他の試合の結果(長さ k。制約のない試合と自分の試合は null)。
   *             共通する結果が無いとき、OVERVIEW_MAX_NEED 試合を超えるときは null
   *     exact   need を満たせば必ず入れる(必要十分)なら true
   *     why     'X' のとき、入れない理由: 'pts'=勝ち点で届かない(自分より勝ち点の多い人が枠の数以上いる) /
   *             'tie'=勝ち点は並ぶが直接対決で下回る / 'either'=パターンによってどちらか /
   *             null=それ以外(ちょうど○位を狙っていて順位が上になりすぎる場合を含む)
   *     cases   このグループに入る自分の結果 [[結果番号]]
   *     cubes   cases を短く言い直したもの [[結果番号の配列 | null(どれでもよい)]]。
   *             前のグループで述べた結果を含んでもよい(「それ以外」の意味で読む)
   *     rest    cubes が「どの結果でも(= ここまでに述べた以外すべて)」なら true
   */
  function createOverview(problem) {
    const { n, pending, options } = problem;
    const k = pending.length, m = options.length;
    const full = (1 << m) - 1;
    const own = Array.from({ length: n }, () => []);
    pending.forEach((p, x) => { own[p.i].push(x); own[p.j].push(x); });
    const nCases = own.map(o => Math.pow(m, o.length));
    const certain = nCases.map(c => new Float64Array(c));
    const playoff = nCases.map(c => new Float64Array(c));
    const used = nCases.map(c => new Int32Array(c * k)); // used[p][場合*k + 試合] = 入れるパターンで出てきた結果の集合
    const why = nCases.map(c => new Uint8Array(c));      // why[p][場合] = 圏外のパターンで出てきた理由(WHY_*)の集合
    const cur = new Int32Array(k);
    let curCode = -1;

    // code のパターンが、p の「自分の結果」の何番目の場合に当たるか
    function caseOf(p, code) {
      if (code !== curCode) {
        let x = code;
        for (let d = k - 1; d >= 0; d--) { cur[d] = x % m; x = (x - cur[d]) / m; }
        curCode = code;
      }
      const o = own[p];
      let c = 0;
      for (let t = 0; t < o.length; t++) c = c * m + cur[o[t]];
      return c;
    }

    function miss(p, code, reason) { why[p][caseOf(p, code)] |= reason; }

    function add(p, code, isCertain) {
      const c = caseOf(p, code);
      if (isCertain) certain[p][c]++; else playoff[p][c]++;
      const u = used[p], base = c * k;
      for (let d = 0; d < k; d++) u[base + d] |= 1 << cur[d];
    }

    const bits = x => { let c = 0; while (x) { x &= x - 1; c++; } return c; };
    const valsOf = mask => { const v = []; for (let x = 0; x < m; x++) if ((mask >> x) & 1) v.push(x); return v; };

    function finishOne(p) {
      const o = own[p];
      const tail = Math.pow(m, k - o.length);
      const mine = new Set(o);
      const cases = [];
      for (let c = 0; c < nCases[p]; c++) {
        const digits = new Array(o.length);
        let x = c;
        for (let t = o.length - 1; t >= 0; t--) { digits[t] = x % m; x = (x - digits[t]) / m; }
        const cert = certain[p][c], play = playoff[p][c], any = cert + play;
        const cls = cert === tail ? 'C' : any === tail ? (cert ? 'CP' : 'P') : any === 0 ? 'X' : 'O';
        const it = {
          index: c, own: digits, cls, result: null, need: null, exact: false, why: why[p][c],
          pts: digits.reduce((s, v, t) => s + (pending[o[t]].i === p ? options[v].pi : options[v].pj), 0),
        };
        if (cls === 'O') {
          it.result = play === 0 ? 'certain' : cert === 0 ? 'playoff' : 'both';
          let prod = 1, count = 0;
          const need = new Array(k).fill(null);
          for (let d = 0; d < k; d++) {
            if (mine.has(d)) continue;
            const u = used[p][c * k + d];
            prod *= bits(u);
            if (u !== full) { need[d] = valsOf(u); count++; }
          }
          // 共通する結果が多すぎると1行で読めないので、そのときは「他の試合しだい」とだけ伝える
          if (count > 0 && count <= OVERVIEW_MAX_NEED) { it.need = need; it.exact = prod === any; }
        }
        it.key = [it.cls, it.result, it.exact, JSON.stringify(it.need)].join('|');
        cases.push(it);
      }
      const status = cases.every(c => c.cls === 'C') ? 'done' : cases.every(c => c.cls === 'X') ? 'none' : 'open';
      cases.sort((a, b) => b.pts - a.pts); // 安定ソートなので、同点は結果番号の順のまま

      // 自分の結果の組(キューブ)をすべて挙げておく。own は多くても2試合なので総当たりで足りる
      // cost は文にしたときの長さの目安。どれでもよい=0 / 結果1つ(「引き分け」)=1 / 複数(「負け以外」「勝ちか引き分け」)=2以上
      const cubes = [];
      const costOf = mask => { const b = bits(mask); return mask === full ? 0 : b === 1 ? 1 : b === m - 1 ? 2 : b; };
      const build = (t, masks, list) => {
        if (t === o.length) {
          cubes.push({ masks: masks.slice(), list: list.slice(), cost: masks.reduce((c, mask) => c + costOf(mask), 0) });
          return;
        }
        for (let mask = 1; mask <= full; mask++) {
          const next = [];
          for (const base of list) for (const v of valsOf(mask)) next.push(base * m + v);
          masks.push(mask);
          build(t + 1, masks, next);
          masks.pop();
        }
      };
      build(0, [], [0]);

      // level 0: 共通する結果(need)まで同じものをまとめる / 1: need を捨ててまとめる / 2: 見込み(cls)だけでまとめる
      const groupsAt = level => {
        const groups = [];
        for (const c of cases) {
          const key = level === 0 ? c.key : level === 1 ? c.cls + '|' + c.result : c.cls;
          let g = groups.find(x => x.key === key);
          if (!g) {
            groups.push(g = {
              key, cls: c.cls, result: c.result,
              need: level === 0 ? c.need : null, exact: level === 0 && c.exact, why: 0, items: [],
            });
          }
          if (g.result !== c.result) g.result = 'both';
          g.why |= c.why;
          g.items.push(c);
        }
        const allowed = new Set(); // ここまでのグループで述べた結果(含めてもよい)
        return groups.map(g => {
          const todo = new Set(g.items.map(c => c.index));
          for (const c of todo) allowed.add(c);
          const picked = [];
          while (todo.size) {
            // 一度に多くの場合を言える組を選ぶ。同じなら短く書ける組にする。
            // 前のグループで述べた結果を含めてよいのは短くなるときだけ(「勝ちで確定」の次は「負け以外」ではなく「引き分け」)
            let best = null, bestGain = 0, bestCost = 0, bestSize = 0;
            for (const cube of cubes) {
              if (!cube.list.every(c => allowed.has(c))) continue;
              const gain = cube.list.reduce((s, c) => s + (todo.has(c) ? 1 : 0), 0);
              if (gain === 0 || gain < bestGain) continue;
              if (gain > bestGain || cube.cost < bestCost || (cube.cost === bestCost && cube.list.length > bestSize)) {
                best = cube; bestGain = gain; bestCost = cube.cost; bestSize = cube.list.length;
              }
            }
            picked.push(best.masks.map(mask => (mask === full ? null : valsOf(mask))));
            for (const c of best.list) todo.delete(c);
          }
          return {
            cls: g.cls, result: g.result, need: g.need, exact: g.exact,
            why: g.cls === 'X' ? WHY_NAME[g.why] || null : null,
            cases: g.items.map(c => c.own),
            cubes: picked,
            rest: picked.length === 1 && picked[0].every(c => c === null),
          };
        });
      };

      // 文が多すぎると1行で読めないので、OVERVIEW_MAX_GROUPS に収まるまで粗くまとめ直す
      let level = 0, groups = groupsAt(0);
      while (groups.length > OVERVIEW_MAX_GROUPS && level < 2) groups = groupsAt(++level);
      return { status, own: o, level, groups };
    }

    return { add, miss, finish: () => own.map((_, p) => finishOne(p)) };
  }

  // ─────────────────────────────────────────────
  // 特定の参加者が条件を満たす結果パターンの一覧（圧縮表示用）
  // ─────────────────────────────────────────────

  /**
   * 結果番号の通し番号(code)の昇順リストを、ひと塊の条件(キューブ)に圧縮する。
   * 各変数(=1試合)について「この試合は A or B ならどちらでもよい」という選択肢の集合を持つ。
   * 同じ後続を持つ枝を束ねる(MDD を作って経路を列挙する)ので、行同士は重ならず、
   * 行の count を合計すると元のパターン数に一致する。
   */
  function buildCubes(codes, k, m, maxRows) {
    if (!codes.length) return { rows: [], truncated: false };
    const res = walkCubes(buildMdd(codes, k, m), k, m, maxRows);
    res.rows.sort((a, b) => b.count - a.count);
    return res;
  }

  // 昇順の code の集合を MDD(同じ後続を持つ枝を束ねた決定グラフ)にする。ノード 0=偽(該当なし), 1=真(全部満たす)
  function buildMdd(codes, k, m) {
    const pw = new Array(k);
    if (k > 0) pw[k - 1] = 1;
    for (let L = k - 2; L >= 0; L--) pw[L] = pw[L + 1] * m;
    const digit = (c, L) => Math.floor(c / pw[L]) % m;

    const level = [k, k];
    const kids = [null, null];
    const unique = new Map();

    function build(L, lo, hi) {
      if (L === k) return 1;
      const children = new Array(m).fill(0);
      let s = lo;
      while (s < hi) {
        const d = digit(codes[s], L);
        let e = s + 1;
        while (e < hi && digit(codes[e], L) === d) e++;
        children[d] = build(L + 1, s, e);
        s = e;
      }
      const first = children[0];
      if (children.every(c => c === first)) return first; // この試合はどの結果でも同じ → 条件から外す
      const key = L + ':' + children.join(',');
      let id = unique.get(key);
      if (id === undefined) {
        id = level.length;
        level.push(L); kids.push(children);
        unique.set(key, id);
      }
      return id;
    }

    const root = codes.length ? build(0, 0, codes.length) : 0;
    return { root, level, kids };
  }

  // MDD の「真」に着く経路を、互いに重ならない条件(キューブ)として列挙する
  function walkCubes(mdd, k, m, maxRows) {
    const { root, level, kids } = mdd;
    const rows = [];
    let truncated = false;
    const cells = new Array(k).fill(null);

    function walk(id, L, mult) {
      if (rows.length >= maxRows) { truncated = true; return; }
      if (id === 1) {
        for (let l = L; l < k; l++) cells[l] = null;
        rows.push({ cells: cells.slice(), count: mult * Math.pow(m, k - L) });
        return;
      }
      const nl = level[id];
      const skip = Math.pow(m, nl - L);
      const groups = new Map(); // 子ノード → その子に進む結果番号の集合
      kids[id].forEach((c, v) => {
        if (c === 0) return;
        if (!groups.has(c)) groups.set(c, []);
        groups.get(c).push(v);
      });
      for (const [c, vals] of groups) {
        for (let l = L; l < nl; l++) cells[l] = null;
        cells[nl] = vals;
        walk(c, nl + 1, mult * skip * vals.length);
        if (truncated) return;
      }
      cells[nl] = null;
    }
    if (root !== 0) walk(root, 0, 1);
    return { rows, truncated };
  }

  // ─────────────────────────────────────────────
  // 条件のまとめ（終盤用）
  // ─────────────────────────────────────────────

  // 圏外になった理由(ビットの集合で持つ)
  const WHY_PTS = 1;    // 自分より勝ち点の多い人が、枠の数以上いる
  const WHY_TIE = 2;    // 勝ち点は枠に届くが、同点どうしの直接対決で下回る
  const WHY_HIGH = 4;   // 順位が上になりすぎる(「ちょうど○位」を狙うときだけ)
  const WHY_NAME = { [WHY_PTS]: 'pts', [WHY_TIE]: 'tie', [WHY_PTS | WHY_TIE]: 'either' };

  const SUMMARY_MAX_LEFT = 2;      // 全員の残り試合がこれ以下のときだけ、まとめを作る
  const OVERVIEW_MAX_NEED = 3;     // 突破条件の1行に書く「他の試合の結果」は、この試合数まで
  const OVERVIEW_MAX_GROUPS = 4;   // 突破条件の1行に並べる文は、この数まで(超えたら粗くまとめ直す)
  const MINIMIZE_MAX_CUBES = 500;  // これより細かく割れる集合は、短く言い直せないので諦める

  /**
   * codes(昇順)が表す集合を、できるだけ少なく短い条件の「いずれか」で言い直す。
   * buildCubes は行同士が重ならないように割るが、ここでは重なりを許すので、
   * 「この試合はどちらでもよい」を条件ごとに最大まで広げられる(行数も1行の長さも減る)。
   *   1. 重ならない条件から始めて、試合を1つずつ「どの結果でもよい」に広げる(集合からはみ出さない範囲で)
   *   2. 他の条件の組み合わせで言い尽くされている条件を取り除く
   * 戻り値: { list:[cells], more } (list は広い条件から maxTerms 件、more は残りの件数)
   *         条件が多すぎて扱えないときは { list:null, more:0 }
   */
  function minimize(codes, k, m, maxTerms) {
    const mdd = buildMdd(codes, k, m);
    const base = walkCubes(mdd, k, m, MINIMIZE_MAX_CUBES);
    if (base.truncated) return { list: null, more: 0 };
    const { root, level, kids } = mdd;
    const full = (1 << m) - 1;
    const bits = x => { let c = 0; while (x) { x &= x - 1; c++; } return c; };

    // cube(試合ごとの「取り得る結果」のビット集合)が、集合に完全に含まれるか
    function inside(cube) {
      const memo = new Map();
      const go = id => {
        if (id < 2) return id === 1;
        let r = memo.get(id);
        if (r !== undefined) return r;
        r = true;
        const mask = cube[level[id]], ch = kids[id];
        for (let v = 0; v < m && r; v++) if (((mask >> v) & 1) && !go(ch[v])) r = false;
        memo.set(id, r);
        return r;
      };
      return go(root);
    }

    function expand(start, order) {
      const c = start.slice();
      for (const L of order) {
        if (c[L] === full) continue;
        const keep = c[L];
        c[L] = full;
        if (inside(c)) continue;
        c[L] = keep;
        if (bits(keep) >= m - 1) continue;
        for (let v = 0; v < m; v++) {
          if ((c[L] >> v) & 1) continue;
          c[L] |= 1 << v;
          if (!inside(c)) c[L] &= ~(1 << v);
        }
      }
      return c;
    }

    const within = (a, b) => a.every((x, L) => (x & b[L]) === x);
    const sizeOf = c => c.reduce((s, x) => s * bits(x), 1);
    const lits = c => c.reduce((s, x) => s + (x === full ? 0 : 1), 0);

    const fwd = Array.from({ length: k }, (_, L) => L);
    const rev = fwd.slice().reverse();
    let primes = [];
    base.rows.sort((a, b) => b.count - a.count);
    for (const row of base.rows) {
      const cube = row.cells.map(c => (c ? c.reduce((s, v) => s | (1 << v), 0) : full));
      if (primes.some(p => within(cube, p))) continue;
      const a = expand(cube, fwd), b = expand(cube, rev);
      primes.push(sizeOf(b) > sizeOf(a) ? b : a);
    }

    // cube が list の条件の合わせ技で言い尽くされているか(分割して確かめる)。
    // 手間がかかりすぎたら「いない」扱いにする(条件が余分に残るだけで、内容は正しいまま)
    let budget = 2000000;
    function covered(cube, list) {
      budget -= list.length;
      if (budget < 0) return false;
      const rel = [];
      for (const o of list) {
        let hit = true, all = true;
        for (let L = 0; L < k && hit; L++) {
          const x = o[L] & cube[L];
          if (!x) hit = false;
          else if (x !== cube[L]) all = false;
        }
        if (!hit) continue;
        if (all) return true;
        rel.push(o);
      }
      if (!rel.length) return false;
      let L = 0;
      while ((rel[0][L] & cube[L]) === cube[L]) L++;
      const a = cube.slice(), b = cube.slice();
      a[L] = cube[L] & rel[0][L];
      b[L] = cube[L] & ~rel[0][L];
      return covered(a, rel) && covered(b, rel);
    }

    const size = primes.map(sizeOf);
    const alive = primes.map(() => true);
    const bySmall = primes.map((_, i) => i).sort((x, y) => size[x] - size[y]);
    for (const i of bySmall) {
      alive[i] = false;
      if (!covered(primes[i], primes.filter((_, j) => alive[j]))) alive[i] = true;
    }
    primes = primes.filter((_, i) => alive[i]);
    primes.sort((a, b) => sizeOf(b) - sizeOf(a) || lits(a) - lits(b));

    const toCells = c => c.map(x => {
      if (x === full) return null;
      const vals = [];
      for (let v = 0; v < m; v++) if ((x >> v) & 1) vals.push(v);
      return vals;
    });
    return { list: primes.slice(0, maxTerms).map(toCells), more: Math.max(0, primes.length - maxTerms) };
  }

  /**
   * 終盤向けの「条件のまとめ」。focus 自身の残り試合の結果ごとに場合分けして、
   * それぞれ「他の試合がどうなれば確定 / 決定戦か」を短い条件で言い直す。
   * pend は focus の試合が先頭に並んでいること(code の上位の桁が focus の試合になる)。
   *
   * 戻り値:
   *   own       focus の残り試合数
   *   tail      場合分け1つあたりのパターン数(= 他の試合の結果の組み合わせ数)
   *   need      条件を満たす(決定戦を含む)全パターンに共通する結果。cells と同じ形。無ければ null
   *   needExact need を満たせば必ず条件を満たす(= 必要十分)なら true
   *   cases     [{ own:[結果番号], best, win, certain, playoff, certainTerms, playoffTerms }]
   *             best = focus にとって勝ち点が最大の結果, win = その全部が focus の勝ち
   *             *Terms = { list:[cells], more } / 言い直す必要がない(0件か全件)ときは null
   */
  function summarize(problem, pend, focus, certainCodes, playCodes, maxTerms) {
    const { options } = problem;
    const k = pend.length, m = options.length;
    let own = 0;
    while (own < k && (pend[own].i === focus || pend[own].j === focus)) own++;
    const rest = k - own;
    const tail = Math.pow(m, rest);
    const full = (1 << m) - 1;

    // 条件を満たす全パターンで、試合ごとに出てくる結果の集合
    const used = new Array(k).fill(0);
    for (const list of [certainCodes, playCodes]) {
      for (const code of list) {
        let x = code;
        for (let L = k - 1; L >= 0; L--) { used[L] |= 1 << (x % m); x = Math.floor(x / m); }
      }
    }
    const bits = x => { let c = 0; while (x) { x &= x - 1; c++; } return c; };
    const anyNeed = used.some(u => u !== full);
    const need = anyNeed ? used.map(u => {
      if (u === full) return null;
      const vals = [];
      for (let v = 0; v < m; v++) if ((u >> v) & 1) vals.push(v);
      return vals;
    }) : null;
    const inCount = certainCodes.length + playCodes.length;
    const needExact = anyNeed && inCount === used.reduce((s, u) => s * bits(u), 1);

    const gain = (d, v) => (pend[d].i === focus ? options[v].pi : options[v].pj);
    const isWin = (d, v) => options[v].winner === (pend[d].i === focus ? 'i' : 'j');
    const bestOf = [];
    for (let d = 0; d < own; d++) {
      let b = 0;
      for (let v = 1; v < m; v++) if (gain(d, v) > gain(d, b)) b = v;
      bestOf.push(b);
    }

    const lower = (arr, x) => {
      let lo = 0, hi = arr.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const pad = new Array(own).fill(null);
    const termsOf = (codes, from) => {
      if (!codes.length || codes.length === tail) return null;
      const r = minimize(codes.map(c => c - from), rest, m, maxTerms);
      return { list: r.list && r.list.map(cells => pad.concat(cells)), more: r.more };
    };

    const cases = [];
    const nCases = Math.pow(m, own);
    for (let oc = 0; oc < nCases; oc++) {
      const digits = new Array(own);
      let x = oc;
      for (let d = own - 1; d >= 0; d--) { digits[d] = x % m; x = Math.floor(x / m); }
      const from = oc * tail, to = from + tail;
      const cs = certainCodes.slice(lower(certainCodes, from), lower(certainCodes, to));
      const ps = playCodes.slice(lower(playCodes, from), lower(playCodes, to));
      cases.push({
        own: digits,
        pts: digits.reduce((s, v, d) => s + gain(d, v), 0),
        best: digits.every((v, d) => v === bestOf[d]),
        win: digits.every((v, d) => isWin(d, v)),
        certain: cs.length, playoff: ps.length,
        certainTerms: termsOf(cs, from), playoffTerms: termsOf(ps, from),
      });
    }
    cases.sort((a, b) => b.pts - a.pts); // 安定ソートなので、同点は結果番号の順のまま

    return { own, tail, need, needExact, cases };
  }

  /**
   * focus 番の参加者について、[lo,hi] に「確定で入る」パターンと「決定戦になる」パターンを集めて圧縮する。
   * focus 自身の試合を先頭に並べ替えて列挙するので、条件が読みやすくなる。
   * 全員の残り試合が SUMMARY_MAX_LEFT 以下(終盤)なら、条件を短く言い直した summary も付ける(それ以外は null)。
   * maxLeft は、残り試合がいちばん多い参加者の残り試合数。
   * opts: { focus, lo, hi, cap, maxRows, maxTerms }
   */
  function detail(problem, opts) {
    const { n, pending, options } = problem;
    const { focus, lo, hi } = opts;
    const cap = opts.cap || 3000000;
    const maxRows = opts.maxRows || 10000;
    const k = pending.length, m = options.length;
    if (k > 0 && m === 0) throw new Error('未実施試合の予測に使う結果が選ばれていません');

    const order = [];
    pending.forEach((p, x) => { if (p.i === focus || p.j === focus) order.push(x); });
    pending.forEach((p, x) => { if (p.i !== focus && p.j !== focus) order.push(x); });
    const pend = order.map(x => pending[x]);

    const st = createState(problem);
    const { rank, posStart, posSize } = st.ranker;
    const certainCodes = [];
    const playMap = new Map(); // 同順位グループ(mask) → code[]
    const left = maxLeft(problem);
    const wantSummary = left <= SUMMARY_MAX_LEFT;
    const playCodes = [];      // 決定戦になる code すべて(まとめ用。相手を区別しない)
    let stored = 0;
    let overflow = false;
    const STOP = {};

    function leaf(code) {
      rank();
      const s = posStart[focus], e = s + posSize[focus] - 1;
      if (s >= lo && e <= hi) {
        certainCodes.push(code);
      } else if (e >= lo && s <= hi) {
        let mask = 0;
        for (let q = 0; q < n; q++) if (posStart[q] === s) mask |= 1 << q;
        let list = playMap.get(mask);
        if (!list) playMap.set(mask, list = []);
        list.push(code);
        if (wantSummary) playCodes.push(code);
      } else {
        return;
      }
      if (++stored >= cap) { overflow = true; throw STOP; }
    }

    try {
      enumerateAll(st, problem, pend, leaf);
    } catch (err) {
      if (err !== STOP) throw err;
    }

    // 行数は全体で maxRows まで（確定の条件を優先し、残りを件数の多い決定戦グループから割り当てる）
    let budget = maxRows;
    const certain = Object.assign({ count: certainCodes.length }, buildCubes(certainCodes, k, m, budget));
    budget -= certain.rows.length;
    const playoffs = [...playMap]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([mask, codes]) => {
        const cubes = budget > 0 ? buildCubes(codes, k, m, budget) : { rows: [], truncated: true };
        budget -= cubes.rows.length;
        return Object.assign({ mask, count: codes.length }, cubes);
      });

    const summary = wantSummary && !overflow
      ? summarize(problem, pend, focus, certainCodes, playCodes, opts.maxTerms || 5) : null;

    return { focus, lo, hi, order, k, m, overflow, certain, playoffs, maxLeft: left, summary };
  }

  // 残り試合がいちばん多い参加者の、残り試合数
  function maxLeft(problem) {
    const left = new Array(problem.n).fill(0);
    for (const p of problem.pending) { left[p.i]++; left[p.j]++; }
    return left.reduce((a, b) => Math.max(a, b), 0);
  }

  const api = { SCALE, SUMMARY_MAX_LEFT, OVERVIEW_MAX_NEED, pairKey, compile, countPatterns, run, detail, buildCubes, minimize, maxLeft, makeRanker };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LeagueEngine = api;
})(typeof self !== 'undefined' ? self : globalThis);
