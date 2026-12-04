#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'store.config.json'), 'utf8'));
const limits = { title: 30, subtitle: 30, promoText: 170, description: 4000, releaseNotes: 4000 };
// App Store Connect가 디스플레이 슬롯마다 받는 세로 크기. store-assets/render.ts의 IOS_SIZE·IPAD_SIZE와 맞춘다.
const SCREENSHOT_SIZES = {
  APP_IPHONE_65: ['1242x2688', '1284x2778'],
  APP_IPAD_PRO_3GEN_129: ['2064x2752', '2048x2732'],
};
// PNG 크기는 IHDR(16~24바이트)에 있어 머리만 읽는다. PNG가 아니면 null.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngSize = (file) => {
  const head = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try { if (fs.readSync(fd, head, 0, 24, 0) < 24) return null; } finally { fs.closeSync(fd); }
  if (!head.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return `${head.readUInt32BE(16)}x${head.readUInt32BE(20)}`;
};
const errors = [];
for (const [locale, info] of Object.entries(config.apple?.info ?? {})) {
  for (const [field, limit] of Object.entries(limits)) if (typeof info[field] === 'string' && [...info[field]].length > limit) errors.push(`${locale}.${field}: ${[...info[field]].length}/${limit}`);
  const keywords = Array.isArray(info.keywords) ? info.keywords.join(',') : '';
  if (Buffer.byteLength(keywords, 'utf8') > 100) errors.push(`${locale}.keywords: ${Buffer.byteLength(keywords, 'utf8')}/100 bytes`);
  for (const [type, screenshots] of Object.entries(info.screenshots ?? {})) {
    const sizes = SCREENSHOT_SIZES[type];
    if (!sizes) errors.push(`${locale}.screenshots.${type}: unknown display type (add its sizes to SCREENSHOT_SIZES)`);
    if (screenshots.length > 10) errors.push(`${locale}.screenshots.${type}: ${screenshots.length}/10`);
    for (const screenshot of screenshots) {
      const file = path.resolve(__dirname, '..', screenshot);
      if (!fs.existsSync(file)) { errors.push(`${locale}.screenshots: missing ${screenshot} (cd ../store-assets && npm run generate:ios)`); continue; }
      const size = pngSize(file);
      if (!size) errors.push(`${locale}.screenshots.${type}: ${screenshot} is not a PNG`);
      else if (sizes && !sizes.includes(size)) errors.push(`${locale}.screenshots.${type}: ${screenshot} is ${size}, expected ${sizes.join(' or ')}`);
    }
    // store-assets가 만든 PNG가 목록에서 빠지면 그 화면은 조용히 올라가지 않는다. 슬라이드 수를 바꾼 뒤 목록을 맞추게 한다.
    const dir = screenshots.length ? path.dirname(path.resolve(__dirname, '..', screenshots[0])) : null;
    if (dir && fs.existsSync(dir)) {
      const listed = new Set(screenshots.map((s) => path.resolve(__dirname, '..', s)));
      for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.png')).sort()) if (!listed.has(path.join(dir, name))) errors.push(`${locale}.screenshots.${type}: ${path.relative(path.join(__dirname, '..'), path.join(dir, name))} exists but is not listed`);
    }
  }
}
if (errors.length) { console.error('Store metadata validation failed:\n' + errors.map((e) => `- ${e}`).join('\n')); process.exit(1); }
console.log('Store metadata is valid.');
