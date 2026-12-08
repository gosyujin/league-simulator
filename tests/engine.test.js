'use strict';
/**
 * エンジンの検証。
 *   node tests/engine.test.js
 * _example/ に league.js とサンプルがあれば、元のCLIの出力(順位分布・決定戦の件数)と突き合わせる。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const E = require('../js/engine.js');
const M = require('../js/model.js');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e)); }
}

const exampleDir = path.join(__dirname, '..', '_example');

function problemOf(league) { return E.compile(league); }

// ── 手計算できる小さなケース ──
function league(names, matches, outcomesOverride) {
  const raw = {
    name: 't', participants: names, outcomes: outcomesOverride || M.defaultOutcomes(),
    matches, target: { mode: 'within', n: 1 },
  };
  return M.deserializeLeague(raw);
}

test('三すくみは決定戦になる', () => {
  // A>B, B>C, C>A の3人総当たり(完了)。全員1勝1敗で直接対決でも分けられない
  const lg = league(['A', 'B', 'C'], [
    { a: 'A', b: 'B', outcome: 'win', winner: 'A' },
    { a: 'B', b: 'C', outcome: 'win', winner: 'B' },
    { a: 'A', b: 'C', outcome: 'win', winner: 'C' },
  ]);
  const r = E.run(problemOf(lg), { mode: 'exhaustive', lo: 1, hi: 1 });
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(Array.from(r.certain), [0, 0, 0]);
  assert.deepStrictEqual(Array.from(r.playoff), [1, 1, 1]);
});

test('同点でも直接対決で順位が決まる', () => {
  // A,B,C: A>B, A>C, B>C は A2勝/B1勝/C0勝で同点にならないので、ここは4人で作る
  // A,B が同点(勝ち点4)になるよう D を絡める: A>B, A>C, A<D / B>C, B>D / C>D
  //  A: B,C に勝ち D に負け = 4点, B: C,D に勝ち A に負け = 4点, C: D に勝ち = 2点, D: A に勝ち = 2点
  const lg = league(['A', 'B', 'C', 'D'], [
    { a: 'A', b: 'B', outcome: 'win', winner: 'A' },
    { a: 'A', b: 'C', outcome: 'win', winner: 'A' },
    { a: 'A', b: 'D', outcome: 'win', winner: 'D' },
    { a: 'B', b: 'C', outcome: 'win', winner: 'B' },
    { a: 'B', b: 'D', outcome: 'win', winner: 'B' },
    { a: 'C', b: 'D', outcome: 'win', winner: 'C' },
  ]);
  const r = E.run(problemOf(lg), { mode: 'exhaustive', lo: 1, hi: 1 });
  assert.strictEqual(r.certain[0], 1, 'A が直接対決で B に勝って1位');
  assert.strictEqual(r.certain[1], 0);
});

test('未実施の組み合わせ数は 結果数^試合数', () => {
  const lg = league(['A', 'B', 'C', 'D'], []);
  assert.strictEqual(E.countPatterns(problemOf(lg)), Math.pow(2, 6));
  const lg2 = M.deserializeLeague(Object.assign(M.serializeLeague(lg), {
    outcomes: M.defaultOutcomes().map(o => Object.assign(o, { simulate: (o.id === 'win' || o.id === 'draw') })),
  }));
  assert.strictEqual(E.countPatterns(problemOf(lg2)), Math.pow(3, 6));
});

test('圧縮した条件の件数合計が元の件数と一致する', () => {
  const lg = league(['A', 'B', 'C', 'D', 'E'], [
    { a: 'A', b: 'B', outcome: 'win', winner: 'A' },
  ], M.defaultOutcomes().map(o => Object.assign(o, { simulate: (o.id === 'win' || o.id === 'draw') })));
  const p = problemOf(lg);
  const stats = E.run(p, { mode: 'exhaustive', lo: 1, hi: 2 });
  for (let focus = 0; focus < p.n; focus++) {
    const d = E.detail(p, { focus, lo: 1, hi: 2 });
    assert.strictEqual(d.certain.rows.reduce((s, r) => s + r.count, 0), stats.certain[focus], 'certain ' + focus);
    assert.strictEqual(d.certain.count, stats.certain[focus]);
    const playSum = d.playoffs.reduce((s, g) => s + g.rows.reduce((t, r) => t + r.count, 0), 0);
    assert.strictEqual(playSum, stats.playoff[focus], 'playoff ' + focus);
  }
});

test('0.5点などの小数点でも同点判定がずれない', () => {
  const outs = M.defaultOutcomes();
  outs[0].win = 0.7; outs[0].lose = 0.1;
  const lg = league(['A', 'B', 'C'], [
    { a: 'A', b: 'B', outcome: 'win', winner: 'A' },
    { a: 'B', b: 'C', outcome: 'win', winner: 'B' },
    { a: 'A', b: 'C', outcome: 'win', winner: 'C' },
  ], outs);
  const r = E.run(problemOf(lg), { mode: 'exhaustive', lo: 1, hi: 1 });
  assert.deepStrictEqual(Array.from(r.playoff), [1, 1, 1]);
});

test('保存形式の往復で内容が変わらない', () => {
  const lg = league(['A', 'B', 'C'], [{ a: 'A', b: 'B', outcome: 'draw' }]);
  const once = M.serializeLeague(lg);
  const twice = M.serializeLeague(M.deserializeLeague(once));
  assert.deepStrictEqual(twice, once);
});

test('不正なインポートは分かりやすいエラーになる', () => {
  assert.throws(() => M.parseImport('participants: A B\nscoring: win=2 loss=0\nA > C'), /不明な参加者名/);
  assert.throws(() => M.parseImport('{'), /JSON/);
});

// ── 条件のまとめ(終盤) ──

// cells(試合ごとの「取り得る結果」。null はどれでもよい)に当てはまる code をすべて返す
function codesOf(cells, m) {
  let list = [0];
  for (const c of cells) {
    const vals = c || Array.from({ length: m }, (_, v) => v);
    list = list.flatMap(code => vals.map(v => code * m + v));
  }
  return list;
}

test('まとめ: 3人総当たり・全員残り2戦の場合分けが手計算と合う', () => {
  // A の試合を先に並べると、未実施は A-B, A-C, B-C。1位を狙う
  //  2勝: 1位確定 / 1勝1敗: 自分に勝った相手が B-C も勝てば脱落、負ければ三すくみで決定戦 / 2敗: 脱落
  const p = problemOf(league(['A', 'B', 'C'], []));
  const s = E.detail(p, { focus: 0, lo: 1, hi: 1 }).summary;
  assert.strictEqual(s.own, 2);
  assert.strictEqual(s.tail, 2);
  assert.strictEqual(s.need, null, 'どの試合も、勝っても負けても可能性が残る');
  assert.deepStrictEqual(s.cases.map(c => [c.own, c.best, c.certain, c.playoff]), [
    [[0, 0], true, 2, 0],    // B にも C にも勝ち
    [[0, 1], false, 0, 1],   // B に勝ち、C に負け
    [[1, 0], false, 0, 1],   // B に負け、C に勝ち
    [[1, 1], false, 0, 0],
  ]);
  assert.strictEqual(s.cases[0].win, true);
  assert.strictEqual(s.cases[0].certainTerms, null, '全パターンで確定するので条件は不要');
  // B に勝ち C に負けたら、B が C に勝つ(B-C は B が先 = 結果0)ときだけ決定戦
  assert.deepStrictEqual(s.cases[1].playoffTerms, { list: [[null, null, [0]]], more: 0 });
  assert.deepStrictEqual(s.cases[2].playoffTerms, { list: [[null, null, [1]]], more: 0 });
});

test('まとめ: 勝利が必須のときは need に出る', () => {
  // B>C は消化済み。A が1位になるには B に勝つのが必須(負けると B が勝ち点4で届かない)
  const p = problemOf(league(['A', 'B', 'C'], [{ a: 'B', b: 'C', outcome: 'win', winner: 'B' }]));
  const d = E.detail(p, { focus: 0, lo: 1, hi: 1 });
  assert.deepStrictEqual(d.order.map(x => [p.pending[x].i, p.pending[x].j]), [[0, 1], [0, 2]]);
  const s = d.summary;
  assert.deepStrictEqual(s.need, [[0], null]);
  assert.strictEqual(s.needExact, true, 'B に勝てば、確定か決定戦のどちらかには必ずなる');
  assert.deepStrictEqual(s.cases.map(c => [c.certain, c.playoff]), [[1, 0], [0, 1], [0, 0], [0, 0]]);
});

test('まとめ: 言い直した条件は、元のパターンと過不足なく一致する', () => {
  // 6人総当たりの最後の2節(全員残り2戦)。未実施6試合
  const names = 'ABCDEF'.split('');
  const left = new Set(['A|B', 'C|D', 'E|F', 'A|C', 'B|E', 'D|F']);
  const matches = [];
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
    if (left.has(names[i] + '|' + names[j])) continue;
    matches.push({ a: names[i], b: names[j], outcome: 'win', winner: (i * 7 + j * 3) % 5 < 3 ? names[i] : names[j] });
  }
  for (const outs of [M.defaultOutcomes(), M.defaultOutcomes().map(o => Object.assign(o, { simulate: o.id === 'win' || o.id === 'draw' }))]) {
    const p = problemOf(league(names, matches, outs));
    assert.strictEqual(E.maxLeft(p), 2);
    const m = p.options.length;
    for (const [lo, hi] of [[1, 1], [1, 2], [1, 3], [2, 2]]) {
      for (let focus = 0; focus < p.n; focus++) {
        const d = E.detail(p, { focus, lo, hi, maxTerms: Infinity });
        const s = d.summary;
        const certain = new Set(d.certain.rows.flatMap(r => codesOf(r.cells, m)));
        const playoff = new Set(d.playoffs.flatMap(g => g.rows.flatMap(r => codesOf(r.cells, m))));
        assert.strictEqual(certain.size, d.certain.count);
        assert.strictEqual(s.cases.length, Math.pow(m, s.own));
        assert.strictEqual(s.cases.reduce((t, c) => t + c.certain, 0), certain.size);
        assert.strictEqual(s.cases.reduce((t, c) => t + c.playoff, 0), playoff.size);

        for (const c of s.cases) {
          const prefix = c.own.map(v => [v]);
          const check = (terms, count, set, what) => {
            if (!terms) { assert.ok(count === 0 || count === s.tail, what + ': 条件なしは0件か全件のときだけ'); return; }
            assert.ok(terms.list, what + ': 終盤の規模なら必ず言い直せる');
            const got = new Set();
            for (const cells of terms.list) {
              assert.ok(cells.slice(0, s.own).every(x => x === null), '自分の試合は場合分けの側に出す');
              for (const code of codesOf(prefix.concat(cells.slice(s.own)), m)) {
                assert.ok(set.has(code), what + ': 条件が元のパターンからはみ出している');
                got.add(code);
              }
            }
            assert.strictEqual(got.size, count, what + ': 条件が元のパターンを言い尽くしていない');
          };
          check(c.certainTerms, c.certain, certain, `確定 focus=${focus} ${lo}-${hi}`);
          check(c.playoffTerms, c.playoff, playoff, `決定戦 focus=${focus} ${lo}-${hi}`);
        }

        // need は、条件を満たす全パターンに共通する結果
        if (s.need) {
          const inNeed = new Set(codesOf(s.need, m));
          for (const code of [...certain, ...playoff]) assert.ok(inNeed.has(code), 'need から外れたパターンがある');
          assert.strictEqual(s.needExact, inNeed.size === certain.size + playoff.size);
        }
      }
    }
  }
});

test('まとめ: 重なりを許すと、重ならない行より短くまとまる', () => {
  // 「0番の試合が結果0」または「1番の試合が結果0」= 3通り。重ならない行では2行目が (結果1, 結果0) になる
  const r = E.minimize([0, 1, 2], 2, 2, 10);
  assert.deepStrictEqual(r, { list: [[[0], null], [null, [0]]], more: 0 });
  assert.deepStrictEqual(E.buildCubes([0, 1, 2], 2, 2, 10).rows.map(x => x.cells), [[[0], null], [[1], [0]]]);
});

test('まとめ: 序盤(誰かの残り試合が3戦以上)では作らない', () => {
  const p = problemOf(league(['A', 'B', 'C', 'D'], []));
  assert.strictEqual(E.maxLeft(p), 3);
  assert.strictEqual(E.detail(p, { focus: 0, lo: 1, hi: 2 }).summary, null);
});

// ── 全員分の突破条件(終盤だけ) ──
test('突破条件: 3人総当たり・全員残り2戦のグループ分けが手計算と合う', () => {
  // 未実施は A-B(0), A-C(1), B-C(2)。1位を狙う A:
  //  2勝: 確定 / B に勝ち C に負け: B が C に勝てば三すくみで決定戦 / B に負け C に勝ち: C が B に勝てば決定戦 / 2敗: 終わり
  const p = problemOf(league(['A', 'B', 'C'], []));
  const ov = E.run(p, { mode: 'exhaustive', lo: 1, hi: 1 }).overview;
  assert.strictEqual(ov.length, 3);
  assert.strictEqual(ov[0].status, 'open');
  assert.deepStrictEqual(ov[0].own, [0, 1]);
  assert.deepStrictEqual(ov[0].groups, [
    { cls: 'C', result: null, need: null, exact: false, why: null, cases: [[0, 0]], cubes: [[[0], [0]]], rest: false },
    // 2勝は前のグループで述べたので「B に勝ち」だけで足りる
    { cls: 'O', result: 'playoff', need: [null, null, [0]], exact: true, why: null, cases: [[0, 1]], cubes: [[[0], null]], rest: false },
    { cls: 'O', result: 'playoff', need: [null, null, [1]], exact: true, why: null, cases: [[1, 0]], cubes: [[null, [0]]], rest: false },
    // 2敗だと勝ち点0。B と C は A から勝ち点を取っているので、勝ち点で届かない
    { cls: 'X', result: null, need: null, exact: false, why: 'pts', cases: [[1, 1]], cubes: [[null, null]], rest: true },
  ]);
});

test('突破条件: 決まっている選手は done / none になる', () => {
  // A は2勝で全日程終了、B-C だけ未実施。1位は A で確定、B と C は届かない
  const p = problemOf(league(['A', 'B', 'C'], [
    { a: 'A', b: 'B', outcome: 'win', winner: 'A' },
    { a: 'A', b: 'C', outcome: 'win', winner: 'A' },
  ]));
  const ov = E.run(p, { mode: 'exhaustive', lo: 1, hi: 1 }).overview;
  assert.deepStrictEqual(ov.map(x => x.status), ['done', 'none', 'none']);
  assert.deepStrictEqual(ov[0].own, []);
  assert.deepStrictEqual(ov[0].groups.map(g => [g.cls, g.rest]), [['C', true]]);
});

test('突破条件: 全員分の集計が、1人ずつ調べた条件(detail)と一致する', () => {
  const names = 'ABCDEF'.split('');
  const left = new Set(['A|B', 'C|D', 'E|F', 'A|C', 'B|E', 'D|F']);
  const matches = [];
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) {
    if (left.has(names[i] + '|' + names[j])) continue;
    matches.push({ a: names[i], b: names[j], outcome: 'win', winner: (i * 7 + j * 3) % 5 < 3 ? names[i] : names[j] });
  }
  const same = (a, b) => a.length === b.length && a.every((v, x) => v === b[x]);
  const inCube = (cube, own) => cube.every((c, t) => c === null || c.includes(own[t]));
  let openGroups = 0, needShown = 0;
  const levels = new Set();
  for (const outs of [M.defaultOutcomes(), M.defaultOutcomes().map(o => Object.assign(o, { simulate: o.id === 'win' || o.id === 'draw' }))]) {
    const p = problemOf(league(names, matches, outs));
    const m = p.options.length, k = p.pending.length;
    for (const [lo, hi] of [[1, 1], [1, 2], [1, 3], [2, 2]]) {
      const r = E.run(p, { mode: 'exhaustive', lo, hi });
      for (let focus = 0; focus < p.n; focus++) {
        const pl = r.overview[focus];
        const d = E.detail(p, { focus, lo, hi });
        const s = d.summary;
        assert.deepStrictEqual(pl.own, d.order.slice(0, s.own), '自分の試合は pending の順');
        const any = r.certain[focus] + r.playoff[focus];
        assert.strictEqual(pl.status, r.certain[focus] === r.total ? 'done' : any === 0 ? 'none' : 'open');
        assert.strictEqual(pl.groups.reduce((t, g) => t + g.cases.length, 0), s.cases.length, 'グループは場合分けを過不足なく分ける');

        const inCodes = d.certain.rows.concat(d.playoffs.flatMap(g => g.rows)).flatMap(row => codesOf(row.cells, m));
        const digitsOf = code => { const out = new Array(k); let x = code; for (let v = k - 1; v >= 0; v--) { out[v] = x % m; x = Math.floor(x / m); } return out; };
        const said = [];   // ここまでのグループで述べた自分の結果
        for (const g of pl.groups) {
          for (const own of g.cases) {
            const c = s.cases.find(x => same(x.own, own));
            const tot = c.certain + c.playoff;
            const cls = c.certain === s.tail ? 'C' : tot === s.tail ? (c.certain ? 'CP' : 'P') : tot === 0 ? 'X' : 'O';
            assert.strictEqual(g.cls, cls, `focus=${focus} ${lo}-${hi} own=${own}`);
            if (cls !== 'O') continue;
            const result = c.playoff === 0 ? 'certain' : c.certain === 0 ? 'playoff' : 'both';
            // level 2 は見込みだけでまとめるので、中身が混ざったグループは 'both' になる
            assert.ok(g.result === result || (pl.level === 2 && g.result === 'both'));
            // need は、この場合に入れる全パターンに共通する結果で、それより狭くも広くもない
            const mine = inCodes.map(digitsOf).filter(dg => same(dg.slice(0, s.own), own));
            assert.strictEqual(mine.length, tot);
            let prod = 1, count = 0;
            const need = new Array(k).fill(null);
            for (let v = s.own; v < k; v++) {
              const seen = [...new Set(mine.map(dg => dg[v]))].sort((a, b) => a - b);
              prod *= seen.length;
              if (seen.length < m) { need[d.order[v]] = seen; count++; }
            }
            // 共通する結果が多すぎるときは、1行に書けないので出さない
            const shown = pl.level === 0 && count > 0 && count <= E.OVERVIEW_MAX_NEED;
            assert.deepStrictEqual(g.need, shown ? need : null);
            assert.strictEqual(g.exact, shown && prod === tot);
            if (shown) needShown++;
          }
          if (g.cls === 'O') openGroups++;
          // cubes は、このグループの結果を言い尽くし、後ろのグループの結果にははみ出さない
          said.push(...g.cases);
          for (const own of g.cases) assert.ok(g.cubes.some(cube => inCube(cube, own)), '言い直しから漏れた結果がある');
          for (const c of s.cases) {
            if (g.cubes.some(cube => inCube(cube, c.own))) assert.ok(said.some(own => same(own, c.own)), '後ろのグループの結果を含んでいる');
          }
          assert.strictEqual(g.rest, g.cubes.length === 1 && g.cubes[0].every(c => c === null));
        }
        // 文が多すぎるときだけ、粗くまとめ直す
        assert.ok(pl.groups.length <= 4 || pl.level === 2);
        levels.add(pl.level);
      }
    }
  }
  console.log(`     他力のグループ ${openGroups} / need あり ${needShown} / level ${[...levels].sort().join(',')}`);
  assert.ok(openGroups > 20 && needShown > 5, '他の試合しだいのグループを十分に検証できている');
  assert.ok(levels.has(0) && levels.has(1), 'まとめ直しのあり・なしの両方を検証できている');
});

test('突破条件: 入れない理由(勝ち点で届かない / 直接対決で下回る)が付く', () => {
  const win = (a, b) => ({ a, b, outcome: 'win', winner: a });
  const whyOf = pl => pl.groups.filter(g => g.cls === 'X').map(g => g.why);

  // 上位4人(A〜D)が勝ち点8で並び、最終戦が A-D / B-C の直接対決。2位以内は勝った2人で、負けた2人は勝ち点で届かない
  const four = problemOf(league(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], [
    win('A', 'B'), win('B', 'D'), win('D', 'C'), win('C', 'A'),
    win('E', 'G'), win('G', 'F'), win('F', 'H'), win('H', 'E'),
    win('E', 'A'), win('A', 'F'), win('A', 'G'), win('A', 'H'),
    win('B', 'E'), win('F', 'B'), win('B', 'G'), win('B', 'H'),
    win('C', 'E'), win('C', 'F'), win('G', 'C'), win('C', 'H'),
    win('D', 'E'), win('D', 'F'), win('D', 'G'), win('H', 'D'),
  ]));
  const ov4 = E.run(four, { mode: 'exhaustive', lo: 1, hi: 2 }).overview;
  for (let p = 0; p < 4; p++) {
    assert.strictEqual(ov4[p].groups[0].cls, 'C', '勝てば確定');
    assert.strictEqual(ov4[p].groups[0].why, null, '入れるグループには理由を付けない');
    assert.deepStrictEqual(whyOf(ov4[p]), ['pts'], '負けたら勝ち点で届かない');
  }

  // A=4, B=2 で A-B だけ未実施。A は負けると B と勝ち点4で並び、直接対決で下回る。B は勝てなければ勝ち点で届かない
  const two = problemOf(league(['A', 'B', 'C', 'D'], [
    win('A', 'C'), win('A', 'D'), win('B', 'C'), win('D', 'B'), win('C', 'D'),
  ]));
  const ov1 = E.run(two, { mode: 'exhaustive', lo: 1, hi: 1 }).overview;
  assert.deepStrictEqual(whyOf(ov1[0]), ['tie']);
  assert.deepStrictEqual(whyOf(ov1[1]), ['pts']);

  // ちょうど2位を狙うとき、A は勝つと1位になって外れる。順位が上すぎる場合は理由を付けない
  const ov2 = E.run(two, { mode: 'exhaustive', lo: 2, hi: 2 }).overview;
  assert.deepStrictEqual(whyOf(ov2[0]), [null]);
});

test('突破条件: 前に述べた結果は、短くなるときだけ含める(「勝ち」の次は「負け以外」ではなく「引き分け」)', () => {
  // 引き分けも予測に含める。A=4, B=2, C=2, D=2 で A-B だけ未実施。B の残り1試合の結果で場合分けする
  const win = (a, b) => ({ a, b, outcome: 'win', winner: a });
  const outcomes = M.defaultOutcomes().map(o => (o.id === 'draw' ? Object.assign({}, o, { simulate: true }) : o));
  const p = problemOf(league(['A', 'B', 'C', 'D'],
    [win('A', 'C'), win('A', 'D'), win('B', 'C'), win('D', 'B'), win('C', 'D')], outcomes));
  assert.deepStrictEqual(p.options.map(o => o.winner), ['i', 'j', null]);
  const W_B = 1, DRAW = 2;   // 結果番号: B の勝ち / 引き分け(0 は A の勝ち)
  const shape = pl => pl.groups.map(g => [g.cls, g.cubes, g.rest]);

  // 2位以内: 勝ち(A4 B4)=確定 / 引き分け(A5 B3)=確定 / 負け(B・C・D が2点の三すくみ)=決定戦
  const within = E.run(p, { mode: 'exhaustive', lo: 1, hi: 2 }).overview;
  assert.deepStrictEqual(shape(within[1]), [
    ['C', [[[W_B, DRAW]]], false],   // 同じ見込みの結果は「負け以外」とまとめる
    ['P', [[null]], true],
  ]);

  // ちょうど2位: 勝ち(直接対決で A を上回り1位)=外れる / 引き分け=2位で確定 / 負け=決定戦
  const exact = E.run(p, { mode: 'exhaustive', lo: 2, hi: 2 }).overview;
  assert.deepStrictEqual(shape(exact[1]), [
    ['X', [[[W_B]]], false],
    ['C', [[[DRAW]]], false],        // 勝ちは述べ済みだが「負け以外」にはせず「引き分け」と書く
    ['P', [[null]], true],
  ]);
});

test('突破条件: 序盤とランダム抽出では作らない', () => {
  const early = problemOf(league(['A', 'B', 'C', 'D'], []));
  assert.strictEqual(E.run(early, { mode: 'exhaustive', lo: 1, hi: 2 }).overview, null);
  const late = problemOf(league(['A', 'B', 'C'], []));
  assert.strictEqual(E.run(late, { mode: 'sample', sampleN: 100, seed: 1, lo: 1, hi: 1 }).overview, null);
});

// ── 元のCLI(league.js)との突き合わせ ──
function parseCliDistribution(out, n) {
  const hist = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^(\d+)位\s+(\d[\d\s]*)$/);
    if (m && m[2].trim().split(/\s+/).length === n) hist[+m[1]] = m[2].trim().split(/\s+/).map(Number);
  }
  return hist;
}

for (const block of ['2026-block-a', '2026-block-b']) {
  const txt = path.join(exampleDir, block + '.txt');
  if (!fs.existsSync(txt) || !fs.existsSync(path.join(exampleDir, 'league.js'))) continue;

  for (const top of [1, 2, 3]) {
    test(`CLIと一致: ${block} ${top}位以内`, () => {
      const out = execFileSync('node', [path.join(exampleDir, 'league.js'), txt, '--achieve-top', String(top), '--no-star-table'], { encoding: 'utf8' });
      const lg = M.parseImport(fs.readFileSync(txt, 'utf8'), block + '.txt')[0];
      const p = problemOf(lg);
      const r = E.run(p, { mode: 'exhaustive', lo: 1, hi: top });

      const cliHist = parseCliDistribution(out, p.n);
      assert.ok(Object.keys(cliHist).length === p.n, 'CLI出力の順位分布を読み取れない');
      for (let rank = 1; rank <= p.n; rank++) {
        const mine = Array.from({ length: p.n }, (_, q) => r.hist[q * (p.n + 1) + rank]);
        assert.deepStrictEqual(mine, cliHist[rank], `${rank}位の分布`);
      }
      const total = +out.match(/全結果パターン総数: ([\d,]+)通り/)[1].replace(/,/g, '');
      assert.strictEqual(r.total, total);

      // 決定戦が必要なパターン数: CLIは「top位を含む同着グループがあるパターン数」。
      // これは「ちょうどtop位」の判定と同じ。「top位以内」では、同着グループが範囲内に収まる
      // (例: 1〜2位が同着で2位以内を狙う)場合は両者通過なので決定戦にしない(CLIより厳密)。
      const cliTie = +out.match(/決定戦が必要なパターン数: ([\d,]+)/)[1].replace(/,/g, '');
      const exact = E.run(p, { mode: 'exhaustive', lo: top, hi: top });
      assert.strictEqual(exact.ties.reduce((s, t) => s + t.count, 0), cliTie, '決定戦パターン数');
      const within = r.ties.reduce((s, t) => s + t.count, 0);
      assert.ok(within <= cliTie, '以内の決定戦はCLI以下');
    });
  }
}

// ── 速度の目安 ──
test('性能: 10人・未実施12試合・3結果(531,441通り)', () => {
  const names = 'ABCDEFGHIJ'.split('');
  const matches = [];
  let skip = 0;
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    if (skip++ < 12) continue;
    matches.push({ a: names[i], b: names[j], outcome: 'win', winner: (i + j) % 2 ? names[i] : names[j] });
  }
  const lg = league(names, matches, M.defaultOutcomes().map(o => Object.assign(o, { simulate: (o.id === 'win' || o.id === 'draw') })));
  const p = problemOf(lg);
  assert.strictEqual(E.countPatterns(p), 531441);
  const t0 = Date.now();
  const r = E.run(p, { mode: 'exhaustive', lo: 1, hi: 2 });
  const ms = Date.now() - t0;
  console.log(`     ${r.processed.toLocaleString()}通りを ${ms}ms`);
  assert.strictEqual(r.processed, 531441);
  const t1 = Date.now();
  const d = E.detail(p, { focus: 0, lo: 1, hi: 2 });
  console.log(`     detail: 確定 ${d.certain.count}通り → ${d.certain.rows.length}行 (${Date.now() - t1}ms)`);
});

if (failed) { console.log(`\n${failed} 件失敗`); process.exit(1); }
console.log('\nすべて成功');
