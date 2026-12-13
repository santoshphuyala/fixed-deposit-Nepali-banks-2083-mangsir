import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';

const root = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<script src="vendor\/[^"]+"[^>]*><\/script>/g, '');
const xlsxSource = fs.readFileSync(path.join(root, 'vendor/xlsx.full.min.js'), 'utf8');

// The UMD bundle only publishes itself on a browser-like global; use a vm sandbox in Node.
function loadSheetJS() {
  const sandbox = { console, setTimeout, clearTimeout, TextEncoder, TextDecoder, atob, btoa, Uint8Array, ArrayBuffer, Blob, Buffer };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(xlsxSource, sandbox, { filename: 'xlsx.full.min.js' });
  return sandbox.XLSX;
}
const XLSX = loadSheetJS();

let win;
let captured = null;

before(async () => {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  win = new JSDOM(html, {
    runScripts: 'dangerously', url: 'http://localhost/index.html',
    virtualConsole: vc, pretendToBeVisual: true,
  }).window;
  // load the same SheetJS build the page ships with
  win.eval(xlsxSource);
  assert.ok(win.XLSX && win.XLSX.utils, 'SheetJS should be available to the page');
  // capture downloads instead of touching the filesystem
  win.URL.createObjectURL = blob => { captured = blob; return 'blob:test'; };
  win.URL.revokeObjectURL = () => {};
  win.HTMLAnchorElement.prototype.click = function () {};
  await new Promise(r => setTimeout(r, 200));
});

test('XLSX export neutralises formula-looking bank names and keeps data readable', async () => {
  win.eval(`fds=[{id:'x1',bank:'=HYPERLINK("http://evil.example","click")',holder:'Ram',P:250000,r:11,months:12,start:'2026-05-01',tds:5,mode:'payout',basis:'simple',freq:'3',f:3,tag:'@tag'}];render()`);
  captured = null;
  win.document.getElementById('exX').click();
  await new Promise(r => setTimeout(r, 300));
  assert.ok(captured, 'export should produce a file blob');
  const buf = await new Promise((resolve, reject) => {
    const fr = new win.FileReader();
    fr.onload = () => resolve(Buffer.from(fr.result));
    fr.onerror = reject;
    fr.readAsArrayBuffer(captured);
  });
  const wb = XLSX.read(buf, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['FDs']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Bank, `'=HYPERLINK("http://evil.example","click")`);
  assert.equal(rows[0].Tag, `'@tag`);
  assert.equal(rows[0].Holder, 'Ram');
  const cell = wb.Sheets['FDs']['B2'];
  assert.equal(cell.t, 's', 'exported bank must be a text cell, never a formula');
  assert.equal(cell.f, undefined);
});

test('XLSX import rejects hostile/invalid rows and keeps valid ones', async () => {
  const ws = XLSX.utils.json_to_sheet([
    { Bank: '=cmd|calc', Holder: 'Sita', Principal: 100000, Rate: 9, Months: 12, 'Start Date': '2026-07-01' },
    { Bank: 'Valid Bank', Holder: 'Gita', Principal: 500000, Rate: 8.5, Months: 24, 'Start Date': '2026-02-01' },
    { Bank: 'Bad Row', Holder: 'X', Principal: -1, Rate: 9, Months: 12, 'Start Date': '2026-07-01' },
    { Bank: 'Bad Date', Holder: 'Y', Principal: 1000, Rate: 9, Months: 12, 'Start Date': 'nope' },
  ]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'FDs');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const before = win.eval('fds.length');
  const file = new win.File([buf], 'import.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const input = win.document.getElementById('file');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new win.Event('change'));
  await new Promise(r => setTimeout(r, 800));

  const after = win.eval('fds.length');
  assert.equal(after, before + 2, 'two of four rows are valid');
  assert.equal(win.eval(`fds.some(x=>x.bank==='Valid Bank')`), true);
  assert.equal(win.eval('({}).polluted'), undefined);
  assert.equal(win.eval(`document.getElementById('msg').textContent.includes('invalid')`), true);
});

test('oversized import files are refused with a notice', async () => {
  const input = win.document.getElementById('file');
  const big = new win.File([Buffer.alloc(9 * 1024 * 1024)], 'huge.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [big], configurable: true });
  const before = win.eval('fds.length');
  input.dispatchEvent(new win.Event('change'));
  await new Promise(r => setTimeout(r, 100));
  assert.equal(win.eval('fds.length'), before);
  const notices = [win.document.getElementById('fdNotices'), win.document.getElementById('ntoasts')]
    .filter(Boolean).map(n => n.textContent).join(' ');
  assert.match(notices, /8 MB/);
});
