import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useRef, useState } from 'react';
import { Linking } from 'react-native';
import { ArrowCircleUpIcon, ArrowsClockwiseIcon, ChartPieSliceIcon, CloudArrowUpIcon, CreditCardIcon, DownloadSimpleIcon, HourglassIcon, SignOutIcon, TrashIcon, WifiHighIcon } from 'phosphor-react-native';

import { SettingsRow, SettingsSwitchRow, shortDateTime } from '@/components/settings-list';
import { useDbQuery } from '@/db/changes';
import { getSettings, setSetting } from '@/db/settings';
import { formatFullDate } from '@/lib/dates';
import { deleteAccount, signOut, syncCloud, useCloudState } from '@/lib/cloud/engine';
import { mySharedItemCount } from '@/lib/cloud/shared';
import { countMissingOriginals, PhotoSaveError, saveOriginalsToLibrary } from '@/lib/cloud/photos';
import { MANAGE_SUBSCRIPTION_URL, purchasesAvailable } from '@/lib/cloud/purchases';
import { useCloudSession } from '@/lib/cloud/session';
import { formatBytes } from '@/lib/storage';
import { photoCount, showAlert, useTranslation } from '@/lib/i18n';
import { DOWNLOAD_NOTE, UPLOAD_NOTE } from '@/lib/keep-awake';

// 설정 탭의 계정·보관 행들. 상태 판단은 서버가 준 subscription 값을 그대로 보여준다.
// 등급: 로그인하지 않으면 백업 없음 → 로그인하면 기록 백업(RecordBackupRows) → 구독하면 사진 보관(CloudLibraryRows).

/** 기기 사진첩 설정의 기록 백업 행. 로그인했을 때만 보인다 (로그인은 설정 탭 맨 위 계정 행에서 한다). */
export function RecordBackupRows() {
  const db = useSQLiteContext();
  const { language } = useTranslation();
  const session = useCloudSession();
  const { account, running, problem, lastSyncedAt } = useCloudState();
  // 이 계정에 이 기기 기록을 백업하지 않기로 했으면 알린다 (기록 백업 행은 계정의 기록만 맞추므로).
  const { data: settings } = useDbQuery(() => getSettings(db), [db]);
  if (!session) return null;

  return (
    <>
      <SettingsRow
        label="기록 백업"
        icon={ArrowsClockwiseIcon}
        value={problem ?? (lastSyncedAt ? shortDateTime(lastSyncedAt, language) : account ? null : '확인하는 중')}
        loading={running}
        onPress={() => syncCloud(db)}
      />
      {account && (
        <SettingsRow
          label="기기 기록 백업하기"
          icon={CloudArrowUpIcon}
          value={settings?.device_backup === 'off' ? '꺼져 있어요' : null}
          onPress={() => router.push({ pathname: '/cloud-import', params: { all: '1' } })}
        />
      )}
    </>
  );
}

/** 안전 사진첩 설정 행. 구독 중이거나 구독이 끝난 뒤 30일 유예 중인 사용자에게만 보인다. */
export function CloudLibraryRows() {
  const db = useSQLiteContext();
  const { language } = useTranslation();
  const { account, pendingUploads, uploadProgress } = useCloudState();
  const { data: settings } = useDbQuery(() => getSettings(db), [db]);
  const { data: missingOriginals } = useDbQuery(() => countMissingOriginals(db), [db]);
  const [downloading, setDownloading] = useState<{ done: number; total: number } | null>(null);
  // 같은 프레임에 두 번 눌려도 state는 아직 이전 값이므로 ref로 막는다.
  const saving = useRef(false);
  const subscription = account?.subscription;
  if (!account || !subscription?.can_download) return null;

  const fetchOriginals = async () => {
    if (saving.current) return;
    saving.current = true;
    setDownloading({ done: 0, total: missingOriginals ?? 0 });
    try {
      const result = await saveOriginalsToLibrary(db, (done, total) => setDownloading({ done, total }));
      showAlert(
        '기기 사진첩에 저장했어요',
        result.failed > 0
          ? {
              ko: `${result.failed}장은 저장하지 못했어요. 다시 시도해 주세요.`,
              en: `${photoCount(language, result.failed)} could not be saved. Please try again.`,
              ja: `${result.failed}枚は保存できませんでした。もう一度お試しください。`,
            }[language]
          : undefined,
      );
    } catch (e) {
      showAlert('사진을 저장하지 못했어요', e instanceof PhotoSaveError ? e.message : '잠시 후 다시 시도해 주세요.');
    } finally {
      saving.current = false;
      setDownloading(null);
    }
  };

  const grace = subscription.status === 'grace';
  const { usage } = account;

  return (
    <>
      {grace && (
        <SettingsRow
          label="사진 내려받기 기한"
          icon={HourglassIcon}
          value={subscription.grace_until ? formatFullDate(subscription.grace_until) : '30일'}
        />
      )}
      <SettingsRow label="사용한 공간" icon={ChartPieSliceIcon} value={`${formatBytes(usage.bytes_total)} / ${formatBytes(usage.max_bytes)}`} />
      {uploadProgress ? (
        <SettingsRow
          label="사진 올리는 중"
          icon={ArrowCircleUpIcon}
          value={`${uploadProgress.done}/${uploadProgress.total}`}
          note={UPLOAD_NOTE}
        />
      ) : (
        subscription.can_upload &&
        pendingUploads > 0 && <SettingsRow label="올릴 사진" icon={ArrowCircleUpIcon} value={photoCount(language, pendingUploads)} />
      )}
      {subscription.can_upload && (
        <SettingsSwitchRow
          label="Wi-Fi에서만 사진 올리기"
          icon={WifiHighIcon}
          value={settings?.wifi_only_upload ?? true}
          onValueChange={(value) => {
            setSetting(db, 'wifi_only_upload', value).then(() => syncCloud(db));
          }}
        />
      )}
      {(missingOriginals ?? 0) > 0 && (
        <SettingsRow
          label="원본을 기기 사진첩에 저장"
          icon={DownloadSimpleIcon}
          value={downloading ? `${downloading.done}/${downloading.total}` : photoCount(language, missingOriginals ?? 0)}
          // 받는 중에는 흐리게 하지 않는다 (안내 문구를 읽을 수 있게). 다시 눌러도 fetchOriginals가 무시한다.
          note={downloading ? DOWNLOAD_NOTE : null}
          chevron={downloading === null}
          onPress={fetchOriginals}
        />
      )}
      {purchasesAvailable && (
        <SettingsRow label="구독 관리" icon={CreditCardIcon} onPress={() => MANAGE_SUBSCRIPTION_URL && Linking.openURL(MANAGE_SUBSCRIPTION_URL)} />
      )}
    </>
  );
}

