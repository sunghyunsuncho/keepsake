import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, ScrollView, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { ALL_ALBUM_TITLE, type AlbumChoice } from '@/db/albums';
import { useTheme } from '@/hooks/use-theme';
import { localizeText, useTranslation } from '@/lib/i18n';

/**
 * 사진을 고를 범위. 맨 앞은 '나의 순간들'(남긴 기록 전체)이고, 그 뒤로 내가 만든 앨범이 이어진다.
 * 안전 앨범은 방패 아이콘으로 기기 앨범과 구분한다. value가 null이면 전체.
 */
export function AlbumSourceChips({
  albums,
  value,
  onChange,
}: {
  albums: AlbumChoice[];
  value: string | null;
  onChange: (albumId: string | null) => void;
}) {
  const theme = useTheme();
  const { language } = useTranslation();
  const chips = [
    { id: null, title: localizeText(language, ALL_ALBUM_TITLE), cloud: false },
    ...albums.map((album) => ({ id: album.id, title: album.title, cloud: album.kind === 'cloud' })),
  ];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      accessibilityRole="radiogroup"
      accessibilityLabel={localizeText(language, '사진을 고를 앨범')}>
      {chips.map((chip) => {
        const active = chip.id === value;
        const color = active ? theme.onAccent : theme.text;
        return (
          <Pressable
            key={chip.id ?? 'all'}
            onPress={() => onChange(chip.id)}
            accessibilityRole="radio"
            accessibilityState={{ selected: active }}
            accessibilityLabel={chip.cloud ? `${chip.title}, ${localizeText(language, '안전 앨범이에요')}` : chip.title}
            style={({ pressed }) => [
              styles.chip,
              { backgroundColor: active ? theme.accent : theme.backgroundElement, opacity: pressed ? 0.72 : 1 },
            ]}>
            {chip.cloud && <Ionicons name="shield-checkmark-outline" size={14} color={color} />}
            <ThemedText type="smallBold" numberOfLines={1} localize={false} style={[styles.title, { color }]}>
              {chip.title}
            </ThemedText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { gap: Spacing.one, paddingHorizontal: Spacing.three, paddingBottom: Spacing.two },
  chip: {
    minHeight: 32,
    maxWidth: 200,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: Spacing.three,
    borderRadius: 16,
  },
  title: { flexShrink: 1 },
});
