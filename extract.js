// PDF 1ページ分のテキスト・罫線から表（2次元配列）を組み立てる。
// ブラウザと Node（テスト用）の両方で動くよう、pdf.js の OPS だけ外から受け取る。

const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ---- 罫線（水平線・垂直線）を operator list から取り出す ----
export function extractLines(opList, OPS) {
  const H = [], V = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  let pending = [];
  const paintOps = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill,
    OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

  const addSeg = (x1, y1, x2, y2) => {
    const [a, b] = apply(ctm, x1, y1), [c, d] = apply(ctm, x2, y2);
    if (Math.abs(b - d) < 1.5 && Math.abs(a - c) > 4) H.push({ y: (b + d) / 2, x1: Math.min(a, c), x2: Math.max(a, c) });
    else if (Math.abs(a - c) < 1.5 && Math.abs(b - d) > 4) V.push({ x: (a + c) / 2, y1: Math.min(b, d), y2: Math.max(b, d) });
  };
  const addRect = (x, y, w, h) => {
    const p = [apply(ctm, x, y), apply(ctm, x + w, y + h)];
    const x0 = Math.min(p[0][0], p[1][0]), x1 = Math.max(p[0][0], p[1][0]);
    const y0 = Math.min(p[0][1], p[1][1]), y1 = Math.max(p[0][1], p[1][1]);
    const save = ctm; ctm = [1, 0, 0, 1, 0, 0];
    if (y1 - y0 <= 3) addSeg(x0, (y0 + y1) / 2, x1, (y0 + y1) / 2);
    else if (x1 - x0 <= 3) addSeg((x0 + x1) / 2, y0, (x0 + x1) / 2, y1);
    else { addSeg(x0, y0, x1, y0); addSeg(x0, y1, x1, y1); addSeg(x0, y0, x0, y1); addSeg(x1, y0, x1, y1); }
    ctm = save;
  };

  const { fnArray, argsArray } = opList;
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.constructPath) {
      const [ops, coords] = args;
      let k = 0, cx = 0, cy = 0, sx = 0, sy = 0;
      const segs = [];
      for (const op of ops) {
        if (op === OPS.rectangle) { segs.push(['r', coords[k], coords[k + 1], coords[k + 2], coords[k + 3]]); k += 4; }
        else if (op === OPS.moveTo) { cx = sx = coords[k]; cy = sy = coords[k + 1]; k += 2; }
        else if (op === OPS.lineTo) { const x = coords[k], y = coords[k + 1]; segs.push(['l', cx, cy, x, y]); cx = x; cy = y; k += 2; }
        else if (op === OPS.curveTo) { cx = coords[k + 4]; cy = coords[k + 5]; k += 6; }
        else if (op === OPS.curveTo2 || op === OPS.curveTo3) { cx = coords[k + 2]; cy = coords[k + 3]; k += 4; }
        else if (op === OPS.closePath) { segs.push(['l', cx, cy, sx, sy]); cx = sx; cy = sy; }
      }
      // 描画前の座標変換を保持しておく
      pending.push({ segs, ctm });
    } else if (paintOps.has(fn)) {
      const save = ctm;
      for (const p of pending) {
        ctm = p.ctm;
        for (const s of p.segs) s[0] === 'r' ? addRect(s[1], s[2], s[3], s[4]) : addSeg(s[1], s[2], s[3], s[4]);
      }
      ctm = save; pending = [];
    } else if (fn === OPS.endPath) pending = []; // クリップ用パスは無視
  }
  return { H, V };
}

