'use strict';
/**
 * 画像からの読み取りの検証。星取表の画像をその場で描いて(白地 / 黒地)、読み取り結果と突き合わせる。
 *   node tests/imageread.test.js
 */
const assert = require('assert');
const R = require('../js/imageread.js');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e.stack || e)); }
}

// ── 絵を描く道具(RGBA の配列に直接描く) ──
function canvas(W, H, color) {
  const data = new Uint8ClampedArray(W * H * 4);
  const img = { width: W, height: H, data };
  rect(img, 0, 0, W, H, color);
  return img;
}
function put(img, x, y, c) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const p = (y * img.width + x) * 4;
  img.data[p] = c[0]; img.data[p + 1] = c[1]; img.data[p + 2] = c[2]; img.data[p + 3] = 255;
}
function rect(img, x0, y0, x1, y1, c) {
  for (let y = Math.round(y0); y < Math.round(y1); y++) for (let x = Math.round(x0); x < Math.round(x1); x++) put(img, x, y, c);
}
// 中心 (cx,cy)・半径 r の丸。inner > 0 なら、内側をくり抜いた輪
function disc(img, cx, cy, r, c, inner) {
  for (let y = Math.floor(cy - r); y <= cy + r; y++) {
    for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= r && d >= (inner || 0)) put(img, x, y, c);
    }
  }
}
// 上向きの三角の輪郭(太さ t)
function triangle(img, cx, cy, r, c, t) {
  const pts = [[cx, cy - r], [cx - r * 1.1, cy + r * 0.9], [cx + r * 1.1, cy + r * 0.9]];
  const dist = (px, py, a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1];
    const k = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(px - a[0] - k * vx, py - a[1] - k * vy);
  };
  for (let y = Math.floor(cy - r - t); y <= cy + r + t; y++) {
    for (let x = Math.floor(cx - r * 1.2 - t); x <= cx + r * 1.2 + t; x++) {
      if (Math.min(dist(x, y, pts[0], pts[1]), dist(x, y, pts[1], pts[2]), dist(x, y, pts[2], pts[0])) <= t / 2) put(img, x, y, c);
    }
  }
}
// 日付のような2行の文字(小さな四角の並び)
function text(img, cx, cy, c) {
  for (const [dy, count] of [[-7, 4], [5, 3]]) {
    for (let k = 0; k < count; k++) {
      const x = cx - count * 4 + k * 8;
      rect(img, x, cy + dy - 4, x + 5, cy + dy + 4, c);
      rect(img, x + 1, cy + dy - 2, x + 4, cy + dy + 2, [255, 255, 255]);
    }
  }
}

// i < j の試合の結果を決める(0: 未実施 / 1: i の勝ち / 2: j の勝ち / 3: 引き分け)
const resultOf = (i, j) => (i * 7 + j * 3) % 4;
// 行 i の選手から見た、列 j のマスの中身
function viewOf(i, j) {
  const k = resultOf(Math.min(i, j), Math.max(i, j));
  if (k === 0) return 'none';
  if (k === 3) return 'draw';
  return (k === 1) === (i < j) ? 'win' : 'lose';
}
function expectedMatches(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const k = resultOf(i, j);
      if (k === 1 || k === 2) out.push({ i, j, type: 'win', winner: k === 1 ? i : j });
      if (k === 3) out.push({ i, j, type: 'draw' });
    }
  }
  return out;
}

