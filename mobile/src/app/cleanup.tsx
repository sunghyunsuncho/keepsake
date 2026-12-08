import Ionicons from '@expo/vector-icons/Ionicons';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import type { Asset } from 'expo-media-library/legacy';
import { router, Stack } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AdBanner } from '@/components/ad-banner';
import { Button } from '@/components/button';
import {
  BottomBar,
  Centered,
  ColumnToggle,
  GRID_GAP,
  tileHeightFor,
  useTileWidth,
} from '@/components/pick';
import { CloseButton } from '@/components/stack-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { VideoBadge } from '@/components/video-badge';
import { Spacing } from '@/constants/theme';
import { useDbQuery } from '@/db/changes';
import { getSettings, setSetting } from '@/db/settings';
import { useTheme } from '@/hooks/use-theme';
import {
  CLEANUP_GUIDE,
  DELETE_NOTICE,
  clearCleanupPhotos,
  deleteLeftBehindPhotos,
  finishCleanup,
  loadCleanupPhotos,
} from '@/lib/cleanup';
import { trackEvent } from '@/lib/activity';
import { useCloudState } from '@/lib/cloud/engine';
import { useCloudSession } from '@/lib/cloud/session';
import { openSubscription } from '@/lib/cloud/subscribe';
import { localizeText, photoCount, useTranslation } from '@/lib/i18n';

