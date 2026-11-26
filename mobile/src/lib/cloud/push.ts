import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { cloudApi } from '@/lib/cloud/session';
import { getCurrentLanguage, localizeText } from '@/lib/i18n';

// 서버가 보내는 알림(구독 만료 후 유예 알림, 공유 앨범의 댓글·새 사진·용량 안내)을 받을 Expo 푸시 토큰을 서버에 알린다.
// 알림 문구는 서버가 만들므로 앱 언어도 함께 보낸다 (언어를 바꾸면 다시 알린다).
// EAS 프로젝트가 연결되지 않은 개발 빌드에서는 토큰을 받을 수 없으므로 건너뛴다.

/**
 * 서버 알림을 받는 Android 알림 채널. 서버가 같은 ID로 보낸다 (backend/app/jobs.py ANDROID_CHANNEL_ID).
 * ID는 이미 만들어진 기기가 있어 바꾸지 않는다 (바꾸면 옛 채널이 설정에 남는다). 이름은 다시 만들 때 바뀐다.
 */
const PUSH_CHANNEL_ID = 'cloud';

const projectId: string | undefined =
  Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;

/** ask가 true면 권한을 묻는다 (구독 직후, 공유 앨범을 만들거나 참여하거나 처음 댓글을 남길 때). false면 이미 허용된 경우에만 등록한다. */
export async function registerPushToken({ ask }: { ask: boolean }) {
  if (!projectId) return;
  try {
    let { granted } = await Notifications.getPermissionsAsync();
    if (!granted && ask) granted = (await Notifications.requestPermissionsAsync()).granted;
    if (!granted) return;
    if (Platform.OS === 'android') {
      // 토큰을 알릴 때마다 만든다 (같은 ID면 이름만 앱 언어로 바뀐다. 언어를 바꾸면 다시 불린다).
      await Notifications.setNotificationChannelAsync(PUSH_CHANNEL_ID, {
        name: localizeText(getCurrentLanguage(), '공유 앨범·안전 보관'),
        description: localizeText(getCurrentLanguage(), '공유 앨범의 댓글과 새 사진, 안전 보관 구독 안내'),
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    await cloudApi.PUT('/account/devices', {
      body: { expo_push_token: data, platform: Platform.OS === 'ios' ? 'ios' : 'android', language: getCurrentLanguage() },
    });
  } catch {
    // 알림은 부가 기능이라 실패해도 Cloud 사용을 막지 않는다. 앱을 다음에 실행할 때 다시 시도한다.
  }
}

/**
 * 로그아웃 전에 이 기기를 계정의 알림에서 뺀다 (로그아웃한 휴대폰에 그 계정의 댓글 알림이 오지 않게).
 * 세션이 있을 때 불러야 한다. 로그아웃을 붙잡지 않게 실패하거나 오래 걸리면 넘어간다.
 */
export async function unregisterPushToken() {
  if (!projectId) return;
  const attempt = (async () => {
    const { granted } = await Notifications.getPermissionsAsync();
    if (!granted) return;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    await cloudApi.DELETE('/account/devices', { params: { query: { token: data } } });
  })().catch(() => {});
  await Promise.race([attempt, new Promise((done) => setTimeout(done, 3000))]);
}
