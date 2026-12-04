import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const BUNDLE_ID = 'com.atelierlabs.keepsake';
const SYSTEM_LANGUAGES = { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP' } as const;

/** 시스템 언어(AppleLanguages)를 돌려준다. 캡처가 끝나면 이 값으로 되돌린다. */
export function readSystemLanguages() {
  try {
    const output = execFileSync('xcrun', ['simctl', 'spawn', device, 'defaults', 'read', '-g', 'AppleLanguages'], { encoding: 'utf8' });
    // ( "ko-KR", "en-KR" ) 모양의 plist 배열을 줄 단위로 읽는다.
    return output.split('\n').map((line) => line.trim().replace(/,$/, '').replace(/^"|"$/g, '')).filter((line) => line && line !== '(' && line !== ')');
  } catch {
    return null;
  }
}

/** 지도 지명처럼 앱 밖(MapKit)이 그리는 글자는 previewLanguage가 아니라 시스템 언어를 따른다. 앱을 다시 켜야 반영된다. */
export function setSystemLanguages(languages: string[]) {
  execFileSync('xcrun', ['simctl', 'spawn', device, 'defaults', 'write', '-g', 'AppleLanguages', '-array', ...languages]);
}

export function setSystemLanguage(locale: keyof typeof SYSTEM_LANGUAGES) {
  setSystemLanguages([SYSTEM_LANGUAGES[locale]]);
}

/** 앨범 ID는 데모를 만들 때마다 바뀌므로, 슬라이드 경로의 {album:제목}을 시뮬레이터 DB에서 찾은 ID로 바꾼다. */
export function resolveRoute(route: string) {
  return route
    .replace(/\{album:([^}]+)\}/g, (_, title: string) => albumId(title))
    .replace(/\{shared:([^}]+)\}/g, (_, title: string) => sharedAlbumId(title));
}

/** 공유 앨범은 서버에만 이름이 있어 로컬 개발 서버의 Postgres(docker compose)에서 찾는다. */
function sharedAlbumId(title: string) {
  const sql = `SELECT id FROM shared_albums WHERE title = '${title.replace(/'/g, "''")}' AND owner_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`;
  const id = execFileSync('docker', ['compose', '-f', resolve(import.meta.dirname, '../docker-compose.yml'), 'exec', '-T', 'postgres', 'psql', '-U', 'keepsake', '-tAc', sql], { encoding: 'utf8' }).trim();
  if (!id) throw new Error(`로컬 서버에 '${title}' 공유 앨범이 없습니다. README의 데모 구성과 make demo-family를 먼저 실행하세요.`);
  return id;
}

function albumId(title: string) {
  const container = execFileSync('xcrun', ['simctl', 'get_app_container', device, BUNDLE_ID, 'data'], { encoding: 'utf8' }).trim();
  const dir = resolve(container, 'Documents/SQLite');
  // Local(keepsake.db)과 로그인한 계정마다 DB가 따로 있다. 로그인하면 앱은 계정 DB를 보여주므로, 열려 있는 계정 DB에서
  // 먼저 찾고 없을 때만 Local을 쓴다. 같은 쪽에 여러 개가 있으면 가장 최근에 만든 것(지금 데모)을 쓴다.
  const sql = `SELECT created_at, id FROM albums WHERE kind = 'custom' AND deleted_at IS NULL AND title = '${title.replace(/'/g, "''")}' ORDER BY created_at DESC LIMIT 1`;
  const query = (name: string, statement: string) => {
    // 지금 열려 있지 않은 예전 계정 DB(-shm 없음)는 읽기 전용으로 열리지 않는다. 데모가 있는 DB는 앱이 열어 둔 DB다.
    try {
      return execFileSync('sqlite3', ['-separator', '\t', `file:${resolve(dir, name)}?mode=ro`, statement], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  };
  // 구독이 끝나 정리하는(한) 계정 공간은 앱이 보여주지 않으므로 앨범을 찾지 않는다 (mobile/src/db/spaces.ts).
  const retired = new Set(['retired_spaces', 'retiring_spaces'].flatMap((key) => {
    try {
      return (JSON.parse(query('keepsake.db', `SELECT value FROM settings WHERE key = '${key}'`) || '[]') as string[]).map((id) => `keepsake-account-${id}.db`);
    } catch {
      return [];
    }
  }));
  const found = readdirSync(dir)
    .filter((name) => /^keepsake.*\.db$/.test(name) && !retired.has(name))
    .map((name) => {
      const row = query(name, sql);
      return row ? `${name.startsWith('keepsake-account-') ? 1 : 0}\t${row}` : '';
    })
    .filter(Boolean)
    .sort()
    .at(-1);
  if (!found) throw new Error(`시뮬레이터에 '${title}' 앨범이 없습니다. README의 데모 구성(storeCapture=1&storeReset=1)을 먼저 실행하세요.`);
  return found.split('\t')[2];
}

export type BootedDevice = { udid: string; name: string; kind: 'iphone' | 'ipad' };

/** 부팅된 iPhone·iPad 시뮬레이터. 둘 다 켜 두면 capture가 차례로 찍는다. */
export function bootedDevices(): BootedDevice[] {
  const output = execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], { encoding: 'utf8' });
  const devices = Object.values(JSON.parse(output).devices as Record<string, { udid: string; name: string; state: string }[]>).flat();
  return devices.filter((item) => item.state === 'Booted' && /^(iPhone|iPad)/.test(item.name))
    .map((item) => ({ udid: item.udid, name: item.name, kind: item.name.startsWith('iPad') ? 'ipad' : 'iphone' }));
}