/** 고르기를 마친 뒤 남기지 않은 사진을 살펴보고 지운다. 누른 사진은 지우지 않는다. */
export default function CleanupScreen() {
  const db = useSQLiteContext();
  const theme = useTheme();
  const { language } = useTranslation();
  const session = useCloudSession();
  const { account } = useCloudState();
  // 안전 보관을 쓰지 않는 사람(로그인 전, 로그인했지만 구독하지 않음)에게만 안내한다.
  // 로그인 상태나 계정을 아직 모르면 구독자에게 잠깐 비치지 않도록 감춘다.
  const pitchSecureStorage = session === null || (!!session && !!account && !account.subscription.can_upload);
  const { data: settings } = useDbQuery(() => getSettings(db), [db]);
  const [photos, setPhotos] = useState<Asset[] | null>(null);
  const [keptIds, setKeptIds] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [notDeleted, setNotDeleted] = useState(false);
  const [deletedCount, setDeletedCount] = useState<number | null>(null);

  const cancel = () => {
    clearCleanupPhotos();
    router.back();
  };

  // 전부 남기기로 고른 뒤 닫는 것도 정리를 마친 것이다. 헤더의 취소와 달리 후보를 비운다.
  const closeAfterReview = async () => {
    await finishCleanup();
    router.back();
  };

  useEffect(() => {
    loadCleanupPhotos()
      .then((loaded) => {
        setPhotos(loaded);
        // 다시 확인해 보니 지울 사진이 없다(그 사이 남겼거나 즐겨찾기). 고르기 화면의 후보도 비운다.
        if (loaded.length === 0) finishCleanup().catch(() => {});
      })
      .catch(() => setPhotos([]));
  }, []);

  const targets = useMemo(
    () => (photos ?? []).filter((asset) => !keptIds.has(asset.id)),
    [photos, keptIds],
  );
  const columns = settings?.pick_grid_columns ?? 3;
  const tileWidth = useTileWidth(columns);

  const toggle = (id: string) => {
    setKeptIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const remove = async () => {
    setDeleting(true);
    setNotDeleted(false);
    try {
      const deleted = await deleteLeftBehindPhotos(targets);
      setDeletedCount(deleted);
      if (deleted > 0) trackEvent('photos_cleaned', { count: deleted });
    } catch {
      // OS 확인 창에서 취소해도 여기로 온다. 사용자가 다시 시도할 수 있게 화면을 그대로 둔다.
      setNotDeleted(true);
    } finally {
      setDeleting(false);
    }
  };

  let content;
  if (deletedCount !== null) {
    content = (
      <Centered>
        <Ionicons name="checkmark-circle-outline" size={40} color={theme.accent} />
        <ThemedText style={styles.center}>
          {{ ko: `사진 ${deletedCount}장을 비웠어요`, en: `Cleared ${photoCount(language, deletedCount)}`, ja: `写真${deletedCount}枚を削除しました` }[language]}
        </ThemedText>
        {pitchSecureStorage && (
          <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
            남긴 사진의 원본은 기기 사진첩에 그대로 있어요.{'\n'}
            안전 보관을 쓰면 안전 앨범에 담은 사진은 기기에서 지워도 지켜져요.
          </ThemedText>
        )}
        <View style={styles.doneButtons}>
          <Button label="닫기" onPress={() => router.back()} />
          {pitchSecureStorage && (
            <Button
              label="안전 보관 알아보기"
              variant="secondary"
              // 로그인하지 않았으면 안전 보관 화면에서 로그인한다. 로그인했으면 구독으로 이어지므로 결제를 열기 전에는 준비 중이라고 알린다.
              onPress={() => (session ? openSubscription(() => router.replace('/cloud')) : router.replace('/cloud'))}
            />
          )}
        </View>
        <AdBanner maxHeight={250} />
      </Centered>
    );
  } else if (photos === null) {
    content = (
      <Centered>
        <ActivityIndicator />
      </Centered>
    );
  } else if (photos.length === 0) {
    content = (
      <Centered>
        <ThemedText style={styles.center}>정리할 사진이 없어요</ThemedText>
        <Button label="닫기" onPress={() => router.back()} />
      </Centered>
    );
  } else {
    content = (
      <>
        {/* 안내가 두세 줄이라 보기 버튼은 아래 줄에 따로 둔다. 옆에 두면 문구 높이에 밀려 위치가 어색하다. */}
        <View style={styles.header}>
          <View style={styles.guide}>
            <ThemedText type="small">{CLEANUP_GUIDE}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {DELETE_NOTICE}
            </ThemedText>
          </View>
          <View style={styles.toolbar}>
            <ThemedText type="smallBold">{photoCount(language, photos.length)}</ThemedText>
            <ColumnToggle
              value={columns}
              onChange={(next) => setSetting(db, 'pick_grid_columns', next)}
            />
          </View>
        </View>
        <FlashList
          key={columns}
          data={photos}
          numColumns={columns}
          keyExtractor={(asset) => asset.id}
          extraData={keptIds}
          contentContainerStyle={{ padding: GRID_GAP / 2, paddingBottom: Spacing.four }}
          renderItem={({ item }) => (
            <CleanupTile
              asset={item}
              width={tileWidth}
              height={tileHeightFor(item, tileWidth, columns)}
              marked={!keptIds.has(item.id)}
              onPress={() => toggle(item.id)}
            />
          )}
        />
        <BottomBar
          title={
            targets.length > 0
              ? {
                  ko: `${photos.length}장 중 ${targets.length}장을 지워요`,
                  en: `Delete ${targets.length} of ${photoCount(language, photos.length)}`,
                  ja: `${photos.length}枚中${targets.length}枚を削除します`,
                }[language]
              : '지울 사진이 없어요'
          }
          subtitle={
            notDeleted ? '지우지 않았어요. 다시 시도할 수 있어요.' : '한 번 더 확인한 뒤에 지워요'
          }
          action={
            targets.length > 0
              ? { label: '지우기', onPress: remove, loading: deleting }
              : { label: '닫기', onPress: closeAfterReview }
          }
        />
      </>
    );
  }

  return (
    <ThemedView style={styles.flex}>
      <Stack.Screen
        options={{
          headerRight: () => <CloseButton label="취소" onPress={cancel} />,
        }}
      />
      <SafeAreaView style={styles.flex} edges={['bottom']}>
        {content}
      </SafeAreaView>
    </ThemedView>
  );
}

function CleanupTile({
  asset,
  width,
  height,
  marked,
  onPress,
}: {
  asset: Asset;
  width: number;
  height: number;
  marked: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const { language } = useTranslation();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: marked }}
      accessibilityLabel={localizeText(language, marked ? '지울 사진' : '지우지 않을 사진')}
      style={{ width, height, margin: GRID_GAP / 2 }}>
      <Image source={{ uri: asset.uri }} style={styles.fill} contentFit="cover" recyclingKey={asset.id} />
      {asset.mediaType === 'video' && <VideoBadge duration={asset.duration} />}
      {marked && (
        <View style={[styles.fill, styles.markedOverlay]}>
          <View style={[styles.badge, { backgroundColor: theme.danger }]}>
            <Ionicons name="trash-outline" size={14} color="#fff" />
          </View>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  fill: { ...StyleSheet.absoluteFill },
  header: {
    gap: Spacing.three,
    padding: Spacing.three,
  },
  guide: { gap: Spacing.one },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  doneButtons: { alignSelf: 'stretch', gap: Spacing.two },
  markedOverlay: {
    backgroundColor: 'rgba(0,0,0,0.3)',
    alignItems: 'flex-end',
    padding: Spacing.one + 2,
  },
  badge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
