import * as pdfjsLib from './lib/pdf.min.mjs';
import { extractPage, toValue } from './extract.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', location.href).href;
const abs = (p) => new URL(p, location.href).href;
const PDF_OPTS = { cMapUrl: abs('./lib/cmaps/'), cMapPacked: true, standardFontDataUrl: abs('./lib/standard_fonts/') };

const drop = document.getElementById('drop');
const input = document.getElementById('fileInput');
const list = document.getElementById('list');

drop.addEventListener('click', () => input.click());
input.addEventListener('change', () => { handle([...input.files]); input.value = ''; });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handle([...e.dataTransfer.files]); });

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function handle(files) {
  for (const f of files) {
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { addCard(f.name).msg.innerHTML = '<span class="err">PDFではないファイルです。</span>'; continue; }
    convert(f);
  }
}

function addCard(name) {
  const el = document.createElement('div');
  el.className = 'file';
  el.innerHTML = `<div class="head"><div class="name">📄 ${esc(name)}</div><button class="btn" disabled>変換中…</button></div><div class="msg"></div>`;
  list.prepend(el);
  return { el, btn: el.querySelector('button'), msg: el.querySelector('.msg') };
}

async function convert(file) {
  const card = addCard(file.name);
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    let doc;
    try { doc = await pdfjsLib.getDocument({ data, ...PDF_OPTS }).promise; }
    catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('パスワード付きのPDFです。パスワードを外してから入れてください。');
      throw new Error('PDFを開けませんでした（壊れているか、PDFではない可能性）。');
    }
    const pages = [];
    const imageOnly = [];
    for (let p = 1; p <= doc.numPages; p++) {
      card.msg.textContent = `読み取り中… ${p} / ${doc.numPages} ページ`;
      const r = await extractPage(await doc.getPage(p), pdfjsLib.OPS);
      if (r.mode === 'empty') imageOnly.push(p);
      pages.push(r.rows);
    }
    const msgs = [`${doc.numPages}ページ読み取り完了。`];
    if (imageOnly.length === doc.numPages) {
      card.msg.innerHTML = '<span class="err">文字が入っていないPDF（スキャン・画像）のため変換できません。</span>';
      card.btn.textContent = '変換できません';
      return;
    }
    if (imageOnly.length) msgs.push(`<span class="warn">※ ${imageOnly.join('・')}ページ目は画像のため空になります。</span>`);
    card.msg.innerHTML = msgs.join(' ');
    card.btn.textContent = 'Excelをダウンロード';
    card.btn.disabled = false;
    card.btn.onclick = () => download(file.name, pages);
    card.el.appendChild(preview(pages));
  } catch (e) {
    console.error(e);
    card.msg.innerHTML = `<span class="err">${esc(e.message || e)}</span>`;
    card.btn.textContent = '失敗';
  }
}

function preview(pages) {
  const d = document.createElement('details');
  let html = '<summary>中身を確認（プレビュー）</summary><div class="pv"><table>';
  pages.forEach((rows, i) => {
    html += `<tr><td class="pg" colspan="99">${i + 1}ページ目</td></tr>`;
    for (const r of rows.slice(0, 200)) html += '<tr>' + r.map((c) => `<td>${esc(c)}</td>`).join('') + '</tr>';
  });
  d.innerHTML = html + '</table></div>';
  return d;
}

const textWidth = (s) => Math.max(...String(s).split('\n').map((l) => [...l].reduce((w, ch) => w + (ch.charCodeAt(0) > 0xff ? 2 : 1), 0)));

async function download(fileName, pages) {
  const perPage = document.querySelector('input[name="sheet"]:checked').value === 'perPage';
  const numConv = document.getElementById('numConv').checked;
  const wb = new ExcelJS.Workbook();
  const border = { style: 'thin', color: { argb: 'FFBFBFBF' } };

  const fill = (ws, rows, startRow) => {
    rows.forEach((r, i) => {
      const row = ws.getRow(startRow + i);
      r.forEach((c, j) => {
        if (c === '') return;
        const cell = row.getCell(j + 1);
        const v = numConv ? toValue(c) : c;
        if (typeof v === 'object') { cell.value = v.v; cell.numFmt = v.fmt; }
        else cell.value = v;
        if (String(c).includes('\n')) cell.alignment = { wrapText: true, vertical: 'top' };
        cell.border = { top: border, left: border, bottom: border, right: border };
      });
    });
    return startRow + rows.length;
  };
  const fitCols = (ws, all) => {
    const w = [];
    for (const r of all) r.forEach((c, j) => { w[j] = Math.max(w[j] || 0, textWidth(c)); });
    w.forEach((x, j) => { ws.getColumn(j + 1).width = Math.min(60, Math.max(6, x + 2)); });
  };

  if (perPage) {
    pages.forEach((rows, i) => {
      const ws = wb.addWorksheet(`${i + 1}ページ`);
      fill(ws, rows, 1);
      fitCols(ws, rows);
    });
  } else {
    const ws = wb.addWorksheet('全ページ');
    let r = 1;
    pages.forEach((rows, i) => {
      if (pages.length > 1) { const c = ws.getCell(r, 1); c.value = `── ${i + 1}ページ目 ──`; c.font = { bold: true, color: { argb: 'FF1F6F43' } }; r++; }
      r = fill(ws, rows, r) + 1;
    });
    fitCols(ws, pages.flat());
  }
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = fileName.replace(/\.pdf$/i, '') + '.xlsx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
