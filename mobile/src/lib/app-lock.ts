import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';

import { getCurrentLanguage, localizeText, showAlert } from '@/lib/i18n';

// 앱 잠금: 켜 두면 앱을 새로 켤 때와 잠시(LOCK_AFTER_MS) 넘게 다른 앱에 있다 돌아올 때 Face ID·지문·기기 암호로 연다.
// 켜짐 여부는 기기에 하나다 (계정·공간과 무관). 앱을 켜는 순간 바로 알아야 기록이 한 번도 비치지 않으므로
// DB가 아니라 동기로 읽을 수 있는 SecureStore에 둔다. 잠김 상태는 모듈에 두어, 공간이 바뀌어
// 화면이 다시 그려져도 다시 잠기지 않는다.
const KEY = 'keepsake.app_lock';
/** 공유 시트·사진 선택처럼 잠깐 다른 화면에 다녀오는 동안은 잠그지 않는다. */
export const LOCK_AFTER_MS = 60_000;

function readEnabled() {
  try {
    return SecureStore.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

type LockState = { enabled: boolean; locked: boolean };
let state: LockState = (() => {
  const enabled = readEnabled();
  return { enabled, locked: enabled };
})();
const listeners = new Set<() => void>();

function update(next: Partial<LockState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function useAppLock() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}

let authenticating = false;
/** 확인 창이 떠 있는 동안 앱이 잠깐 비활성·백그라운드가 된다 (Android 기기 암호 화면). 그 사이는 자리를 비운 것으로 보지 않는다. */
export function isAuthenticating() {
  return authenticating;
}

/** 휴대폰에 화면 잠금(암호·지문·얼굴)이 하나라도 있는지. 없으면 앱 잠금으로 지킬 수 없다. */
async function deviceSecured() {
  const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE);
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

async function authenticate(promptMessage: string) {
  if (authenticating) return false;
  authenticating = true;
  try {
    const language = getCurrentLanguage();
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: localizeText(language, promptMessage),
      cancelLabel: localizeText(language, '취소'),
      // Face ID·지문이 없거나 실패하면 기기 암호로 연다.
      disableDeviceFallback: false,
    });
    return result.success;
  } catch {
    return false;
  } finally {
    authenticating = false;
  }
}

/** 켤 때는 한 번 확인해서, 이 기기에서 잠금을 풀 수 있는지 먼저 본다. */
export async function enableAppLock() {
  if (!(await deviceSecured())) {
    showAlert('휴대폰 화면 잠금을 먼저 설정해 주세요', '앱 잠금은 휴대폰의 Face ID·지문·암호로 풀어요. 휴대폰 설정에서 화면 잠금을 켠 뒤 다시 시도해 주세요.');
    return;
  }
  if (!(await authenticate('앱 잠금 켜기'))) return;
  SecureStore.setItem(KEY, '1');
  update({ enabled: true, locked: false });
}

/** 끌 때도 확인한다 (잠금을 풀어 둔 휴대폰을 잠깐 건네받은 사람이 끄지 못하게). */
export async function disableAppLock() {
  if (!(await authenticate('앱 잠금 끄기'))) return;
  await SecureStore.deleteItemAsync(KEY).catch(() => {});
  update({ enabled: false, locked: false });
}

export function lockApp() {
  if (state.enabled && !state.locked) update({ locked: true });
}

/**
 * 잠금을 푼다. 그 사이 휴대폰의 화면 잠금을 모두 껐다면 풀 방법이 없어 앱에 갇히므로,
 * 앱 잠금을 끄고 알린다 (휴대폰을 연 사람은 이미 휴대폰 주인이 허락한 사람이다).
 */
export async function unlockApp() {
  if (!state.locked) return;
  if (!(await deviceSecured())) {
    await SecureStore.deleteItemAsync(KEY).catch(() => {});
    update({ enabled: false, locked: false });
    showAlert('앱 잠금을 껐어요', '휴대폰 화면 잠금이 꺼져 있어서 앱 잠금을 쓸 수 없어요. 화면 잠금을 켠 뒤 설정에서 다시 켜 주세요.');
    return;
  }
  if (await authenticate('Keepsake 잠금 풀기')) update({ locked: false });
}
