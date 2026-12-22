#!/usr/bin/env node
// 自动递增站内 css / js 引用的版本号，并同步 Service Worker 缓存版本
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const now = new Date();
const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
const today = '' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate());

const htmlFiles = fs.readdirSync(root).filter(function (f) { return /\.html$/i.test(f); }).sort();

let maxSeq = 0;
htmlFiles.forEach(function (f) {
  const text = fs.readFileSync(path.join(root, f), 'utf8');
  const re = /\?v=(\d{8})-(\d+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] === today) maxSeq = Math.max(maxSeq, parseInt(m[2], 10));
  }
});

const version = today + '-' + (maxSeq + 1);
const attrRe = /(\b(?:src|href)=["'])([^"'?#]+\.(?:css|js))(?:\?v=[^"']*)?(["'])/g;
const changed = [];
let refs = 0;

htmlFiles.forEach(function (f) {
  const file = path.join(root, f);
  const before = fs.readFileSync(file, 'utf8');
  let fileChanged = false;
  const after = before.replace(attrRe, function (full, pre, url, post) {
    if (/^(?:https?:)?\/\//i.test(url) || /^data:/i.test(url)) return full;
    refs++;
    const next = pre + url + '?v=' + version + post;
    if (next !== full) fileChanged = true;
    return next;
  });
  if (fileChanged) {
    fs.writeFileSync(file, after, 'utf8');
    changed.push(f);
  }
});

const swFile = path.join(root, 'sw.js');
let swChanged = false;
if (fs.existsSync(swFile)) {
  const sw = fs.readFileSync(swFile, 'utf8');
  const nextSw = sw.replace(/var CACHE_VERSION = '[^']*';/, "var CACHE_VERSION = 'bxd-shell-" + version + "';");
  if (nextSw !== sw) {
    fs.writeFileSync(swFile, nextSw, 'utf8');
    swChanged = true;
  }
}

console.log('version: ' + version);
console.log('updated html: ' + (changed.length ? changed.join(', ') : '(none)'));
console.log('local refs rewritten: ' + refs);
console.log('sw cache: ' + (swChanged ? 'updated' : 'unchanged'));