// 白地に色つきの記号: ○ 勝ち / ● 負け / △ 引き分け / 日付の文字 = 未実施。override(i,j) でマスの中身を差し替えられる
function drawLight(n, override) {
  const cw = 66, ch = 48, x0 = 200, y0 = 90;
  const accent = [0, 105, 204], white = [255, 255, 255];
  const img = canvas(x0 + n * cw + 30, y0 + n * ch + 30, [48, 48, 56]);
  rect(img, 30, 20, x0 + n * cw, y0, accent);            // 上の見出し
  rect(img, 30, y0, x0, y0 + n * ch, accent);            // 左の名前と勝ち点
  rect(img, 40, y0 + 10, 150, y0 + 20, white);           // 見出しの中の白い文字
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = x0 + j * cw, y = y0 + i * ch, cx = x + cw / 2, cy = y + ch / 2;
      rect(img, x, y, x + cw, y + ch, [214, 223, 234]);                       // 罫線
      rect(img, x + 1, y + 1, x + cw, y + ch, i === j ? accent : white);
      if (i === j) { rect(img, cx - 7, cy - 1, cx + 7, cy + 1, white); continue; }
      const v = (override && override(i, j)) || viewOf(i, j);
      if (v === 'win') disc(img, cx, cy, 11, accent, 9);
      if (v === 'lose') disc(img, cx, cy, 11, accent);
      if (v === 'draw') triangle(img, cx, cy, 11, accent, 2.5);
      if (v === 'none') text(img, cx, cy, [60, 62, 70]);
    }
  }
  return { img, rect: { x0, y0, x1: x0 + n * cw, y1: y0 + n * ch } };
}

// 黒地に白の記号: ● 勝ち / ○ 負け / △ 引き分け / 空 = 未実施
function drawDark(n) {
  const cw = 80, ch = 52, x0 = 300, y0 = 140, gap = 4;
  const white = [255, 255, 255];
  const img = canvas(x0 + n * cw + 110, y0 + n * ch + 20, [70, 9, 6]);
  rect(img, x0, y0 - 40, x0 + n * cw, y0, [140, 8, 7]);                       // 上の見出し
  rect(img, x0 + n * cw + 4, y0 - 40, x0 + n * cw + 84, y0 + n * ch, [67, 69, 71]);   // 勝ち点の列
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = x0 + j * cw, y = y0 + i * ch, cx = x + cw / 2, cy = y + ch / 2;
      rect(img, x, y, x + cw, y + ch, [150, 20, 20]);                         // 罫線
      rect(img, x + gap / 2, y + gap / 2, x + cw - gap / 2, y + ch - gap / 2, i === j ? [62, 0, 0] : [12, 12, 8]);
      if (i === j) continue;
      put(img, x + 9, y + 30, [200, 200, 200]); put(img, x + 60, y + 12, [160, 160, 160]);   // 背景の星
      const v = viewOf(i, j);
      if (v === 'win') disc(img, cx, cy, 20, white);
      if (v === 'lose') disc(img, cx, cy, 20, white, 17.5);
      if (v === 'draw') triangle(img, cx, cy, 18, white, 3);
    }
  }
  return { img, rect: { x0, y0, x1: x0 + n * cw, y1: y0 + n * ch } };
}

const sorted = list => list.map(m => JSON.stringify(m)).sort();
const near = (a, b, tol) => Math.abs(a - b) <= tol;
function assertRect(got, want, tol) {
  for (const k of ['x0', 'y0', 'x1', 'y1']) assert.ok(near(got[k], want[k], tol), `${k}: ${got[k]} は ${want[k]} の近くのはず`);
}

test('白地のデザイン: 表の範囲を見つけ、○ を勝ち・● を負け・△ を引き分けと読む', () => {
  const { img, rect: want } = drawLight(8);
  const r = R.read(img, 8);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.bigger, false);
  assert.strictEqual(r.auto, true);
  assert.strictEqual(r.dark, false);
  assertRect(r.rect, want, 3);
  assert.deepStrictEqual(r.conflicts, []);
  assert.deepStrictEqual(sorted(r.matches), sorted(expectedMatches(8)));
});

test('黒地のデザイン: ● を勝ち・○ を負け・△ を引き分けと読む', () => {
  const { img, rect: want } = drawDark(9);
  const r = R.read(img, 9);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.dark, true);
  assertRect(r.rect, want, 4);
  assert.deepStrictEqual(r.conflicts, []);
  assert.deepStrictEqual(sorted(r.matches), sorted(expectedMatches(9)));
});

