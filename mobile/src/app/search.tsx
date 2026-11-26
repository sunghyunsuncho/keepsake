import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { MomentPhoto } from '@/components/moment-photo';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useDbQuery } from '@/db/changes';
import { type Moment, SEARCH_RESULT_LIMIT, searchMoments, searchTerms } from '@/db/moments';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useTheme } from '@/hooks/use-theme';
import { trackEvent } from '@/lib/activity';
import { formatFullDate } from '@/lib/dates';
import { localizeText, photoCount, useTranslation } from '@/lib/i18n';

const TYPING_DELAY_MS = 200;
const THUMB = 64;

// 기록 찾기: 남긴 메모와 장소로 기록을 찾는다. 기기 DB에서 찾으므로 로그인하지 않아도 된다.
// 결과를 누르면 결과 순서대로 옆으로 넘겨 보는 전체 화면을 연다.
export default function SearchScreen() {
  const db = useSQLiteContext();
  const theme = useTheme();
  const { language } = useTranslation();
  const keyboardInset = useKeyboardInset();
  const [text, setText] = useState('');
  // 글자를 칠 때마다 찾지 않고 잠깐 멈추면 찾는다.
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), TYPING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const { data: results } = useDbQuery(() => searchMoments(db, query), [db, query]);
  // 검색어 내용은 남기지 않는다. 찾았는지와 마지막 결과 수만 화면을 떠날 때 한 번 기록한다.
  const searched = useRef<number | null>(null);
  useEffect(() => {
    if (query && results) searched.current = results.length;
  }, [query, results]);
  useEffect(
    () => () => {
      if (searched.current !== null) trackEvent('moments_searched', { results: searched.current });
    },
    [],
  );

  const terms = searchTerms(query);
  const typing = text.trim() !== query;

  return (
    <ThemedView style={[styles.flex, { paddingBottom: keyboardInset }]}>
      <View style={[styles.field, { backgroundColor: theme.backgroundElement }]}>
        <Ionicons name="search" size={18} color={theme.textSecondary} />
        <TextInput
          value={text}
          onChangeText={setText}
          autoFocus
          placeholder={localizeText(language, '메모나 장소로 찾기')}
          placeholderTextColor={theme.textSecondary}
          style={[styles.input, { color: theme.text }]}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          accessibilityLabel={localizeText(language, '메모나 장소로 찾기')}
        />
        {text !== '' && (
          <Pressable onPress={() => setText('')} hitSlop={10} accessibilityLabel={localizeText(language, '검색어 지우기')}>
            <Ionicons name="close-circle" size={18} color={theme.textSecondary} />
          </Pressable>
        )}
      </View>

      {!query ? (
        <ThemedText themeColor="textSecondary" style={styles.hint}>
          남긴 메모와 장소에서 찾아요. 여러 낱말을 띄어 쓰면 모두 들어 있는 기록을 찾아요.
        </ThemedText>
      ) : !results || typing ? (
        <ActivityIndicator style={styles.hint} />
      ) : results.length === 0 ? (
        <ThemedText themeColor="textSecondary" style={styles.hint}>
          찾는 기록이 없어요.
        </ThemedText>
      ) : (
        <FlatList
          data={results}
          keyExtractor={(m) => m.id}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <ThemedText type="small" themeColor="textSecondary" style={styles.count}>
              {results.length >= SEARCH_RESULT_LIMIT
                ? {
                    ko: `최근 기록 ${SEARCH_RESULT_LIMIT}장까지 보여 줘요. 낱말을 더해 좁혀 보세요.`,
                    en: `Showing the latest ${SEARCH_RESULT_LIMIT}. Add a word to narrow it down.`,
                    ja: `最近の${SEARCH_RESULT_LIMIT}枚まで表示しています。言葉を足して絞り込んでください。`,
                  }[language]
                : photoCount(language, results.length)}
            </ThemedText>
          }
          renderItem={({ item }) => (
            <ResultRow
              moment={item}
              terms={terms}
              onPress={() => router.push({ pathname: '/viewer', params: { search: query, moment: item.id } })}
            />
          )}
        />
      )}
    </ThemedView>
  );
}

function ResultRow({ moment, terms, onPress }: { moment: Moment; terms: string[]; onPress: () => void }) {
  const theme = useTheme();
  const date = formatFullDate(moment.taken_at, moment.taken_tz_offset);
  const memo = memoSnippet(moment.memo, terms);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[date, moment.place_name, memo].filter(Boolean).join(', ')}
      style={({ pressed }) => [styles.row, { borderColor: theme.border, opacity: pressed ? 0.6 : 1 }]}>
      <MomentPhoto moment={moment} variant="thumb" style={styles.thumb} transition={100} />
      <View style={styles.flex}>
        <ThemedText type="small" themeColor="textSecondary" numberOfLines={1} localize={false}>
          {[date, moment.place_name].filter(Boolean).join(' · ')}
        </ThemedText>
        {memo !== '' && (
          <ThemedText numberOfLines={2} localize={false} style={styles.memo}>
            <Highlighted text={memo} terms={terms} />
          </ThemedText>
        )}
      </View>
    </Pressable>
  );
}

/** 찾은 낱말을 굵게 보여준다. 대소문자는 검색과 같은 기준(ASCII만)으로 맞춘다. */
function Highlighted({ text, terms }: { text: string; terms: string[] }) {
  const theme = useTheme();
  const lowered = text.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const parts: { text: string; hit: boolean }[] = [];
  let i = 0;
  while (i < text.length) {
    const hit = terms
      .filter((term) => lowered.startsWith(term, i))
      .sort((a, b) => b.length - a.length)[0];
    if (hit) {
      parts.push({ text: text.slice(i, i + hit.length), hit: true });
      i += hit.length;
    } else {
      const last = parts[parts.length - 1];
      if (last && !last.hit) last.text += text[i];
      else parts.push({ text: text[i], hit: false });
      i++;
    }
  }
  return (
    <>
      {parts.map((part, index) =>
        part.hit ? (
          <ThemedText key={index} localize={false} style={[styles.memo, styles.hit, { color: theme.accent }]}>
            {part.text}
          </ThemedText>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/** 메모가 길면 처음 찾은 낱말이 보이도록 그 조금 앞부터 자른다. 줄바꿈은 한 줄로 이어 붙인다. */
function memoSnippet(memo: string, terms: string[]) {
  const flat = memo.replace(/\s+/g, ' ').trim();
  const lowered = flat.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const first = Math.min(...terms.map((term) => lowered.indexOf(term)).filter((index) => index >= 0));
  if (!Number.isFinite(first) || first < SNIPPET_LEAD) return flat;
  return `…${flat.slice(first - SNIPPET_LEAD)}`;
}

const SNIPPET_LEAD = 12;

const styles = StyleSheet.create({
  flex: { flex: 1 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    margin: Spacing.three,
    paddingHorizontal: Spacing.three,
    borderRadius: Spacing.three,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: Spacing.two + 2 },
  hint: { textAlign: 'center', paddingHorizontal: Spacing.four, marginTop: Spacing.four },
  list: { paddingHorizontal: Spacing.three, paddingBottom: Spacing.six },
  count: { marginBottom: Spacing.one },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  thumb: { width: THUMB, height: THUMB, borderRadius: Spacing.two },
  memo: { fontSize: 15, lineHeight: 21 },
  hit: { fontWeight: 700 },
});
