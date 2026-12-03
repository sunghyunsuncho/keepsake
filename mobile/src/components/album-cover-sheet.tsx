import Ionicons from '@expo/vector-icons/Ionicons';
import { FlashList } from '@shopify/flash-list';
import { useEffect, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type ImageStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/stack-header';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import type { AlbumSummary } from '@/db/albums';
import { useTheme } from '@/hooks/use-theme';
import { localizeText, photoCount, useTranslation } from '@/lib/i18n';

// 기본 디자인 표지. 한 줄에 6개씩 두 줄이 차도록 12개를 둔다. 앨범으로 많이 묶는 주제(일상·여행·가족·기념일·계절)에서 골랐다.
// ZWJ로 합친 이모지(가족 등)는 기기마다 쪼개져 보일 수 있어 하나짜리만 쓴다.
const EMOJIS = ['🏡', '👶', '🐾', '☕️', '✈️', '🐚', '🌸', '🌿', '🎂', '🎄', '🎞️', '✨'];
/** 시트의 사진 줄에 보여 주는 장 수. 나머지는 [모두 보기]의 전체 화면 목록에서 고른다. */
const PREVIEW_COUNT = 20;
/** 전체 화면 목록의 한 줄 장 수 */
const GRID_COLUMNS = 4;
const GRID_GAP = 2;

/** momentId: 고른 사진의 id (공유 앨범에서는 항목 id) */
export type AlbumCoverChoice = { mode: AlbumSummary['coverMode']; momentId?: string | null; emoji?: string | null };

/**
 * 최신 사진, 앨범 안의 사진, 이모지 디자인 중 표지 방식을 고르는 시트.
 * 사진은 앞의 몇 장만 옆으로 넘겨 보고, [모두 보기]를 누르면 같은 창이 전체 화면 목록으로 바뀐다
 * (iOS는 떠 있는 Modal 위에 다른 Modal을 띄우지 못해 창을 새로 열지 않는다).
 * 사진은 renderPhoto로 그린다 (내 기록과 공유 앨범 항목이 그리는 방법이 다르다).
 */
export function AlbumCoverSheet<T extends { id: string }>({
  visible,
  items,
  renderPhoto,
  onChoose,
  onCancel,
}: {
  visible: boolean;
  items: T[];
  renderPhoto: (item: T, style: ImageStyle) => ReactNode;
  onChoose: (choice: AlbumCoverChoice) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { language } = useTranslation();
  const { width } = useWindowDimensions();
  const [showAll, setShowAll] = useState(false);
  // 다시 열면 시트부터 보여 준다.
  useEffect(() => {
    if (!visible) setShowAll(false);
  }, [visible]);

  const choosePhoto = (item: T) => onChoose({ mode: 'photo', momentId: item.id });
  const preview = items.slice(0, PREVIEW_COUNT);
  const more = items.length > preview.length;
  // FlashList는 칸마다 width / GRID_COLUMNS를 준다. 사진 사이에만 간격을 두려면 열마다 왼쪽 여백을
  // col × GAP / COLUMNS로 나눠야 마지막 열이 칸을 넘지 않는다.
  const tile = Math.floor((width - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS);
  const seeAllLabel = localizeText(language, '모두 보기');

  return (
    <Modal
      visible={visible}
      // 열려 있는 동안 transparent를 바꾸면 플랫폼에 따라 반영되지 않는다. 늘 투명으로 두고 전체 화면 목록은 배경으로 덮는다.
      transparent
      animationType="slide"
      // 전체 화면 목록에서는 뒤로 가기가 시트로 돌아간다.
      onRequestClose={() => (showAll ? setShowAll(false) : onCancel())}>
      {showAll ? (
        <View style={[styles.flex, { backgroundColor: theme.background, paddingTop: insets.top }]}>
          <View style={styles.gridHeader}>
            <BackButton label={localizeText(language, '앨범 표지로 돌아가기')} onPress={() => setShowAll(false)} />
            <View style={styles.flex}>
              <ThemedText type="smallBold" style={styles.center}>
                표지로 쓸 사진 고르기
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" style={styles.center} localize={false}>
                {photoCount(language, items.length)}
              </ThemedText>
            </View>
            {/* 제목을 가운데에 두기 위해 왼쪽 버튼만큼 자리를 비운다. */}
            <View style={styles.headerSpacer} />
          </View>
          <FlashList
            data={items}
            numColumns={GRID_COLUMNS}
            keyExtractor={(item) => item.id}
            contentContainerStyle={{ paddingBottom: insets.bottom + Spacing.four }}
            renderItem={({ item, index }) => (
              <Pressable
                onPress={() => choosePhoto(item)}
                accessibilityRole="button"
                accessibilityLabel={localizeText(language, '이 사진을 표지로')}
                style={{ marginLeft: ((index % GRID_COLUMNS) * GRID_GAP) / GRID_COLUMNS, marginBottom: GRID_GAP }}>
                {renderPhoto(item, { width: tile, height: tile })}
              </Pressable>
            )}
          />
        </View>
      ) : (
        <>
          <Pressable style={styles.backdrop} onPress={onCancel} accessibilityLabel={localizeText(language, '닫기')} />
          <View style={[styles.sheet, { backgroundColor: theme.background, paddingBottom: Spacing.five + insets.bottom }]}>
            <ThemedText type="smallBold">앨범 표지</ThemedText>
            <Pressable onPress={() => onChoose({ mode: 'latest' })} style={[styles.option, { backgroundColor: theme.backgroundElement }]}>
              <View style={styles.flex}>
                <ThemedText type="smallBold">최신 사진으로 자동 설정</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">앨범에 가장 최근에 담긴 사진을 표지로 써요.</ThemedText>
              </View>
            </Pressable>
            <ThemedText type="smallBold">기본 디자인</ThemedText>
            <View style={styles.emojis}>
              {EMOJIS.map((emoji) => (
                <Pressable key={emoji} onPress={() => onChoose({ mode: 'design', emoji })} style={[styles.emoji, { backgroundColor: theme.backgroundElement }]}>
                  <ThemedText style={styles.emojiText}>{emoji}</ThemedText>
                </Pressable>
              ))}
            </View>
            {items.length > 0 && (
              <>
                <View style={styles.photosHeader}>
                  <ThemedText type="smallBold" style={styles.flex}>
                    앨범 사진에서 고르기
                  </ThemedText>
                  <Pressable onPress={() => setShowAll(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={seeAllLabel}>
                    <ThemedText type="smallBold" style={{ color: theme.accent }} localize={false}>
                      {seeAllLabel} ({items.length})
                    </ThemedText>
                  </Pressable>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photos}>
                  {preview.map((item) => (
                    <Pressable key={item.id} onPress={() => choosePhoto(item)}>
                      {renderPhoto(item, styles.photo)}
                    </Pressable>
                  ))}
                  {/* 줄 끝까지 넘긴 사람에게도 나머지가 있다는 걸 알린다. */}
                  {more && (
                    <Pressable
                      onPress={() => setShowAll(true)}
                      accessibilityRole="button"
                      accessibilityLabel={seeAllLabel}
                      style={[styles.photo, styles.moreTile, { backgroundColor: theme.backgroundElement }]}>
                      <Ionicons name="grid-outline" size={20} color={theme.accent} />
                      <ThemedText type="small" style={[styles.moreText, { color: theme.accent }]} localize={false}>
                        {`+${items.length - preview.length}`}
                      </ThemedText>
                    </Pressable>
                  )}
                </ScrollView>
              </>
            )}
          </View>
        </>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { textAlign: 'center' },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { marginTop: 'auto', padding: Spacing.four, paddingBottom: Spacing.five, gap: Spacing.three, borderTopLeftRadius: Spacing.four, borderTopRightRadius: Spacing.four },
  option: { flexDirection: 'row', padding: Spacing.three, borderRadius: Spacing.three },
  emojis: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  emoji: { width: 48, height: 48, borderRadius: Spacing.two, alignItems: 'center', justifyContent: 'center' },
  emojiText: { fontSize: 24 },
  photosHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  photos: { gap: Spacing.two },
  photo: { width: 68, height: 68, borderRadius: Spacing.two, overflow: 'hidden' },
  moreTile: { alignItems: 'center', justifyContent: 'center', gap: 2 },
  moreText: { fontSize: 12, lineHeight: 16, fontWeight: 600 },
  gridHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Spacing.two, paddingVertical: Spacing.two },
  headerSpacer: { width: 44 },
});
