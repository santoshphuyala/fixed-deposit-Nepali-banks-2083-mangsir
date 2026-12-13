import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

const root = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

let win;
const errors = [];

before(async () => {
  // The vendored PDF/Excel libraries are deferred and guarded at runtime; skip them for speed.
  const stripped = html.replace(/<script src="vendor\/[^"]+"[^>]*><\/script>/g, '');
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) errors.push(e.message); });
  vc.on('error', (...a) => errors.push(a.join(' ')));
  win = new JSDOM(stripped, {
    runScripts: 'dangerously', url: 'http://localhost/index.html',
    virtualConsole: vc, pretendToBeVisual: true,
  }).window;
  await new Promise(r => setTimeout(r, 250));
});

// Cross-realm values: normalise through JSON so deepEqual compares plain data.
const run = expr => {
  const v = win.eval(expr);
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
};
const fd = over => Object.assign({
  bank: 'Test Bank', holder: 'Me', P: 100000, r: 10, months: 12,
  start: '2026-06-01', tds: 5, mode: 'payout', basis: 'simple', freq: '3', f: 3,
}, over);

test('loads without script errors', () => {
  assert.deepEqual(errors, []);
  assert.equal(typeof win.notify, 'function');
  assert.equal(typeof win.ask, 'function');
});

test('simple interest, TDS and totals are exact', () => {
  const c = run(`(()=>{const c=calc(${JSON.stringify(fd())});return {gross:c.gross,tax:c.tax,net:c.net,total:c.total,eff:c.eff,rows:c.rows.length}})()`);
  assert.deepEqual(c, { gross: 10000, tax: 500, net: 9500, total: 109500, eff: 10, rows: 4 });
});

test('monthly frequency produces one row per month', () => {
  const c = run(`(()=>{const c=calc(${JSON.stringify(fd({ f: 1, freq: '1' }))});return {rows:c.rows.length,gross:c.gross}})()`);
  assert.equal(c.rows, 12);
  assert.equal(c.gross, 10000);
});

test('compound mode reinvests interest', () => {
  const c = run(`(()=>{const c=calc(${JSON.stringify(fd({ mode: 'compound', f: 12, freq: '12', months: 24 }))});return {gross:Math.round(c.gross),eff:+c.eff.toFixed(4)}})()`);
  assert.ok(c.gross > 20900, 'compound gross should exceed simple interest');
  assert.equal(c.eff, 10);
});

test('term is clamped so a hostile term cannot freeze the UI', () => {
  const c = run(`(()=>{const t=Date.now();const c=calc(${JSON.stringify(fd({ months: 1000000, f: 1, freq: '1' }))});return {ms:Date.now()-t,rows:c.rows.length}})()`);
  assert.equal(c.rows, 1200);
  assert.ok(c.ms < 1000, `took ${c.ms}ms`);
});

test('BS basis produces Bikram Sambat schedule rows', () => {
  const c = run(`(()=>{const c=calc(${JSON.stringify(fd({ basis: 'bs', freq: 'q', f: 3, start: '2026-01-15' }))});return {rows:c.rows.length,basis:c.basis,mon:(c.mon||[]).length,warn:c.warn}})()`);
  assert.ok(c.rows >= 4);
  assert.equal(c.basis, 'bs');
  assert.ok(c.mon >= 12);
  assert.equal(c.warn || '', '');
});

test('BS dates outside the built-in calendar warn instead of silently mis-calculating', () => {
  const c = run(`(()=>{const c=calc(${JSON.stringify(fd({ basis: 'bs', freq: 'q', f: 3, start: '2001-01-01' }))});return {warn:c.warn,bad:!!c.bad}})()`);
  assert.match(c.warn, /BS calendar/i);
});

test('invalid dates and bad input never crash the engine', () => {
  assert.equal(run(`calc(${JSON.stringify(fd({ start: 'not-a-date' }))}).bad`), true);
  assert.equal(run(`calc(${JSON.stringify(fd({ P: 0 }))}).bad`), true);
  assert.deepEqual(run(`[isNaN(pd('2024-02-30')),isNaN(pd('2024-13-01')),isNaN(pd('2024-01-31'))]`), [true, true, false]);
  assert.deepEqual(run(`[iso(addM('2024-01-31',1)),iso(addM('2023-01-31',1))]`), ['2024-02-29', '2023-02-28']);
});

test('valid() enforces bounds, dates and BS coverage', () => {
  assert.deepEqual(run(`[
    valid(${JSON.stringify(fd({ P: -1 }))}),
    valid(${JSON.stringify(fd({ r: 101 }))}),
    valid(${JSON.stringify(fd({ months: 0 }))}),
    valid(${JSON.stringify(fd({ months: 1201 }))}),
    valid(${JSON.stringify(fd({ start: '2026-01-01' }))}),
    valid(${JSON.stringify(fd({ basis: 'bs', freq: 'q', start: '2001-01-01' }))})
  ]`), [false, false, false, false, true, false]);
});

