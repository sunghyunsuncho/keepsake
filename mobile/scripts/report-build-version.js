#!/usr/bin/env node
// EAS 빌드가 성공하면 실행된다 (package.json의 eas-build-on-success. 클라우드·로컬 빌드 모두).
//
// 스토어에 내는 production 빌드의 버전만 백엔드(EXPO_PUBLIC_API_URL)에 알린다.
// 관리자 화면의 최소 버전 목록이 이 기록에서 나온다 (backend POST /app-version/builds).
// BUILD_REPORT_TOKEN은 EAS 환경 변수(시크릿)로 넣고, 같은 값을 백엔드에도 넣는다.
// 실패해도 빌드를 실패시키지 않게 항상 0으로 끝난다.

const profile = process.env.EAS_BUILD_PROFILE;
const platform = process.env.EAS_BUILD_PLATFORM;
const apiUrl = process.env.EXPO_PUBLIC_API_URL;
const token = process.env.BUILD_REPORT_TOKEN;

async function main() {
  if (profile !== 'production') {
    console.log(`[report-build] ${profile ?? '로컬'} 빌드는 버전을 알리지 않아요.`);
    return;
  }
  if (!platform || !apiUrl || !token) {
    console.warn('[report-build] EAS_BUILD_PLATFORM·EXPO_PUBLIC_API_URL·BUILD_REPORT_TOKEN 중 빠진 값이 있어 알리지 않아요.');
    return;
  }
  const { version } = require('../app.json').expo;
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, '')}/app-version/builds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Build-Token': token },
      body: JSON.stringify({ platform, version }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) console.log(`[report-build] ${platform} ${version} 빌드를 기록했어요.`);
    else console.warn(`[report-build] 백엔드가 ${response.status}로 응답했어요. 관리자 화면 목록에 이 버전이 없을 수 있어요.`);
  } catch (error) {
    console.warn(`[report-build] 알리지 못했어요: ${error.message}`);
  }
}

main().finally(() => process.exit(0));
