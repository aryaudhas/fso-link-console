/*
  Tiny static server for the Laser Link Console.

  Web Serial only works in a secure context, and a file:// page is not one, so
  the app is served from http://localhost on loopback. Node built-ins only, so
  nothing has to be installed.

  Usage:  node serve.js            (opens Chrome in a new window)
          node serve.js --no-open  (just serves)
*/
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname);
const PORT = Number(process.env.PORT || 8765);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const parent = path.resolve(ROOT, '.' + urlPath);

  if (parent !== ROOT && !parent.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' }).end('forbidden');
    return;
  }

  const file = fs.existsSync(parent) && fs.statSync(parent).isDirectory()
    ? path.join(parent, 'index.html')
    : parent;

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use - the console may already be running.`);
    console.error(`Open http://localhost:${PORT}/`);
  } else {
    console.error(err.message);
  }
  process.exitCode = 1;
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}/`;
  console.log(`Laser Link Console  ->  ${url}`);
  console.log('Leave this window open while using the app. Ctrl+C stops it.');
  if (!process.argv.includes('--no-open')) openChrome(url);
});

function openChrome(url) {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Users/' + (process.env.USERNAME || '') + '/AppData/Local/Google/Chrome/Application/chrome.exe'
  ];

  const chrome = candidates.find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } });
  if (!chrome) {
    console.log('Chrome not found - open ' + url + ' manually (Web Serial needs Chrome or Edge).');
    return;
  }
  try {
    const child = spawn(chrome, ['--new-window', url], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch (_) {
    console.log('Could not launch Chrome - open ' + url + ' manually.');
  }
}
