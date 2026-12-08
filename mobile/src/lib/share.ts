import { Directory, File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import type { Moment } from '@/db/moments';
import { trackEvent } from '@/lib/activity';
import { showAlert } from '@/lib/i18n';
import { downloadTo } from '@/lib/cloud/photos';
import { assetFileUri } from '@/lib/photos';
import { cacheDir } from '@/lib/storage';

type ShareMoment = Pick<
  Moment,
  | 'id'
  | 'source_asset_id'
  | 'source_missing'
  | 'media_type'
  | 'original_filename'
  | 'original_uploaded'
  | 'display_uploaded'
  | 'compact_uploaded'
>;

export class ShareUnavailable extends Error {}

/** 보낼 파일을 둘 곳. 보낼 때마다 비워서 받은 원본이 캐시에 쌓이지 않게 한다. */
const SHARE_DIR = 'share';

/**
 * 기록의 사진·동영상을 다른 앱(메신저, 메일 등)으로 보낸다. 앱은 사진을 복사해 두지 않으므로
 * 기기 사진첩 원본을 그대로 보내고, 사진첩에 없으면(지운 사진, 다른 기기에서 남긴 기록) Cloud에서 받아 보낸다.
 * Cloud는 원본이 있으면 원본, 없으면 효율 보관 파일(사진은 표시용, 동영상은 720p)을 보낸다.
 * 메모와 장소는 보내지 않는다 (사진 파일 안의 촬영 정보는 원본 그대로다).
 */
export async function shareMoment(moment: ShareMoment) {
  if (!(await Sharing.isAvailableAsync())) throw new ShareUnavailable();
  const video = moment.media_type === 'video';
  const { uri, source } = (await deviceFile(moment)) ?? { uri: await cloudFile(moment), source: 'cloud' as const };
  if (!uri) throw new ShareUnavailable();
  // iOS는 mimeType을 주면 파일 이름에 확장자를 하나 더 붙일 수 있어(IMG.HEIC.heic) Android에만 준다.
  await Sharing.shareAsync(uri, Platform.OS === 'android' ? { mimeType: mimeTypeOf(uri, video) } : undefined);
  trackEvent('moment_shared', { media: moment.media_type, source });
}

async function deviceFile(moment: ShareMoment) {
  if (!moment.source_asset_id || moment.source_missing) return null;
  // iCloud에만 있는 원본은 받아야 파일이 생긴다 (업로드와 같다).
  const info = await MediaLibrary.getAssetInfoAsync(moment.source_asset_id, { shouldDownloadFromNetwork: true }).catch(
    () => null,
  );
  const uri = info && assetFileUri(info);
  // iOS 동영상의 localUri에는 '#'로 시작하는 꼬리가 붙을 수 있다. 파일 주소만 넘긴다.
  return uri ? { uri: uri.split('#')[0], source: 'device' as const } : null;
}

async function cloudFile(moment: ShareMoment) {
  const variant = moment.original_uploaded
    ? 'original'
    : moment.media_type === 'video' && moment.compact_uploaded
      ? 'compact'
      : moment.display_uploaded
        ? 'display'
        : null;
  if (!variant) return null;
  const dir = freshShareDir();
  // 받는 앱에 보일 파일 이름. 원본이면 원래 이름을 쓰고, 확장자는 받은 파일에 맞춘다.
  const base = (moment.original_filename?.replace(/\.[^.]+$/, '') || 'Keepsake').replace(/[/\\:]/g, '_');
  const temporary = new File(dir, `${moment.id}.download`);
  const extension = await downloadTo(moment.id, variant, temporary);
  const named = new File(dir, `${base}.${extension || (moment.media_type === 'video' ? 'mp4' : 'jpg')}`);
  // move()는 비동기다. 끝나기 전에 URI를 공유하면 일부 기기에서 받는 앱이 아직 없는 파일을 연다.
  await temporary.move(named);
  return named.uri;
}

function freshShareDir() {
  const old = new Directory(Paths.cache, SHARE_DIR);
  try {
    if (old.exists) old.delete();
  } catch {
    // 지우지 못해도 보내기는 이어 간다. 다음에 다시 비운다.
  }
  return cacheDir(SHARE_DIR);
}

const MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  '3gp': 'video/3gpp',
};

/** Android는 이 값으로 받을 앱을 고른다. 모르는 확장자는 종류만 알린다. */
function mimeTypeOf(uri: string, video: boolean) {
  const extension = uri.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]?.toLowerCase();
  return (extension && MIME_TYPES[extension]) || (video ? 'video/*' : 'image/*');
}

/** 화면에서 부르는 보내기. 실패하면 이유를 알린다. 받는 중에는 다시 누르지 못하게 busy를 바꾼다. */
export async function shareMomentFromScreen(moment: ShareMoment, setBusy: (busy: boolean) => void) {
  setBusy(true);
  try {
    await shareMoment(moment);
  } catch (e) {
    if (e instanceof ShareUnavailable) {
      showAlert('보낼 수 있는 사진이 없어요', '기기 사진첩에서 지워졌고 안전 보관에도 없는 사진이에요.');
    } else {
      showAlert('사진을 보내지 못했어요', '인터넷 연결을 확인하고 다시 시도해 주세요.');
    }
  } finally {
    setBusy(false);
  }
}