/** 로그아웃·계정 삭제 행. 로그인했을 때만 보인다. */
export function AccountRows() {
  const { language } = useTranslation();
  const session = useCloudSession();
  const [busy, setBusy] = useState(false);
  if (!session) return null;

  const confirmSignOut = () =>
    showAlert('로그아웃할까요?', '이 기기에만 보관한 기록으로 돌아가요. 이 계정의 기록은 다시 로그인하면 볼 수 있어요.', [
      { text: '취소', style: 'cancel' },
      {
        text: '로그아웃',
        onPress: async () => {
          setBusy(true);
          await signOut().finally(() => setBusy(false));
        },
      },
    ]);

  const confirmDelete = async () => {
    // 공유 앨범에 담은 사진(나간 앨범에 남긴 것 포함)도 내 파일이라 함께 지워진다. 구성원이 먼저 챙길 수 있게 알린다.
    const shared = await mySharedItemCount().catch(() => 0);
    const message = {
      ko: [
        '안전 보관한 사진과 기록이 바로 삭제되고 되돌릴 수 없어요. 이 기기에만 보관한 기록과, 이 기기 사진과 연결된 기록은 기기에 남아요.',
        shared > 0 &&
          `공유 앨범에 담은 사진 ${shared}장도 모든 구성원에게서 사라져요. 구성원이 간직하려면 삭제 전에 공유 앨범에서 기기 사진첩에 저장해야 해요. 앨범 관리자에게는 사진이 빠졌다고 알려요.`,
        purchasesAvailable && '구독은 자동으로 해지되지 않으니 스토어의 구독 관리에서 해지해 주세요.',
      ],
      en: [
        'Your securely stored photos and memories will be deleted right away. This cannot be undone. Memories kept only on this device, and memories linked to photos on this device, will stay on this device.',
        shared > 0 &&
          `The ${photoCount(language, shared)} you added to shared albums will also disappear for every member. Members who want to keep them need to save them to their device library before you delete your account. Album admins will be told that the photos were removed.`,
        purchasesAvailable && 'Your subscription is not canceled automatically. Please cancel it in your store’s subscription settings.',
      ],
      ja: [
        '安全保管した写真と思い出はすぐに削除され、元に戻せません。このデバイスだけに保存している思い出と、このデバイスの写真にひも付いた思い出はデバイスに残ります。',
        shared > 0 &&
          `共有アルバムに追加した写真${shared}枚も、すべてのメンバーから見られなくなります。残したいメンバーは、削除前に共有アルバムからデバイスのライブラリに保存する必要があります。アルバムの管理者には、写真が削除されたことをお知らせします。`,
        purchasesAvailable && 'サブスクリプションは自動では解約されません。ストアのサブスクリプション管理から解約してください。',
      ],
    }[language].filter(Boolean).join('\n\n');
    showAlert(
      '계정을 삭제할까요?',
      message,
      [
        { text: '취소', style: 'cancel' },
        {
          text: '삭제',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await deleteAccount();
              if (purchasesAvailable) {
                showAlert('계정을 삭제했어요', '구독 해지를 잊지 마세요.', [
                  { text: '나중에' },
                  { text: '구독 관리', onPress: () => MANAGE_SUBSCRIPTION_URL && Linking.openURL(MANAGE_SUBSCRIPTION_URL) },
                ]);
              } else {
                showAlert('계정을 삭제했어요');
              }
            } catch {
              showAlert('삭제하지 못했어요', '잠시 후 다시 시도해 주세요.');
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  };

  return (
    <>
      <SettingsRow label="로그아웃" icon={SignOutIcon} disabled={busy} onPress={confirmSignOut} chevron={false} />
      <SettingsRow label="계정 삭제" icon={TrashIcon} destructive disabled={busy} onPress={confirmDelete} />
    </>
  );
}
