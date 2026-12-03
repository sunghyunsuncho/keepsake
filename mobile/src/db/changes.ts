import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// 쓰기 함수가 notifyChange()를 부르면 useDbQuery로 읽는 화면이 다시 읽는다.
// 데이터가 작고 화면이 몇 개뿐이라 테이블별로 나누지 않는다.
type Listener = () => void;
const listeners = new Set<Listener>();

// 여러 장을 한 번에 쓰는 동안(사진 수백 장 남기기)에는 알림을 모아 BATCH_NOTIFY_MS마다 한 번만 보낸다.
// 장마다 알리면 보이는 화면이 장마다 다시 읽고 다시 그려 앱이 멈춘 것처럼 됐다. 끝까지 미루지는 않아서
// 그동안에도 남긴 사진과 다른 곳의 변경(메모 저장 등)이 늦어도 이 간격 안에 화면에 반영된다.
const BATCH_NOTIFY_MS = 1000;
let batchDepth = 0;
let batchTimer: ReturnType<typeof setTimeout> | null = null;

function notifyListeners() {
  listeners.forEach((listener) => listener());
}

function flushBatch() {
  if (batchTimer === null) return;
  clearTimeout(batchTimer);
  batchTimer = null;
  notifyListeners();
}

export function notifyChange() {
  if (batchDepth > 0) {
    batchTimer ??= setTimeout(flushBatch, BATCH_NOTIFY_MS);
    return;
  }
  notifyListeners();
}

/** fn이 도는 동안 notifyChange를 BATCH_NOTIFY_MS마다 한 번으로 모으고, 끝나면 남은 알림을 바로 보낸다. */
export async function batchChanges<T>(fn: () => Promise<T>): Promise<T> {
  batchDepth += 1;
  try {
    return await fn();
  } finally {
    batchDepth -= 1;
    if (batchDepth === 0) flushBatch();
  }
}

export function subscribeChanges(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 화면에 들어올 때와, 화면이 보이는 동안 데이터가 바뀔 때 `load`를 다시 실행한다.
 * 뒤에 가려진 화면(다른 탭, 아래 스택)은 바뀐 것만 기억했다가 다시 보일 때 읽는다.
 * 메모를 입력하는 동안 사진첩·설정 화면까지 매번 다시 읽지 않기 위해서다.
 */
export function useDbQuery<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<Error | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  // 늦게 도착한 이전 요청이 최신 결과를 덮어쓰지 않도록 요청 번호를 비교한다.
  const requestId = useRef(0);
  // 읽는 중에 다시 바뀌면 겹쳐 읽지 않고, 끝난 뒤 한 번만 더 읽는다. 변경 알림이 몰려도(장소 찾기 결과 등)
  // 읽기가 쌓이지 않는다. deps가 바뀌면 새 runner가 바로 읽고, 이전 runner의 결과는 요청 번호로 버린다.
  const reload = useMemo(() => {
    let running = false;
    let again = false;
    const run = () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      const id = ++requestId.current;
      loadRef
        .current()
        .then((result) => {
          if (id === requestId.current) {
            setData(result);
            setError(null);
          }
        })
        .catch((e: unknown) => {
          if (id === requestId.current) setError(e instanceof Error ? e : new Error(String(e)));
        })
        .finally(() => {
          running = false;
          // deps가 바뀌어 새 runner가 생겼으면 이 runner는 더 읽지 않는다 (새 runner의 읽기를 버리게 된다).
          if (again && id === requestId.current) {
            again = false;
            run();
          }
        });
    };
    return run;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      reload();
      return () => {
        focused.current = false;
      };
    }, [reload]),
  );
  // 가려진 동안의 변경은 다시 보일 때(위의 focus effect) 반영된다.
  useEffect(() => subscribeChanges(() => focused.current && reload()), [reload]);

  return { data, error, reload };
}
