import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { AppleLogoIcon, GoogleLogoIcon } from 'phosphor-react-native';

import { showActionSheet } from '@/components/action-sheet';
import { SettingsRow } from '@/components/settings-list';
import { reloadAccount, useCloudState } from '@/lib/cloud/engine';
import type { Account } from '@/lib/cloud/session';
import {
  appleSignInAvailable,
  describeSignInError,
  googleSignInAvailable,
  LinkConflict,
  linkSignInMethod,
  SignInCancelled,
  type SignInProvider,
  unlinkSignInMethod,
} from '@/lib/cloud/sign-in';
import { localizeText, showAlert, useTranslation } from '@/lib/i18n';

// 로그인 방법: 한 계정에 Apple과 Google을 함께 둘 수 있다. Apple 로그인은 iOS에만 있으므로,
// iPhone에서 Apple로 쓰던 사람이 Google을 더해 두면 Android로 바꿔도 같은 계정에 들어온다.
// 기록이 있는 두 계정을 합치지는 않는다 (docs/PLAN.md '로그인 방법 연결').

const LABELS: Record<SignInProvider, string> = { apple: 'Apple', google: 'Google' };

/** Apple로만 들어오는 iPhone 계정이면 Google을 더해 두라고 권한다. */
export function needsGoogleLink(account: Account | null) {
  return (
    Platform.OS === 'ios' &&
    googleSignInAvailable &&
    !!account &&
    signInMethodsOf(account).length === 1 &&
    signInMethodsOf(account)[0] === 'apple'
  );
}

/**
 * 계정의 로그인 방법. 이 값을 주지 않는 예전 서버도 있어(앱을 서버보다 먼저 배포한 경우) 없으면 빈 목록으로 본다.
 * 그대로 읽으면 설정 탭을 열 때 앱이 종료됐다.
 */
function signInMethodsOf(account: Account): SignInProvider[] {
  return account.sign_in_methods ?? [];
}

/** 로그인 방법을 더한다. 성공·실패를 알린다. 취소하면 아무 말도 하지 않는다. */
export async function linkWithAlerts(provider: SignInProvider) {
  try {
    await linkSignInMethod(provider);
    await reloadAccount().catch(() => {});
    showAlert(
      provider === 'google' ? 'Google을 연결했어요' : 'Apple을 연결했어요',
      provider === 'google'
        ? '이제 Android에서도 Google로 로그인하면 이 계정의 기록과 사진을 그대로 볼 수 있어요.'
        : '이제 Apple로 로그인해도 이 계정으로 들어와요.',
    );
  } catch (e) {
    if (e instanceof SignInCancelled) return;
    if (e instanceof LinkConflict) {
      showAlert(
        '이미 다른 계정에서 쓰고 있어요',
        '이 로그인은 기록이 있는 다른 Keepsake 계정에 쓰이고 있어서 연결할 수 없어요. 두 계정의 기록을 합치지는 않아요. 다른 계정으로 연결하거나, 그 계정에서 기록을 정리한 뒤 다시 시도해 주세요.',
      );
      return;
    }
    showAlert('연결하지 못했어요', describeSignInError(e));
  }
}

/** 설정 > 계정의 로그인 방법 행. 연결된 방법은 '연결됨', 아니면 누르면 연결한다. */
export function SignInMethodRows() {
  const { language } = useTranslation();
  const { account } = useCloudState();
  const [busy, setBusy] = useState(false);
  const [apple, setApple] = useState(false);
  useEffect(() => {
    appleSignInAvailable().then(setApple, () => {});
  }, []);
  if (!account) return null;
  const methods = signInMethodsOf(account);
  const available: Record<SignInProvider, boolean> = { apple, google: googleSignInAvailable };

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };

  const unlink = (provider: SignInProvider) =>
    showActionSheet(
      localizeText(language, LABELS[provider]),
      localizeText(
        language,
        methods.length > 1
          ? '연결을 끊으면 이 방법으로는 이 계정에 로그인할 수 없어요.'
          : '로그인 방법이 하나뿐이라 끊을 수 없어요.',
      ),
      [
        ...(methods.length > 1
          ? [
              {
                text: localizeText(language, '연결 끊기'),
                style: 'destructive' as const,
                onPress: () =>
                  void run(async () => {
                    try {
                      await unlinkSignInMethod(provider);
                      await reloadAccount();
                    } catch {
                      showAlert('연결을 끊지 못했어요', '잠시 후 다시 시도해 주세요.');
                    }
                  }),
              },
            ]
          : []),
        { text: localizeText(language, '닫기'), style: 'cancel' as const },
      ],
    );

  // 연결했거나 이 기기에서 연결할 수 있는 방법만 보인다 (Android에는 Apple 로그인이 없다).
  const providers = (['apple', 'google'] as const).filter((p) => methods.includes(p) || available[p]);
  return (
    <>
      {providers.map((provider) => {
        const linked = methods.includes(provider);
        return (
          <SettingsRow
            key={provider}
            label={`${localizeText(language, '로그인 방법')} · ${LABELS[provider]}`}
            icon={provider === 'apple' ? AppleLogoIcon : GoogleLogoIcon}
            value={localizeText(language, linked ? '연결됨' : '연결하기')}
            disabled={busy}
            onPress={() => (linked ? unlink(provider) : void run(() => linkWithAlerts(provider)))}
          />
        );
      })}
    </>
  );
}