test('日付の文字だけのマスは未実施と読む', () => {
  const { img } = drawLight(8);
  const r = R.read(img, 8);
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) {
      if (i !== j) assert.strictEqual(r.cells[i][j], viewOf(i, j), `行${i} 列${j}`);
    }
  }
});

test('手で指定した範囲が少しずれていても、近くの枠に合わせて同じ結果になる', () => {
  for (const draw of [drawLight, drawDark]) {
    const { img, rect: want } = draw(8);
    const cw = (want.x1 - want.x0) / 8, ch = (want.y1 - want.y0) / 8;
    const hint = { x0: want.x0 - cw * 0.3, y0: want.y0 + ch * 0.3, x1: want.x1 + cw * 0.3, y1: want.y1 - ch * 0.3 };
    const r = R.read(img, 8, hint);
    assert.strictEqual(r.auto, false);
    assert.strictEqual(r.ok, true);
    assertRect(r.rect, want, 4);
    assert.deepStrictEqual(sorted(r.matches), sorted(expectedMatches(8)));
  }
});

test('A対B と B対A の読みが食い違う試合は、結果にせず conflicts に出す', () => {
  // (0,1) は引き分けの試合。両方の行を「勝ち」に描き換える
  assert.strictEqual(viewOf(0, 1), 'draw');
  const { img } = drawLight(8, (i, j) => (i === 0 && j === 1 ? 'win' : i === 1 && j === 0 ? 'win' : null));
  const r = R.read(img, 8);
  assert.deepStrictEqual(r.conflicts, [{ i: 0, j: 1, a: 'win', b: 'win' }]);
  assert.ok(!r.matches.some(m => m.i === 0 && m.j === 1));
  assert.strictEqual(r.matches.length, expectedMatches(8).length - 1);
});

test('片方だけ記号があるときも食い違いにする', () => {
  const { img } = drawLight(8, (i, j) => (i === 1 && j === 0 ? 'none' : null));
  const r = R.read(img, 8);
  assert.deepStrictEqual(r.conflicts, [{ i: 0, j: 1, a: 'draw', b: 'none' }]);
});

test('人数が画像と合わないときは、表の範囲として認めない', () => {
  const { img } = drawLight(8);
  // 画像のほうが多い: 表の一部(7×7)も星取表の形をしているので、続きがあることで見分ける
  const fewer = R.read(img, 7);
  assert.strictEqual(fewer.ok, false);
  assert.strictEqual(fewer.bigger, true);
  // 画像のほうが少ない
  const more = R.read(img, 9);
  assert.strictEqual(more.ok, false);
  assert.strictEqual(more.bigger, false);
});

test('星取表のない画像は、表の範囲として認めない', () => {
  const img = canvas(400, 300, [255, 255, 255]);
  rect(img, 50, 50, 200, 120, [0, 105, 204]);
  const r = R.read(img, 8);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.matches, []);
  const plain = R.read(canvas(300, 200, [90, 90, 90]), 6);
  assert.strictEqual(plain.ok, false);
  assert.strictEqual(plain.rect, null);
});

test('pairUp: 行と列の読みを突き合わせる', () => {
  const cells = [
    ['self', 'win', 'draw', 'none'],
    ['lose', 'self', 'lose', 'none'],
    ['draw', 'win', 'self', 'win'],
    ['none', 'none', 'win', 'self'],
  ];
  const r = R.pairUp(cells);
  assert.deepStrictEqual(r.matches, [
    { i: 0, j: 1, type: 'win', winner: 0 },
    { i: 0, j: 2, type: 'draw' },
    { i: 1, j: 2, type: 'win', winner: 2 },
  ]);
  assert.deepStrictEqual(r.conflicts, [{ i: 2, j: 3, a: 'win', b: 'win' }]);
});

test('入力の不備はエラーにする', () => {
  assert.throws(() => R.read(null, 8), /画像/);
  assert.throws(() => R.read(canvas(10, 10, [0, 0, 0]), 1), /2名以上/);
});

console.log(failed ? `\n${failed} 件失敗` : '\nすべて成功');
process.exit(failed ? 1 : 0);