// 이후 simctl 명령이 향할 시뮬레이터. 여러 대가 켜져 있으면 'booted'가 어느 기기인지 정해지지 않으므로 UDID로 지정한다.
let device = 'booted';
export function useDevice(udid: string) { device = udid; }

/** 스토어 화면에 실제 시각·배터리가 찍히지 않게 상태 표시줄을 9:41·완충으로 고정한다. */
export function overrideStatusBar() {
  execFileSync('xcrun', ['simctl', 'status_bar', device, 'override', '--time', '9:41', '--batteryState', 'charged', '--batteryLevel', '100', '--wifiBars', '3', '--cellularBars', '4']);
}
export function clearStatusBar() { try { execFileSync('xcrun', ['simctl', 'status_bar', device, 'clear']); } catch {} }
export function terminate() { try { execFileSync('xcrun', ['simctl', 'terminate', device, BUNDLE_ID]); } catch {} }
export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Development Client에는 Metro 프로젝트 URL만 넘긴다. Router 경로를 여기에 붙이면
 * 그 경로를 manifest URL로 해석해 "There was a problem loading the project"가 난다. */
export function launchDevelopmentBuild() {
  const devServer = (process.env.CAPTURE_DEV_SERVER_URL ?? 'http://localhost:18082').replace(/\/$/, '');
  const url = `keepsake://expo-development-client/?url=${encodeURIComponent(devServer)}`;
  console.log(`→ Development Build: ${url}`);
  execFileSync('xcrun', ['simctl', 'openurl', device, url], { stdio: 'inherit' });
}

function appUrl(route: string, locale: string) {
  const join = route.includes('?') ? '&' : '?';
  const appRoute = `${route}${join}previewLanguage=${encodeURIComponent(locale)}&storeCapture=1`;

  // 프로젝트가 이미 로드된 Development Build와 preview/production 빌드 모두에서
  // 앱 scheme은 Expo Router 화면 전환용으로만 쓴다.
  return `keepsake://${appRoute}`;
}

/** 첫 storeCapture 딥링크에서 앱이 데모를 구성한다(정리 후보 포함). 정리 화면처럼 열자마자 후보를 읽는 화면을
 * 첫 장으로 찍어도 비지 않게, 슬라이드보다 먼저 홈을 열어 구성이 끝나기를 기다린다. */
export async function prepareDemo(locale: string, delayMs: number) {
  execFileSync('xcrun', ['simctl', 'openurl', device, appUrl('/', locale)], { stdio: 'inherit' });
  await sleep(delayMs);
}

export async function capture(rawDir: string, route: string, rawFile: string, locale: string, delayMs: number) {
  const url = appUrl(resolveRoute(route), locale);
  console.log(`→ ${url}`);
  execFileSync('xcrun', ['simctl', 'openurl', device, url], { stdio: 'inherit' });
  await sleep(delayMs);
  execFileSync('xcrun', ['simctl', 'io', device, 'screenshot', resolve(rawDir, rawFile)], { stdio: 'inherit' });
}