// ---- 値の整形：数字っぽい文字列は数値に ----
export function toValue(s) {
  const t = s.trim();
  if (!t) return '';
  const m = t.replace(/[０-９．，－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .match(/^([△▲\-−]?)\s*[¥￥$]?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(円)?$/);
  if (!m) return t;
  const intPart = m[2].replace(/,/g, '');
  if (/^0\d/.test(intPart) && !m[3]) return t; // 先頭0付きのコード番号は文字のまま
  let v = Number(intPart + (m[3] || ''));
  if (m[1]) v = -v;
  return { v, fmt: m[3] ? '#,##0.' + '0'.repeat(m[3].length - 1) : '#,##0' };
}

// ---- 1ページ → 2次元配列 ----
export function buildTable(textItems, lines) {
  // 文字片を整形
  let items = textItems
    .filter((it) => it.str && it.str.trim() !== '')
    .map((it) => {
      const h = Math.hypot(it.transform[2], it.transform[3]) || it.height || 10;
      const x = it.transform[4], y = it.transform[5];
      return { str: it.str, x0: x, x1: x + (it.width || h * it.str.length), y, h, top: y + h * 0.8, bot: y - h * 0.2 };
    });
  if (!items.length) return { rows: [], mode: 'empty' };
  const mh = median(items.map((i) => i.h)) || 10;

  // 同じ行で隣接している文字片をつなげる（1文字ずつ分かれているPDF対策）
  items.sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const merged = [];
  for (const it of items) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(last.y - it.y) < mh * 0.3 && it.x0 - last.x1 < mh * 0.35 && it.x0 - last.x1 > -mh * 0.5) {
      last.str += (it.x0 - last.x1 > mh * 0.2 && /[\x21-\x7e]$/.test(last.str) ? ' ' : '') + it.str;
      last.x1 = Math.max(last.x1, it.x1); last.top = Math.max(last.top, it.top); last.bot = Math.min(last.bot, it.bot);
    } else merged.push({ ...it });
  }
  items = merged;

  // 罫線を整理（長さのある線だけ）
  const H = lines.H.filter((l) => l.x2 - l.x1 > mh * 1.5);
  const V = lines.V.filter((l) => l.y2 - l.y1 > mh * 0.8);
  const uniq = (arr, tol) => {
    const s = [...arr].sort((a, b) => a - b), out = [];
    for (const v of s) if (!out.length || v - out[out.length - 1] > tol) out.push(v);
    return out;
  };

  // 罫線で囲まれた文字があるか判定し、列境界を決める
  const covV = (l, it) => l.y1 <= (it.top + it.bot) / 2 + 1 && l.y2 >= (it.top + it.bot) / 2 - 1;
  const covH = (l, it) => l.x1 <= (it.x0 + it.x1) / 2 + 1 && l.x2 >= (it.x0 + it.x1) / 2 - 1;
  const inGrid = (it) =>
    V.some((l) => l.x <= it.x0 + 2 && covV(l, it)) && V.some((l) => l.x >= it.x1 - 2 && covV(l, it)) &&
    H.some((l) => l.y >= it.top - 2 && covH(l, it)) && H.some((l) => l.y <= it.bot + 2 && covH(l, it));
  const gridCount = items.filter(inGrid).length;
  const useGrid = uniq(V.map((l) => l.x), 3).length >= 3 && gridCount >= Math.max(3, items.length * 0.3);

  let colOf;
  if (useGrid) {
    const xs = uniq(V.map((l) => l.x), 3);
    colOf = (it) => Math.max(1, xs.filter((x) => x < it.x0 + 1).length) - 1; // 表の左外の文字は1列目に寄せる
  } else {
    // 罫線なし：複数セルある行の文字範囲を重ね合わせて列を推定
    const lineGroups = groupLines(items, mh);
    const spans = [];
    for (const g of lineGroups) if (g.length >= 2) for (const it of g) spans.push([it.x0, it.x1]);
    spans.sort((a, b) => a[0] - b[0]);
    const bands = [];
    for (const s of spans) {
      const b = bands[bands.length - 1];
      if (b && s[0] <= b[1] + mh * 0.3) b[1] = Math.max(b[1], s[1]); else bands.push([s[0], s[1]]);
    }
    colOf = (it) => {
      if (!bands.length) return 0;
      let best = 0, bestD = Infinity;
      bands.forEach((b, i) => {
        const d = it.x0 >= b[0] - 1 && it.x0 <= b[1] + 1 ? 0 : Math.min(Math.abs(it.x0 - b[0]), Math.abs(it.x0 - b[1]));
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    };
  }

  // 行を決める：罫線で上下を挟まれた文字は「その罫線の帯」で1行、それ以外は文字の行
  const rowsMap = new Map();
  const bandKey = (it) => {
    if (!useGrid) return null;
    const above = H.filter((l) => l.y >= it.top - 2 && covH(l, it)).map((l) => l.y);
    const below = H.filter((l) => l.y <= it.bot + 2 && covH(l, it)).map((l) => l.y);
    if (!above.length || !below.length) return null;
    return { top: Math.min(...above), bottom: Math.max(...below) };
  };
  const bands = [];
  const free = [];
  for (const it of items) {
    const b = bandKey(it);
    if (!b) { free.push(it); continue; }
    let band = bands.find((x) => Math.abs(x.top - b.top) < 2);
    if (!band) bands.push((band = { top: b.top, items: [] }));
    band.items.push(it);
  }
  const groups = []; // {y, items}
  for (const band of bands) {
    // 罫線のない明細（横線が無い表）は文字の行ごとに分ける
    const lg = groupLines(band.items, mh);
    const multiColLines = lg.filter((g) => new Set(g.map(colOf)).size >= 2).length;
    if (lg.length >= 2 && multiColLines >= 2) lg.forEach((g) => groups.push({ y: g[0].top, items: g }));
    else groups.push({ y: band.top, items: band.items });
  }
  for (const g of groupLines(free, mh)) groups.push({ y: Math.max(...g.map((i) => i.top)), items: g });
  groups.sort((a, b) => b.y - a.y);

  // 2次元配列に
  const rows = groups.map((g) => {
    const cells = [];
    const byCol = new Map();
    for (const it of g.items) {
      const c = colOf(it);
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c).push(it);
    }
    for (const [c, arr] of byCol) {
      arr.sort((a, b) => b.y - a.y || a.x0 - b.x0);
      let s = '', prev = null;
      for (const it of arr) {
        if (prev) s += Math.abs(prev.y - it.y) > mh * 0.5 ? '\n' : it.x0 - prev.x1 > mh * 0.3 ? ' ' : '';
        s += it.str; prev = it;
      }
      cells[c] = s.trim();
    }
    return cells;
  });

  // 空の列を詰める
  const ncol = Math.max(0, ...rows.map((r) => r.length));
  const keep = [];
  for (let c = 0; c < ncol; c++) if (rows.some((r) => r[c])) keep.push(c);
  const out = rows.map((r) => keep.map((c) => r[c] || ''));
  return { rows: out, mode: useGrid ? 'grid' : 'text' };
}

function groupLines(items, mh) {
  const s = [...items].sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const out = [];
  for (const it of s) {
    const g = out[out.length - 1];
    if (g && Math.abs(g.y - it.y) < mh * 0.5) g.items.push(it); else out.push({ y: it.y, items: [it] });
  }
  return out.map((g) => g.items.sort((a, b) => a.x0 - b.x0));
}

// pdf.js の page オブジェクトから直接
export async function extractPage(page, OPS) {
  const tc = await page.getTextContent();
  const ops = await page.getOperatorList();
  const lines = extractLines(ops, OPS);
  return buildTable(tc.items, lines);
}
