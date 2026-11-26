import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState } from 'react';
import { AppState, Modal, StyleSheet, View } from 'react-native';
import { setRecentsPreviewHidden } from '@modules/photo-meta';

import { Button } from '@/components/button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { isAuthenticating, LOCK_AFTER_MS, lockApp, unlockApp, useAppLock } from '@/lib/app-lock';

/**
 * 앱 잠금 화면. 잠겨 있으면 모든 화면 위를 덮고, 앱이 앞에 있을 때 바로 Face ID·지문을 묻는다.
 * 네이티브 모달(기록 화면 위의 시트 등)과 앱 안의 Modal 위에도 올라오도록 Modal로 띄우고,
 * Modal이 뜨기 전 한 프레임에도 기록이 비치지 않게 같은 색 View로 먼저 덮는다.
 * 잠금을 켜 두면 백그라운드에 있는 동안에도 덮어, 앱 전환 화면에 기록이 덜 비치게 한다.
 */
export function AppLockGate() {
  const { enabled, locked } = useAppLock();
  const theme = useTheme();
  const [away, setAway] = useState(AppState.currentState === 'background');
  const awaySince = useRef<number | null>(null);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'inactive' || next === 'background') {
        // iOS는 앱 전환 화면을 만들기 전에 inactive가 된다. 이때부터 덮어야 최근 앱 화면에
        // 기록이 비칠 틈이 없다. background도 받아 기기별 전환 순서에는 의존하지 않는다.
        setAway(true);
        // 확인 창(기기 암호 화면)을 띄우느라 나간 것은 자리를 비운 것이 아니다.
        if (!isAuthenticating()) awaySince.current ??= Date.now();
      } else if (next === 'active') {
        setAway(false);
        if (awaySince.current !== null && Date.now() - awaySince.current >= LOCK_AFTER_MS) lockApp();
        awaySince.current = null;
      }
    });
    return () => subscription.remove();
  }, []);

  // Android는 앱이 멈추는 순간 최근 앱 화면의 미리보기를 찍어 두어 아래 덮개가 늦는다. 잠금을 켜 두면 미리보기를 끈다.
  useEffect(() => {
    void setRecentsPreviewHidden(enabled).catch(() => {});
  }, [enabled]);

  // 잠겨 있고 앱이 앞에 있으면 바로 묻는다 (앱을 켤 때, 돌아올 때). 취소하면 [잠금 풀기]로 다시 묻는다.
  useEffect(() => {
    if (locked && !away && AppState.currentState === 'active') void unlockApp();
  }, [locked, away]);

  if (!enabled) return null;
  const cover = { backgroundColor: theme.background };
  return (
    <>
      {(locked || away) && <View style={[StyleSheet.absoluteFill, cover]} pointerEvents={locked ? 'auto' : 'none'} />}
      <Modal visible={locked} animationType="none" statusBarTranslucent onRequestClose={() => {}} supportedOrientations={['portrait', 'landscape']}>
        <View style={[styles.screen, cover]}>
          <Ionicons name="lock-closed" size={44} color={theme.textSecondary} />
          <ThemedText type="subtitle" style={styles.title}>
            Keepsake가 잠겨 있어요
          </ThemedText>
          <ThemedText themeColor="textSecondary" style={styles.text}>
            얼굴·지문 인식이나 휴대폰 암호로 열어 주세요.
          </ThemedText>
          <View style={styles.button}>
            <Button label="잠금 풀기" onPress={() => void unlockApp()} />
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.three, padding: Spacing.four },
  title: { textAlign: 'center' },
  text: { textAlign: 'center' },
  button: { alignSelf: 'stretch', marginTop: Spacing.three },
});
