import Ionicons from '@expo/vector-icons/Ionicons';
import { existingIds } from '@modules/photo-meta';
import { Image, type ImageContentFit } from 'expo-image';
import * as MediaLibrary from 'expo-media-library/legacy';
import { useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';

import { MomentVideo } from '@/components/moment-video';
import { ThemedText } from '@/components/themed-text';
import { VideoBadge } from '@/components/video-badge';
import { Spacing } from '@/constants/theme';
import { setMomentSource, type Moment } from '@/db/moments';
import { useTheme } from '@/hooks/use-theme';
import { cloudImageUri, cloudOriginalUrl } from '@/lib/cloud/photos';
import { useCloudSession } from '@/lib/cloud/session';
import { hasLimitedPhotoAccess, subscribeLibraryChanges } from '@/lib/photos';

export type PhotoMoment = Pick<
  Moment,
  | 'id'
  | 'source_asset_id'
  | 'source_uri'
  | 'source_missing'
  | 'media_type'
  | 'duration'
  | 'display_uploaded'
  | 'thumb_uploaded'
  | 'original_uploaded'
  | 'compact_uploaded'
>;

type Props = {
  moment: PhotoMoment;
  /**
   * original: 크게 볼 때. 사진첩 원본이 없으면 Cloud 원본을 받는다. 동영상은 재생한다.
   * thumb: 목록·표지처럼 작게 그릴 때. 사진첩 원본이 없으면 Cloud 썸네일(없으면 표시용)을 받는다.
   */
  variant?: 'display' | 'thumb' | 'original';
  style: StyleProp<ImageStyle>;
  contentFit?: ImageContentFit;
  transition?: number;
  /** 지워진 사진일 때 설명 문구까지 보여줄지 (작은 카드는 아이콘만) */
  explainMissing?: boolean;
  /** 동영상 썸네일에 재생 시간 표시를 붙일지 (기본 true) */
  badge?: boolean;
  /** 옆으로 넘겨 보는 화면에서 지금 보이는 페이지인지. 동영상은 보이는 페이지만 재생한다. */
  active?: boolean;
};

/**
 * 기록의 사진. 앱은 사진을 보관하지 않으므로 기기 사진첩 원본을 그대로 그리고,
 * 원본이 없으면(지워진 사진, 다른 기기에서 남긴 기록) Cloud에 있는 사진을 받아 그린다.
 * 둘 다 없으면 지워진 사진으로 보여준다.
 */
export function MomentPhoto({ moment, variant = 'display', ...props }: Props) {
  if (moment.media_type === 'video' && variant === 'original') {
    return (
      <MomentVideo
        moment={moment}
        style={props.style as StyleProp<ViewStyle>}
        contentFit={props.contentFit === 'cover' ? 'cover' : 'contain'}
        active={props.active}
        poster={<MomentImage moment={moment} {...props} style={StyleSheet.absoluteFill} />}
      />
    );
  }
  if (moment.media_type !== 'video' || props.badge === false) {
    return <MomentImage moment={moment} variant={variant} {...props} />;
  }
  // 동영상 썸네일(대표 장면) 위에 재생 시간을 겹친다. 크기는 바깥 칸이 정한다.
  return (
    <View style={[props.style as StyleProp<ViewStyle>, styles.clip]}>
      <MomentImage moment={moment} variant={variant} {...props} style={StyleSheet.absoluteFill} />
      <VideoBadge duration={moment.duration} />
    </View>
  );
}

/**
 * 사진(동영상은 대표 장면)을 그린다.
 */
function MomentImage({ moment, variant = 'display', style, contentFit = 'cover', transition, explainMissing }: Props) {
  const db = useSQLiteContext();
  const session = useCloudSession();
  // 이번에 사진첩 원본을 그리지 못했으면 true. 지워진 사진으로 표시돼 있어도 한 번은 사진첩을 먼저 시도한다
  // (사진첩에서 다시 보이게 된 경우 표시를 되돌리기 위해).
  const [libraryFailed, setLibraryFailed] = useState(false);
  const [cloudUri, setCloudUri] = useState<string | null>(null);
  const [cloudFailed, setCloudFailed] = useState(false);
  // Cloud 썸네일을 받지 못했으면 표시용으로 다시 시도한다 (다른 기기에서 지운 직후 등 표시가 늦은 경우).
  const [thumbFailed, setThumbFailed] = useState(false);

  // 다른 기록을 그리게 되거나(목록 재사용) 주소가 바뀌면 처음부터 다시 시도한다.
  // 그리기 전에 바꿔서, 재사용된 칸에 이전 기록의 사진이 잠깐 보이지 않게 한다.
  const sourceKey = `${moment.id}|${moment.source_uri ?? ''}`;
  const [triedKey, setTriedKey] = useState(sourceKey);
  if (triedKey !== sourceKey) {
    setTriedKey(sourceKey);
    setLibraryFailed(false);
    setCloudUri(null);
    setCloudFailed(false);
    setThumbFailed(false);
  }

  // 그릴 주소를 아직 모르면(이전 버전에서 남긴 기록) 사진첩에서 찾아 저장한다.
  useEffect(() => {
    if (!moment.source_uri) refreshSource(db, moment);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, moment.id, moment.source_asset_id, moment.source_uri]);

  const libraryUri = !libraryFailed ? moment.source_uri : null;

  // 이미 그린 사진첩 원본은 메모리 캐시로 계속 그려지므로, 사진첩이 바뀌거나 앱으로 돌아오면
  // 원본이 아직 있는지 다시 확인한다. 지워졌으면 표시가 바뀌어 다시 그리면서 '지워진 사진'이 된다.
  const drawn = useRef<DrawnPhoto>({ db, moment });
  useEffect(() => {
    drawn.current.db = db;
    drawn.current.moment = moment;
  });
  const drawsLibrary = CAN_RECHECK_LIBRARY && !!libraryUri && !!moment.source_asset_id && !moment.source_missing;
  useEffect(() => (drawsLibrary ? watchDrawnPhoto(drawn.current) : undefined), [drawsLibrary]);

  // 원본이 아직 Cloud에 없으면(표시용만 올라간 경우) 크게 볼 때도 표시용 사진을 보여준다.
  const cloudVariant =
    variant === 'original' && moment.original_uploaded
      ? 'original'
      : variant === 'thumb' && moment.thumb_uploaded && !thumbFailed
        ? 'thumb'
        : moment.display_uploaded
          ? 'display'
          : null;
  const tryCloud = !libraryUri && !!session && !!cloudVariant && !cloudFailed;

  const failCloud = useCallback(() => {
    if (cloudVariant === 'thumb' && moment.display_uploaded) {
      setThumbFailed(true);
      setCloudUri(null);
    } else {
      setCloudFailed(true);
    }
  }, [cloudVariant, moment.display_uploaded]);

  useEffect(() => {
    if (!tryCloud || cloudUri || !cloudVariant) return;
    let cancelled = false;
    (cloudVariant === 'original' ? cloudOriginalUrl(moment.id) : cloudImageUri(moment.id, cloudVariant))
      .then((uri) => !cancelled && setCloudUri(uri))
      .catch(() => !cancelled && failCloud());
    return () => {
      cancelled = true;
    };
  }, [tryCloud, cloudUri, cloudVariant, moment.id, failCloud]);

  const uri = libraryUri ?? (tryCloud ? cloudUri : null);
  const waiting = !libraryUri && tryCloud && !cloudUri;
  if (!uri) {
    // 사진 자리의 크기만 쓰므로 View에도 같은 스타일을 준다.
    const box = style as StyleProp<ViewStyle>;
    return waiting ? <View style={box} /> : <MissingPhoto style={box} explain={explainMissing} />;
  }
  return (
    <Image
      source={{ uri }}
      style={style}
      contentFit={contentFit}
      recyclingKey={moment.id}
      // 사진첩 원본은 기기에 이미 있는 파일이라 디스크에 사본을 두지 않는다. 디스크 캐시가 있으면 사진첩에서
      // 지운 사진도 계속 그려져 '지워진 사진'을 알아채지 못한다. 지워진 것으로 표시된 사진을 다시 확인할 때는
      // 메모리 캐시도 건너뛰어 실제로 사진첩에 있는지 본다. Cloud 사진은 내려받은 것을 디스크에 둔다.
      cachePolicy={uri === libraryUri ? (moment.source_missing ? 'none' : 'memory') : undefined}
      transition={transition}
      onLoad={() => {
        if (uri === libraryUri && moment.source_missing) {
          setMomentSource(db, moment.id, { missing: false });
        }
      }}
      onError={() => {
        if (uri === libraryUri) {
          setLibraryFailed(true);
          refreshSource(db, moment);
        } else {
          failCloud();
        }
      }}
    />
  );
}

// 지금 사진첩 원본으로 그리고 있는 사진. 사진첩이 바뀌거나 앱으로 돌아오면 한 번에 모아 확인한다.
// 사진마다 구독하거나 따로 묻지 않는다 (목록에 그린 사진이 수백 장일 수 있다).
// 한 번에 확인할 수 있는 iOS만 한다. Android는 사진마다 파일을 열어야 해서 앱으로 돌아올 때마다 하기엔 무겁다.
// 그 경우와 이 기능이 없는 이전 네이티브 빌드는 지금처럼 다시 그리다 실패할 때(onError) 확인한다.
const CAN_RECHECK_LIBRARY = Platform.OS === 'ios';
type DrawnPhoto = { db: SQLiteDatabase; moment: PhotoMoment };
const drawnPhotos = new Set<DrawnPhoto>();
let stopWatchingLibrary: (() => void) | null = null;
let rechecking = false;
let recheckAgain = false;

function watchDrawnPhoto(photo: DrawnPhoto) {
  drawnPhotos.add(photo);
  stopWatchingLibrary ??= subscribeLibraryChanges(recheckDrawnPhotos);
  return () => {
    drawnPhotos.delete(photo);
    if (drawnPhotos.size === 0) {
      stopWatchingLibrary?.();
      stopWatchingLibrary = null;
    }
  };
}

/** 그리고 있는 사진 중 사진첩에서 지워진 것을 '지워진 사진'으로 표시한다. 확인 중에 다시 불리면 끝난 뒤 한 번 더 본다. */
async function recheckDrawnPhotos() {
  if (rechecking) {
    recheckAgain = true;
    return;
  }
  rechecking = true;
  try {
    do {
      recheckAgain = false;
      const photos = [...drawnPhotos].filter(({ moment }) => moment.source_asset_id && !moment.source_missing);
      const ids = [...new Set(photos.map(({ moment }) => moment.source_asset_id!))];
      const existing = ids.length > 0 ? await existingIds(ids) : null;
      // 이전 네이티브 빌드면 확인하지 않는다. 일부 사진만 허용한 상태면 찾지 못해도 지워졌다고 볼 수 없다 (refreshSource와 같다).
      if (!existing || existing.length === ids.length || (await hasLimitedPhotoAccess())) continue;
      const found = new Set(existing);
      // 같은 기록을 여러 곳에 그려도(목록과 카드) 한 번만 쓴다.
      const marked = new Set<string>();
      for (const { db, moment } of photos) {
        if (found.has(moment.source_asset_id!) || marked.has(moment.id)) continue;
        marked.add(moment.id);
        await setMomentSource(db, moment.id, { missing: true });
      }
    } while (recheckAgain);
  } catch {
    // 다음 변경이나 복귀 때 다시 확인한다. 그리기에 실패하면 onError에서도 확인한다.
  } finally {
    rechecking = false;
  }
}

/**
 * 사진첩에서 사진을 다시 찾아 연결 상태를 고친다. 그리기 실패만으로 지워졌다고 보지 않는다:
 * iCloud에만 있는 사진은 오프라인이면 그리지 못하고, Android는 사진을 옮기면 주소가 바뀐다.
 * 사진이 없으면 null이고, 예외(권한 없음)일 때는 알 수 없으므로 표시를 바꾸지 않는다.
 */
function refreshSource(db: SQLiteDatabase, moment: PhotoMoment) {
  if (!moment.source_asset_id) return;
  MediaLibrary.getAssetInfoAsync(moment.source_asset_id, { shouldDownloadFromNetwork: false })
    .then(async (asset) => {
      if (!asset) {
        if (!moment.source_missing && !(await hasLimitedPhotoAccess())) {
          return setMomentSource(db, moment.id, { missing: true });
        }
      } else if (asset.uri !== moment.source_uri || moment.source_missing) {
        return setMomentSource(db, moment.id, { uri: asset.uri, missing: false });
      }
    })
    .catch(() => {});
}

function MissingPhoto({ style, explain }: { style: StyleProp<ViewStyle>; explain?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[style, styles.missing, { backgroundColor: theme.backgroundElement }]}>
      <Ionicons name="image-outline" size={explain ? 32 : 24} color={theme.textSecondary} />
      {explain && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
          기기 사진첩에서 찾을 수 없는 사진이에요.{'\n'}메모와 장소, 날짜는 그대로 남아 있어요.
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  missing: { alignItems: 'center', justifyContent: 'center', gap: Spacing.two, padding: Spacing.three },
  center: { textAlign: 'center' },
  clip: { overflow: 'hidden' },
});
