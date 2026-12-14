import { useSQLiteContext } from 'expo-sqlite';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { subscribeChanges } from '@/db/changes';
import { mirrorDevice } from '@/db/mirror';
import { isAccountDb } from '@/db/spaces';
import { useCloudSession } from '@/lib/cloud/session';

// 계정 공간을 보는 동안 이 기기 기록을 Local과 맞춘다 (db/mirror.ts). 열 때 Local 기록을 계정 공간에 비추고,
// 고칠 때마다 잠시 뒤 Local에도 옮겨 앱이 꺼져도 로그아웃 뒤 기기 사진첩에 남게 한다.
const CHANGE_DEBOUNCE_MS = 1000;

export function DeviceMirror() {
  const db = useSQLiteContext();
  const session = useCloudSession();
  const onAccountSpace = Boolean(session && isAccountDb(db, session.userId));

  useEffect(() => {
    if (!onAccountSpace) return;
    const run = () => {
      mirrorDevice(db).catch(() => {});
    };
    run();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeChanges(() => {
      clearTimeout(timer);
      timer = setTimeout(run, CHANGE_DEBOUNCE_MS);
    });
    // 백그라운드로 가면 곧 꺼질 수 있으니 기다리지 않고 옮긴다.
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        clearTimeout(timer);
        run();
      }
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
      appState.remove();
    };
  }, [db, onAccountSpace]);

  return null;
}
