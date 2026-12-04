/**
 * 星取表の画像から、勝ち・負け・引き分けを読み取る(DOM 非依存。Node でも動く)
 *
 * 文字は読まない。参加者の人数 n だけを使い、並びは画像とリーグで同じとみなす。
 *  1. 表の範囲を探す: マスの地の色(白 / 黒)の画素が並ぶ範囲を候補にし、
 *     n×n に等分したとき「対角のマスだけ地の色でない」形にいちばん合う範囲を選ぶ。
 *  2. マスごとに記号を形で見分ける: 塗りつぶしの丸 / 輪 / 三角 / なし(日付などの文字は「なし」)。
 *  3. 白星・黒星に直す: 丸の内側が白ければ勝ち、そうでなければ負け。三角は引き分け。
 *  4. A対B と B対A の読みを突き合わせ、食い違う組は結果にしない。
 *
 * 対応しているデザイン:
 *  - 白地に濃い色の記号(○ 勝ち / ● 負け / △ 引き分け)
 *  - 黒地に白の記号(● 勝ち / ○ 負け / △ 引き分け)
 */
(function (root) {
  'use strict';

  const LIGHT_MIN = 225;    // 白地: RGB の最小がこれより大きい
  const DARK_MAX = 48;      // 黒地: RGB の最大がこれより小さい
  const INK_MAX = 215;      // 白地の記号: RGB の最小がこれより小さい(文字も入るが、形で落とす)
  const BRIGHT_MIN = 110;   // 黒地の記号: RGB の最小がこれより大きい
  const KEEP_SPANS = 40;    // 縦・横それぞれ、表の範囲の候補をいくつ残すか
  const GOOD_SCORE = 0.85;  // 表の範囲として認める、形の合い具合

  // mask[y*W+x] が 1 の画素の個数を、左上からの累積で持つ(矩形内の個数を4回の参照で出すため)
  function integral(mask, W, H) {
    const I = new Uint32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let line = 0;
      for (let x = 0; x < W; x++) {
        line += mask[y * W + x];
        I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + line;
      }
    }
    return I;
  }

  // 矩形 [x0,x1) × [y0,y1) の中の、mask が 1 の画素の割合
  function ratio(I, W, H, x0, y0, x1, y1) {
    x0 = Math.max(0, Math.min(W, Math.round(x0))); x1 = Math.max(0, Math.min(W, Math.round(x1)));
    y0 = Math.max(0, Math.min(H, Math.round(y0))); y1 = Math.max(0, Math.min(H, Math.round(y1)));
    const area = (x1 - x0) * (y1 - y0);
    if (area <= 0) return 0;
    const s = W + 1;
    return (I[y1 * s + x1] - I[y0 * s + x1] - I[y1 * s + x0] + I[y0 * s + x0]) / area;
  }

  // dark=false: 白地 / dark=true: 黒地。地の色の画素と、記号の色の画素をそれぞれ印にする
  function buildMasks(image, dark) {
    const { width: W, height: H, data } = image;
    const bg = new Uint8Array(W * H), ink = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (dark) {
        bg[i] = mx < DARK_MAX ? 1 : 0;
        ink[i] = mn > BRIGHT_MIN ? 1 : 0;
      } else {
        bg[i] = mn > LIGHT_MIN ? 1 : 0;
        ink[i] = mn < INK_MAX ? 1 : 0;
      }
    }
    return { W, H, dark, bg, ink, bgI: integral(bg, W, H) };
  }

  // ─────────────────────────────────────────────
  // 表の範囲を探す
  // ─────────────────────────────────────────────

  // 地の色の割合がしきい値を超える区間の、始まりと終わり
  function runsOf(vals, th) {
    const out = [];
    let start = -1;
    for (let i = 0; i <= vals.length; i++) {
      const on = i < vals.length && vals[i] > th;
      if (on && start < 0) start = i;
      if (!on && start >= 0) { out.push([start, i]); start = -1; }
    }
    return out;
  }

  // 1方向の候補: 区間の始まり〜終わりの組のうち、「中は地の色が多く、すぐ外は少ない」ものを上位だけ残す
  // near = [a, b] を渡すと、両端がそこから半マス以内の組だけにする(手で指定した範囲を、近くの枠に合わせるため)
  function spanCandidates(vals, n, near) {
    const top = Math.max(...vals);
    if (!(top > 0.05)) return [];
    const runs = runsOf(vals, top * 0.5);
    const pre = [0];
    for (const v of vals) pre.push(pre[pre.length - 1] + v);
    const mean = (a, b) => {
      a = Math.max(0, a); b = Math.min(vals.length, b);
      return b > a ? (pre[b] - pre[a]) / (b - a) : 0;
    };
    const cands = [];
    for (const [s] of runs) {
      for (const [, e] of runs) {
        if (e - s < n * 6) continue;
        if (near) {
          const tol = (near[1] - near[0]) / n / 2;
          if (Math.abs(s - near[0]) > tol || Math.abs(e - near[1]) > tol) continue;
        }
        const half = Math.round((e - s) / n / 2);
        // 長さを掛けて、表の一部だけの短い区間より、全体を覆う区間を優先する
        cands.push({ a: s, b: e, score: (mean(s, e) - (mean(s - half, s) + mean(e, e + half)) / 2) * (e - s) });
      }
    }
    return cands.sort((x, y) => y.score - x.score).slice(0, KEEP_SPANS);
  }

  // 左上が (x, y) のマスが、星取表のマスらしいか
  //  - 対角のマス: 地の色でない(塗りつぶし)
  //  - それ以外のマス: 四隅が地の色(記号は中央にあるので、隅には届かない)
  function cellFits(m, x, y, cw, ch, isDiag) {
    if (x < -1 || y < -1 || x + cw > m.W + 1 || y + ch > m.H + 1) return false;
    const R = (x0, y0, x1, y1) => ratio(m.bgI, m.W, m.H, x0, y0, x1, y1);
    const corners = (
      R(x + cw * 0.06, y + ch * 0.08, x + cw * 0.2, y + ch * 0.22) +
      R(x + cw * 0.8, y + ch * 0.08, x + cw * 0.94, y + ch * 0.22) +
      R(x + cw * 0.06, y + ch * 0.78, x + cw * 0.2, y + ch * 0.92) +
      R(x + cw * 0.8, y + ch * 0.78, x + cw * 0.94, y + ch * 0.92)) / 4;
    if (!isDiag) return corners > 0.8;
    return corners < 0.3 && R(x + cw * 0.3, y + ch * 0.3, x + cw * 0.7, y + ch * 0.7) < 0.4;
  }

  // 範囲を n×n に等分したとき、星取表の形にどれだけ合うか(0〜1)
  function gridScore(m, n, rect) {
    const cw = (rect.x1 - rect.x0) / n, ch = (rect.y1 - rect.y0) / n;
    let diag = 0, off = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (!cellFits(m, rect.x0 + j * cw, rect.y0 + i * ch, cw, ch, i === j)) continue;
        if (i === j) diag++; else off++;
      }
    }
    // 対角とそれ以外を半分ずつの重みにする(一面が地の色の場所を、マスの数の多さだけで高得点にしない)
    return (diag / n + off / (n * n - n)) / 2;
  }

  // 範囲のすぐ外に、もう1人ぶんの行と列が続いているか
  // (続いていれば、画像の表は n 人より多い。表の一部を表全体と取り違えている)
  function continues(m, n, rect) {
    const cw = (rect.x1 - rect.x0) / n, ch = (rect.y1 - rect.y0) / n;
    const fits = (i, j) => cellFits(m, rect.x0 + j * cw, rect.y0 + i * ch, cw, ch, i === j);
    return [n, -1].some(k => {   // 右下に続く / 左上に続く
      if (!fits(k, k)) return false;
      let off = 0;
      for (let t = 0; t < n; t++) off += fits(k, t) + fits(t, k);
      return off >= 2 * n * GOOD_SCORE;
    });
  }

  function detectIn(m, n, hint) {
    const col = new Array(m.W), row = new Array(m.H);
    for (let x = 0; x < m.W; x++) col[x] = ratio(m.bgI, m.W, m.H, x, 0, x + 1, m.H);
    for (let y = 0; y < m.H; y++) row[y] = ratio(m.bgI, m.W, m.H, 0, y, m.W, y + 1);
    let best = null;
    for (const cx of spanCandidates(col, n, hint && [hint.x0, hint.x1])) {
      for (const cy of spanCandidates(row, n, hint && [hint.y0, hint.y1])) {
        const rect = { x0: cx.a, y0: cy.a, x1: cx.b, y1: cy.b };
        const score = gridScore(m, n, rect);
        const area = (rect.x1 - rect.x0) * (rect.y1 - rect.y0);
        if (!best || score > best.score || (score === best.score && area > best.area)) best = { rect, score, area };
      }
    }
    return best;
  }

  // ─────────────────────────────────────────────
  // マスの記号を見分ける
  // ─────────────────────────────────────────────

  // しきい値以上が続くいちばん長い区間(星などの点々で範囲が広がらないように、連続した部分だけを記号とみなす)
  function longestRun(counts, th) {
    let best = null, start = -1;
    for (let i = 0; i <= counts.length; i++) {
      const on = i < counts.length && counts[i] >= th;
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        if (!best || i - start > best[1] - best[0]) best = [start, i];
        start = -1;
      }
    }
    return best;
  }

  /**
   * 1マスの記号: 'filled'(塗りつぶしの丸) / 'ring'(輪) / 'triangle' / 'none'(記号なし。文字だけのマスも含む)
   * 色では見分けない(JPEG は細い線の色がにじむので、記号の色と文字の色の差が当てにならない)。
   */
  function classifyCell(m, x0, y0, x1, y1) {
    const cw = x1 - x0, ch = y1 - y0;
    // 罫線を拾わないよう、少し内側だけを見る
    const ax = Math.round(x0 + cw * 0.06), bx = Math.round(x1 - cw * 0.06);
    const ay = Math.round(y0 + ch * 0.06), by = Math.round(y1 - ch * 0.06);
    const w = bx - ax, hgt = by - ay;
    if (w < 6 || hgt < 6) return 'none';
    const at = (x, y) => (x >= ax && x < bx && y >= ay && y < by ? m.ink[y * m.W + x] : 0);

    const colCount = new Array(w).fill(0), rowCount = new Array(hgt).fill(0);
    let total = 0;
    for (let y = ay; y < by; y++) {
      for (let x = ax; x < bx; x++) {
        if (m.ink[y * m.W + x]) { colCount[x - ax]++; rowCount[y - ay]++; total++; }
      }
    }
    if (total < w * hgt * 0.012) return 'none';

    const need = Math.max(2, Math.round(Math.min(w, hgt) * 0.04));
    const rx = longestRun(colCount, need), ry = longestRun(rowCount, need);
    if (!rx || !ry) return 'none';
    const sx0 = ax + rx[0], sx1 = ax + rx[1], sy0 = ay + ry[0], sy1 = ay + ry[1];
    const bw = sx1 - sx0, bh = sy1 - sy0;
    // 記号はマスの高さの3割以上あり、ほぼ正方形に収まる
    if (bh < ch * 0.3 || bw / bh < 0.6 || bw / bh > 1.7) return 'none';

    const cx = (sx0 + sx1 - 1) / 2, cy = (sy0 + sy1 - 1) / 2, rxh = bw / 2, ryh = bh / 2;

    // 内接する楕円の内側が、どれだけ記号の色で埋まっているか
    let inside = 0, insideInk = 0, core = 0, coreInk = 0;
    for (let y = sy0; y < sy1; y++) {
      for (let x = sx0; x < sx1; x++) {
        const d = ((x - cx) / rxh) ** 2 + ((y - cy) / ryh) ** 2;
        if (d <= 0.72) { inside++; insideInk += at(x, y); }
        if (d <= 0.12) { core++; coreInk += at(x, y); }
      }
    }
    if (inside && insideInk / inside > 0.85) return 'filled';
    if (core && coreInk / core > 0.25) return 'none';   // 中身が半端に埋まっている(文字など)

    // 行ごとの、記号の左端〜右端の幅(記号の幅に対する割合)
    const extent = (from, to) => {
      let sum = 0, cnt = 0;
      for (let y = Math.round(sy0 + bh * from); y < Math.round(sy0 + bh * to); y++) {
        let lo = -1, hi = -1;
        for (let x = sx0; x < sx1; x++) if (at(x, y)) { if (lo < 0) lo = x; hi = x; }
        sum += lo < 0 ? 0 : (hi - lo + 1) / bw; cnt++;
      }
      return cnt ? sum / cnt : 0;
    };
    // 上向きの三角: 上は細く、下は幅いっぱい
    if (extent(0.12, 0.3) < 0.55 && extent(0.8, 0.95) > 0.75) return 'triangle';

    // 輪: 中心からどの向きに進んでも、外周の近くで記号の色に当たる
    const DIRS = 24;
    let hit = 0;
    for (let k = 0; k < DIRS; k++) {
      const t = (k / DIRS) * Math.PI * 2, dx = Math.cos(t), dy = Math.sin(t);
      for (let f = 0.68; f <= 1.02; f += 0.04) {
        if (at(Math.round(cx + dx * rxh * f), Math.round(cy + dy * ryh * f))) { hit++; break; }
      }
    }
    return hit / DIRS >= 0.85 ? 'ring' : 'none';
  }

  // 白星・黒星に直す: 丸の内側が白ければ勝ち
  //  白地: 輪(内側は地の白) = 勝ち / 塗りつぶし(濃い色) = 負け
  //  黒地: 塗りつぶし(白) = 勝ち / 輪(内側は地の黒) = 負け
  function meaningOf(shape, dark) {
    if (shape === 'triangle') return 'draw';
    if (shape === 'filled') return dark ? 'win' : 'lose';
    if (shape === 'ring') return dark ? 'lose' : 'win';
    return 'none';
  }

  function readCells(m, n, rect) {
    const cw = (rect.x1 - rect.x0) / n, ch = (rect.y1 - rect.y0) / n;
    const cells = [];
    for (let i = 0; i < n; i++) {
      const line = [];
      for (let j = 0; j < n; j++) {
        if (i === j) { line.push('self'); continue; }
        const x = rect.x0 + j * cw, y = rect.y0 + i * ch;
        line.push(meaningOf(classifyCell(m, x, y, x + cw, y + ch), m.dark));
      }
      cells.push(line);
    }
    return cells;
  }

  // A対B と B対A の読みを突き合わせる
  function pairUp(cells) {
    const n = cells.length;
    const matches = [], conflicts = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = cells[i][j], b = cells[j][i];
        if (a === 'win' && b === 'lose') matches.push({ i, j, type: 'win', winner: i });
        else if (a === 'lose' && b === 'win') matches.push({ i, j, type: 'win', winner: j });
        else if (a === 'draw' && b === 'draw') matches.push({ i, j, type: 'draw' });
        else if (a !== 'none' || b !== 'none') conflicts.push({ i, j, a, b });
      }
    }
    return { matches, conflicts };
  }

  /**
   * image: { width, height, data } (RGBA。canvas の ImageData と同じ形)
   * n: 参加者の人数
   * hint: { x0, y0, x1, y1 } を渡すと、表の範囲を画像全体から探さず、その近くの枠に合わせて読む(手で範囲を指定したとき)
   * 戻り値: { ok, bigger, auto, dark, rect, score, cells, matches, conflicts }
   *   cells[i][j]: 行 i の選手から見た 'win' / 'lose' / 'draw' / 'none'(未実施) / 'self'
   *   matches: [{ i, j, type:'win', winner } | { i, j, type:'draw' }]   (i < j)
   *   conflicts: [{ i, j, a, b }]  A対B と B対A の読みが食い違う組
   *   ok: 表の範囲が星取表の形に合っている(false のときは範囲を指定し直してもらう)
   *   bigger: 画像の表のほうが n 人より多い(このとき ok は false)
   */
  function read(image, n, hint) {
    if (!image || !(image.width > 0) || !(image.height > 0)) throw new Error('画像を読み込めませんでした');
    if (!(n >= 2)) throw new Error('参加者が2名以上必要です');
    let best = null;
    for (const dark of [false, true]) {
      const m = buildMasks(image, dark);
      let found = detectIn(m, n, hint);
      if (hint) {
        // 近くに合う枠がなければ、指定された範囲をそのまま使う
        const asIs = gridScore(m, n, hint);
        if (!found || asIs > found.score) found = { rect: hint, score: asIs };
      }
      if (found && (!best || found.score > best.score)) best = { m, rect: found.rect, score: found.score };
    }
    if (!best) return { ok: false, bigger: false, auto: !hint, dark: false, rect: null, score: 0, cells: null, matches: [], conflicts: [] };
    const fits = best.score >= GOOD_SCORE;
    const bigger = fits && continues(best.m, n, best.rect);
    const cells = readCells(best.m, n, best.rect);
    return Object.assign(
      { ok: fits && !bigger, bigger, auto: !hint, dark: best.m.dark, rect: best.rect, score: best.score, cells },
      pairUp(cells));
  }

  const api = { read, pairUp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LeagueImageRead = api;
})(typeof self !== 'undefined' ? self : globalThis);
