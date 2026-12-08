import { router, useNavigationContainerRef } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef } from 'react';

import { subscribeChanges } from '@/db/changes';
import { isAccountDb } from '@/db/spaces';
import { useCloudState } from '@/lib/cloud/engine';
import { shouldAskBackup } from '@/lib/cloud/imports';

const NAVIGATOR_RETRY_MS = 200;

/**
 * 계정 공간을 열었을 때, 이 기기 기록을 이 계정에 백업할지 아직 정하지 않았으면 백업하기 화면을 연다.
 * 로그인만 하면 쓸 수 있다. 한 번 정한 계정에는 다시 묻지 않는다 (설정 > 기기 기록 백업하기에서 바꾼다).
 */
export function LocalImportPrompt() {
  const db = useSQLiteContext();
  const navigation = useNavigationContainerRef();
  const { account } = useCloudState();
  const userId = account?.user_id ?? null;
  // 계정을 바꾸면 그 계정에도 물어봐야 한다.
  // boolean이면 앱을 켠 채 다른 계정으로 로그인했을 때 두 번째 계정에는 묻지 않는다.
  const askedForUserId = useRef<string | null>(null);
  const checkingForUserId = useRef<string | null>(null);

  useEffect(() => {
    if (!userId || askedForUserId.current === userId || !isAccountDb(db, userId)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    // 공간을 바꾸면 내비게이터도 새로 만들어져, 이 효과가 먼저 돌 때는 아직 이동할 수 없다.
    const open = () => {
      if (navigation.isReady()) router.push('/cloud-import');
      else timer = setTimeout(open, NAVIGATOR_RETRY_MS);
    };
    const check = () => {
      if (!active || askedForUserId.current === userId || checkingForUserId.current === userId) return;
      checkingForUserId.current = userId;
      shouldAskBackup(db)
        .then((ask) => {
          // 로그인 시점에는 기록이 없었다가, 이 계정 공간에서 첫 기록을 남길 수도 있다.
          // 그때도 한 번은 선택을 물어야 새 기록이 의도치 않게 기기 안에만 남지 않는다.
          if (active && ask && askedForUserId.current !== userId) {
            askedForUserId.current = userId;
            open();
          }
        })
        .finally(() => {
          if (checkingForUserId.current === userId) checkingForUserId.current = null;
        });
    };
    check();
    const unsubscribe = subscribeChanges(check);
    return () => {
      active = false;
      if (checkingForUserId.current === userId) checkingForUserId.current = null;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [db, userId, navigation]);

  return null;
}
