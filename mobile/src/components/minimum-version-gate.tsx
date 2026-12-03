import * as Application from 'expo-application';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Colors } from '@/constants/theme';
import { API_URL } from '@/api/client';
import { deviceLanguage } from '@/db/settings';

const CHECK_TIMEOUT_MS = 4000;
const STORE_URL = Platform.OS === 'android'
  ? 'https://play.google.com/store/apps/details?id=com.atelierlabs.keepsake'
  : 'https://apps.apple.com/kr/search?term=Keepsake';

/** 1, 1.2, 1.2.3 형태의 스토어 버전을 비교한다. */
export function isOlderVersion(current: string, minimum: string) {
  if (!/^\d+(\.\d+)*$/.test(current) || !/^\d+(\.\d+)*$/.test(minimum)) return false;
  const currentParts = current.split('.').map(Number);
  const minimumParts = minimum.split('.').map(Number);
  for (let index = 0; index < Math.max(currentParts.length, minimumParts.length); index += 1) {
    const difference = (currentParts[index] ?? 0) - (minimumParts[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

/**
 * 네이티브 스토어 버전이 관리자 설정 최소 버전보다 낮을 때만 앱을 막는다.
 * 서버에 닿지 않거나 개발 빌드/Expo Go처럼 버전을 알 수 없으면 사용을 막지 않는다.
 */
export function MinimumVersionGate({ onReady }: { onReady: () => void }) {
  const [minimum, setMinimum] = useState<string | null>(null);
  const [checked, setChecked] = useState(__DEV__);

  useEffect(() => {
    if (__DEV__) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null;
    const current = Application.nativeApplicationVersion;
    if (!platform || !current) {
      clearTimeout(timer);
      setChecked(true);
      return () => controller.abort();
    }
    fetch(`${API_URL}/app-version?platform=${platform}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<{ minimum_version?: string | null }>;
      })
      .then((body) => setMinimum(body.minimum_version && isOlderVersion(current, body.minimum_version) ? body.minimum_version : null))
      .catch(() => {}) // 연결 문제로 기존 앱을 잠그지 않는다.
      .finally(() => {
        clearTimeout(timer);
        setChecked(true);
      });
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  if (!checked) return <Loading />;
  if (minimum) return <UpdateRequired minimum={minimum} />;
  return <Ready onReady={onReady} />;
}

function Ready({ onReady }: { onReady: () => void }) {
  useEffect(onReady, [onReady]);
  return <Loading />;
}

function Loading() {
  return <View style={styles.loading}><ActivityIndicator color={Colors.light.accent} /></View>;
}

function UpdateRequired({ minimum }: { minimum: string }) {
  const language = deviceLanguage();
  const copy = {
    ko: { title: '새 버전이 필요해요', description: `Keepsake ${minimum} 이상으로 업데이트한 뒤 계속할 수 있어요.`, button: '스토어에서 업데이트하기' },
    en: { title: 'An update is required', description: `Update to Keepsake ${minimum} or later to continue.`, button: 'Update in the store' },
    ja: { title: 'アップデートが必要です', description: `Keepsake ${minimum}以降にアップデートしてから続けてください。`, button: 'ストアでアップデート' },
  }[language];
  return (
    <View style={styles.blocked}>
      <Text style={styles.title}>{copy.title}</Text>
      <Text style={styles.description}>
        {copy.description}
      </Text>
      <Pressable style={styles.button} onPress={() => void Linking.openURL(STORE_URL)}>
        <Text style={styles.buttonText}>{copy.button}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F4F1EC' },
  blocked: { flex: 1, justifyContent: 'center', padding: 32, gap: 14, backgroundColor: '#F4F1EC' },
  title: { fontSize: 24, fontWeight: '700', color: Colors.light.text },
  description: { fontSize: 16, lineHeight: 24, color: Colors.light.textSecondary },
  button: { alignSelf: 'flex-start', marginTop: 10, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 10, backgroundColor: Colors.light.accent },
  buttonText: { color: '#fff', fontWeight: '700' },
});
