import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

// 진행 중에 보여 주는 안내. 앱을 나가면 멈춘다는 것과, 그 뒤 어떻게 이어지는지를 알린다 (번역은 i18n.tsx).
// 올리기는 앱을 다시 열면 동기화가 남은 사진부터 이어서 올리고, 받기는 다시 누르면 받은 사진을 건너뛴다.
export const UPLOAD_NOTE = '앱을 나가면 멈췄다가 다시 열 때 이어서 올려요.';
export const DOWNLOAD_NOTE = '앱을 나가면 멈춰요. 다시 누르면 남은 사진만 받아요.';
// 같은 사진을 두 곳(설정과 앨범, 공유 앨범의 메뉴와 저장 카드)에서 겹쳐 받으려 할 때.
export const ALREADY_SAVING = '이 사진들은 이미 저장하고 있어요. 끝난 뒤 다시 시도해 주세요.';

let nextTag = 0;

/**
 * 사진을 여러 장 올리거나 받는 동안 화면이 꺼지지 않게 한다.
 * 앱이 백그라운드로 가면 OS가 JS를 멈춰 작업도 멈추므로, 화면을 켜 두는 것이 끝까지 진행하는 가장 확실한 방법이다.
 * 작업마다 따로 태그를 써서 겹쳐 돌아도 먼저 끝난 작업이 다른 작업의 화면 켜 두기를 풀지 않는다.
 */
export async function whileAwake<T>(work: () => Promise<T>): Promise<T> {
  const tag = `keepsake-transfer-${nextTag++}`;
  // 화면 켜 두기는 부가 기능이라, 실패해도 작업은 그대로 한다.
  await activateKeepAwakeAsync(tag).catch(() => {});
  try {
    return await work();
  } finally {
    await deactivateKeepAwake(tag).catch(() => {});
  }
}
