import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { getSlides, STORE_LOCALES, type StoreLocale } from './slides.ts';
import { bootedDevices, capture, clearStatusBar, launchDevelopmentBuild, overrideStatusBar, prepareDemo, readSystemLanguages, setSystemLanguage, setSystemLanguages, sleep, terminate, useDevice } from './simctl.ts';

const requested = process.argv.find((arg) => arg.startsWith('--locale='))?.split('=')[1] ?? 'all';
if (requested !== 'all' && !STORE_LOCALES.includes(requested as StoreLocale)) throw new Error('--locale는 ko, en, ja, all 중 하나여야 합니다.');
const locales = requested === 'all' ? STORE_LOCALES : [requested as StoreLocale];
// 부팅된 iPhone·iPad 시뮬레이터를 모두 찍는다. 한쪽만 찍으려면 --device=iphone 또는 --device=ipad.
const requestedDevice = process.argv.find((arg) => arg.startsWith('--device='))?.split('=')[1] ?? 'all';
if (!['iphone', 'ipad', 'all'].includes(requestedDevice)) throw new Error('--device는 iphone, ipad, all 중 하나여야 합니다.');
// iPhone은 raw/, iPad는 raw-ipad/에 같은 파일 이름으로 둔다. generate.ts가 이 위치를 읽는다.
const RAW_DIRS = { iphone: 'raw', ipad: 'raw-ipad' } as const;
// 일부 슬라이드만 다시 찍을 때: npm run capture -- 06,07 (또는 CAPTURE_SLIDES=06,07)
const slideArg = process.argv.slice(2).find((arg) => /^\d{2}(,\d{2})*$/.test(arg)) || process.env.CAPTURE_SLIDES?.trim() || undefined;
const slideNumbers = slideArg?.split(',').map((value) => value.trim()).filter(Boolean);
const unknownSlides = slideNumbers?.filter((no) => !getSlides('ko').some((slide) => slide.no === no)) ?? [];
if (unknownSlides.length) throw new Error(`없는 슬라이드 번호입니다: ${unknownSlides.join(', ')} (01~${getSlides('ko').at(-1)!.no} 두 자리로 적으세요)`);
const delay = Number(process.env.CAPTURE_DELAY_MS ?? 1800);
// Development Build의 첫 URL은 Metro 연결·JS 번들 로딩까지 끝난 뒤 찍어야 한다.
// 이후 화면은 이미 실행 중이므로 일반 화면 전환 대기만 적용한다.
const startupDelay = Number(process.env.CAPTURE_STARTUP_DELAY_MS ?? 10000);

async function assertDevServer() {
  if (process.env.CAPTURE_USE_APP_SCHEME === '1') return;
  // npm start는 18082를 쓰지만, `npx expo start`의 기본 포트 8081도 흔하다.
  // 명시값이 있으면 그것만 존중하고, 없으면 두 개발 포트를 안전하게 탐색한다.
  const configured = process.env.CAPTURE_DEV_SERVER_URL;
  const candidates = configured ? [configured] : ['http://localhost:18082', 'http://localhost:8081'];
  for (const candidate of candidates) {
    const url = candidate.replace(/\/$/, '');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!response.ok) continue;
      process.env.CAPTURE_DEV_SERVER_URL = url;
      console.log(`Metro 서버: ${url}`);
      return;
    } catch {
      // 다음 후보를 확인한다.
    }
  }
  const expected = configured ?? 'http://localhost:18082 또는 http://localhost:8081';
  throw new Error(`Metro 개발 서버에 연결할 수 없습니다: ${expected}\n다른 터미널에서 'cd mobile && npm start'를 실행하거나 CAPTURE_DEV_SERVER_URL을 올바른 주소로 지정하세요.`);
}

await assertDevServer();
const devices = bootedDevices().filter((item) => requestedDevice === 'all' || item.kind === requestedDevice);
if (!devices.length) throw new Error(`부팅된 ${requestedDevice === 'all' ? 'iPhone·iPad' : requestedDevice === 'ipad' ? 'iPad' : 'iPhone'} 시뮬레이터가 없습니다. Xcode 27 이상에서는 Device Hub에서 기기를 부팅하고, 앱과 데모를 준비한 뒤 다시 실행하세요.`);
for (const device of devices) {
  console.log(`■ ${device.name} → ${RAW_DIRS[device.kind]}/`);
  useDevice(device.udid);
  const systemLanguages = readSystemLanguages();
  overrideStatusBar();
  try {
    for (const locale of locales) {
      const rawDir = resolve(import.meta.dirname, RAW_DIRS[device.kind], locale === 'ko' ? '' : locale);
      mkdirSync(rawDir, { recursive: true });
      terminate();
      // 지도 지명은 시스템 언어를 따르므로 앱을 다시 켜기 전에 맞춘다.
      setSystemLanguage(locale);
      if (process.env.CAPTURE_USE_APP_SCHEME !== '1') {
        // Metro bundle을 먼저 연 뒤 앱 scheme으로 Router 화면을 이동한다.
        launchDevelopmentBuild();
        await sleep(startupDelay);
      }
      await prepareDemo(locale, delay);
      for (const slide of getSlides(locale).filter((item) => !slideNumbers?.length || slideNumbers.includes(item.no))) {
        await capture(rawDir, slide.route, slide.rawFile, locale, slide.delayMs ?? delay);
      }
      console.log(`✓ ${device.kind}/${locale} 캡처 완료: ${rawDir}`);
    }
  } finally {
    if (systemLanguages?.length) setSystemLanguages(systemLanguages);
    clearStatusBar();
  }
}
