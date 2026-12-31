// Proves scrollshot fails what it claims to catch and passes a healthy page.
// Run: node tools/test-scrollshot.mjs [--modules <node_modules>]
//
// 1. An unknown --only value exits 2 before checking anything, with or without --reduced.
// 2. A page with a request that never answers is blocking, and the report records the timeout.
// 3. A healthy static page still exits 0 on both viewports.
//
// Needs playwright(-core): `npm install` here, or point --modules at a node_modules folder that has it.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'skills', 'scrolltide-ai-studio', 'scripts', 'scrollshot.mjs');
const test = join(root, '.test');
const i = process.argv.indexOf('--modules');
const modules = resolve(i > -1 ? process.argv[i + 1] : join(root, 'node_modules'));
if (!['playwright', 'playwright-core'].some((name) => existsSync(join(modules, name)))) {
  console.error(`no playwright in ${modules}: run npm install, or pass --modules <node_modules>`);
  process.exit(2);
}

rmSync(test, { recursive: true, force: true });
mkdirSync(join(test, 'healthy'), { recursive: true });
// A junction (Windows) or symlink so scrollshot resolves Playwright from the project folder.
symlinkSync(modules, join(test, 'node_modules'), 'junction');

const STYLE = 'html,body{margin:0;background:#14110f;color:#f2ede4;font-family:system-ui,sans-serif}main{padding:48px 32px}h1{margin:0;font-size:48px}';
writeFileSync(
  join(test, 'healthy', 'index.html'),
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Healthy page</title><style>${STYLE}</style></head>
<body><main><h1>Healthy page</h1><p>A static page that loads cleanly.</p></main></body></html>`,
);

const fail = (message) => {
  console.error(`FAIL  ${message}`);
  process.exit(1);
};

const run = (args, timeout = 60000) =>
  new Promise((ok) => {
    execFile(process.execPath, [script, ...args], { cwd: test, timeout }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : error.signal ?? 'error') : 0;
      ok({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

const badOnly = await run(['healthy/index.html', 'shots-bad-only', '--only', 'phone']);
if (badOnly.code !== 2 || !/unknown --only "phone": use desktop or mobile/.test(badOnly.stderr)) {
  fail(`--only phone should exit 2 with a clear message, got exit ${badOnly.code}\n${badOnly.stdout}${badOnly.stderr}`);
}
if (existsSync(join(test, 'shots-bad-only', 'report.json'))) fail('--only phone wrote a report instead of stopping');
const badOnlyReduced = await run(['healthy/index.html', 'shots-bad-only-reduced', '--only', 'phone', '--reduced']);
if (badOnlyReduced.code !== 2 || !/unknown --only "phone": use desktop or mobile/.test(badOnlyReduced.stderr) || /TypeError/.test(badOnlyReduced.stderr)) {
  fail(`--only phone --reduced should exit 2 cleanly, got exit ${badOnlyReduced.code}\n${badOnlyReduced.stdout}${badOnlyReduced.stderr}`);
}
console.log('ok    unknown --only exits 2 before checking anything');

const sockets = new Set();
const server = createServer((req, res) => {
  if (req.url === '/hang') return;
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hanging page</title><style>${STYLE}</style></head>
<body><main><h1>Hanging page</h1><img src="/hang" alt=""></main></body></html>`,
    );
    return;
  }
  res.writeHead(404).end();
});
server.on('connection', (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const hang = await run(
  [`http://127.0.0.1:${server.address().port}/`, 'shots-hang', '--only', 'desktop', '--settle', '50', '--wait', '20', '--stops', '0'],
  120000,
);
for (const socket of sockets) socket.destroy();
server.close();
if (hang.code !== 1) fail(`hanging request should exit 1, got exit ${hang.code}\n${hang.stdout}${hang.stderr}`);
if (!/BLOCKING/.test(hang.stdout) || !/\[desktop\] the page did not finish loading within 45 s/.test(hang.stdout)) {
  fail(`hanging request was not reported blocking\n${hang.stdout}${hang.stderr}`);
}
const hangReport = JSON.parse(readFileSync(join(test, 'shots-hang', 'report.json'), 'utf8'));
if (hangReport.views.desktop?.loadTimedOut !== true) fail('report.json did not record loadTimedOut for the hanging page');
console.log('ok    a request that never answers is blocking (exit 1)');

const healthy = await run(['healthy/index.html', 'shots-healthy', '--settle', '50', '--wait', '20']);
if (healthy.code !== 0 || !/nothing blocking/.test(healthy.stdout)) {
  fail(`healthy page should exit 0, got exit ${healthy.code}\n${healthy.stdout}${healthy.stderr}`);
}
const healthyReport = JSON.parse(readFileSync(join(test, 'shots-healthy', 'report.json'), 'utf8'));
for (const view of ['desktop', 'mobile']) {
  const v = healthyReport.views[view];
  if (!v || v.loadTimedOut !== false || !v.shots.length) fail(`healthy report is missing the ${view} view`);
}
console.log('ok    healthy page exits 0 on both viewports');