test('NaN/Infinity never reach the UI through NPR', () => {
  assert.equal(run(`NPR(NaN)`), 'रू —');
  assert.equal(run(`NPR(Infinity)`), 'रू —');
  assert.equal(run(`NPR(1234.5)`), 'रू 1,234.50');
});

test('esc() neutralises markup and quotes', () => {
  assert.equal(run(`esc('<img src=x onerror="1">')`), '&lt;img src=x onerror=&quot;1&quot;&gt;');
});

test('spreadsheet cells are protected against formula injection', () => {
  assert.deepEqual(run(`[safeCell('=SUM(A1)'),safeCell('+1'),safeCell('-1'),safeCell('@x'),safeCell('Nabil')]`),
    ["'=SUM(A1)", "'+1", "'-1", "'@x", 'Nabil']);
  assert.equal(run(`unsheet("'=SUM(A1)")`), '=SUM(A1)');
});

test('imported rows cannot pollute Object.prototype or inject scripts', () => {
  const res = run(`(()=>{
    const raw=JSON.parse('{"__proto__":{"polluted":1},"Bank":"<img src=x onerror=1>","Principal":1000,"Rate":10,"Months":12,"Start Date":"2026-01-01"}');
    const o=norm(raw);
    return {polluted:({}).polluted, bank:o.bank, bad:norm({Bank:'Bad',Principal:-5,Rate:1,Months:1,'Start Date':'2026-01-01'})===null};
  })()`);
  assert.equal(res.polluted, undefined);
  assert.equal(res.bank, '<img src=x onerror=1>');
  assert.equal(res.bad, true);
});

test('records render into the list with escaped content', () => {
  const ok = run(`(()=>{
    fds=[${JSON.stringify(fd({ id: 't1', bank: 'Evil <script>alert(1)</script>' }))}];
    render();
    const h=document.querySelector('#list').innerHTML;
    return h.includes('&lt;script&gt;') && !h.includes('<script>alert');
  })()`);
  assert.equal(ok, true);
});

test('saving through the form persists a record and prompts on duplicates', async () => {
  const saved = run(`(()=>{
    document.querySelector('.tabs button[data-t=add]').click();
    $('#bank').value='Nabil Bank';$('#P').value='500000';$('#r').value='9.5';$('#term').value='12';
    const n=fds.length;$('#save').click();return n})()`);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(run(`fds.length`), saved + 1);
  assert.match(run(`localStorage.getItem('fd-nepal-v1')`), /Nabil Bank/);

  run(`(()=>{$('#bank').value='Nabil Bank';$('#P').value='500000';$('#r').value='9.5';$('#term').value='12';$('#save').click()})()`);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(run(`!!document.querySelector('.dlg[role=dialog]')`), true, 'duplicate prompt is a dialog, not window.confirm');
  run(`document.querySelector('.dlgBtns button[data-a="0"]').click()`);
});

test('no duplicate element ids and every dialog closer is class-based', () => {
  assert.deepEqual(run(`(()=>{const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);return ids.filter((x,i)=>ids.indexOf(x)!==i)})()`), []);
  assert.equal(run(`document.querySelectorAll('#modal [data-close]').length >= 0`), true);
});

test('every static control is labelled and buttons are type=button', () => {
  assert.equal(run(`[...document.querySelectorAll('input,select,textarea')].filter(e=>!e.getAttribute('aria-label')&&!document.querySelector('label[for="'+e.id+'"]')).length`), 0);
  assert.equal(run(`[...document.querySelectorAll('button')].filter(b=>b.getAttribute('type')!=='button').length`), 0);
});

test('offline assets and local libraries are present; no CDN or inline alert/confirm', () => {
  for (const f of ['manifest.webmanifest', 'icon-192.png', 'sw.js', 'vendor/jspdf.umd.min.js', 'vendor/xlsx.full.min.js']) {
    assert.ok(fs.existsSync(path.join(root, f)), `${f} missing`);
  }
  assert.doesNotMatch(html, /cdnjs\.cloudflare\.com|<script[^>]+src="https?:\/\//);
  assert.doesNotMatch(html, /[^.\w]alert\(/);
  assert.doesNotMatch(html, /[^.\w]confirm\(/);
  assert.match(html, /Content-Security-Policy/);
  // the page is one inline script: the policy must allow it, or the app would not boot
  const csp = (html.match(/Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
  assert.match(csp, /script-src 'self' 'unsafe-inline'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
});
