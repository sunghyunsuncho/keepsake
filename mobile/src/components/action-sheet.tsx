import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { localizeText, useTranslation } from '@/lib/i18n';

// 선택지가 많은 메뉴. 안드로이드의 Alert는 버튼을 3개까지만 보여 줘서(나머지는 사라진다) 메뉴는 이 시트로 연다.
// Alert.alert와 같은 모양으로 부른다: showActionSheet(제목, 설명, [{ text, style, onPress }]).
// 항목에 icon을 주면 무엇을 하는지 알아보기 쉽게 아이콘을 앞에 붙이고, 그 시트의 항목은 왼쪽으로 맞춘다.
// 화면 맨 위(app/_layout.tsx)에 ActionSheetHost를 하나 둔다. 전체 화면 Modal 안에서 열 때는 그 Modal 안에도 하나 둔다
// (iOS는 떠 있는 Modal 위에 다른 Modal을 형제로 띄우지 못한다). 가장 나중에 붙은 호스트가 연다.

export type SheetAction = {
  text: string;
  style?: 'default' | 'destructive' | 'cancel';
  icon?: ComponentProps<typeof Ionicons>['name'];
  onPress?: () => void;
};
type Sheet = { title?: string; message?: string; actions: SheetAction[] };

const hosts: ((sheet: Sheet) => void)[] = [];

export function showActionSheet(title: string | undefined, message: string | undefined, actions: SheetAction[]) {
  hosts[hosts.length - 1]?.({ title, message, actions });
}

export function ActionSheetHost() {
  const theme = useTheme();
  const { t, language } = useTranslation();
  const insets = useSafeAreaInsets();
  const [sheet, setSheet] = useState<Sheet | null>(null);

  useEffect(() => {
    hosts.push(setSheet);
    return () => {
      hosts.splice(hosts.indexOf(setSheet), 1);
    };
  }, []);

  // 고른 항목은 시트가 다 닫힌 뒤에 실행한다. iOS는 닫히는 중인 Modal 위에 띄운 Alert를 Modal과 함께 없애서
  // ('앨범 지우기'의 확인 창이 뜨지 않았다) 닫힘이 끝났다는 onDismiss를 기다린다. Android는 onDismiss가 없어 시간으로 기다린다.
  // 고를 때마다 새 객체로 감싸, 이전 선택의 타이머가 그 사이 다시 연 시트에서 고른 항목을 일찍 실행하지 않게 한다.
  const pending = useRef<{ action: () => void } | null>(null);
  const runPending = () => {
    const next = pending.current;
    pending.current = null;
    next?.action();
  };
  const close = () => setSheet(null);
  const run = (action: SheetAction) => {
    const next = action.onPress ? { action: action.onPress } : null;
    pending.current = next;
    setSheet(null);
    // onDismiss가 오지 않는 경우(Android, 드물게 iOS)에도 실행되게 한다. 먼저 실행한 쪽이 비우므로 두 번 실행하지 않는다.
    if (next) {
      setTimeout(() => {
        if (pending.current === next) runPending();
      }, Platform.OS === 'ios' ? 1000 : 300);
    }
  };
  const actions = sheet?.actions.filter((action) => action.style !== 'cancel') ?? [];
  const cancel = sheet?.actions.find((action) => action.style === 'cancel');
  const withIcons = actions.some((action) => action.icon);

  return (
    <Modal visible={sheet !== null} transparent animationType="fade" onRequestClose={close} onDismiss={runPending}>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel={t('close')} />
      <View style={[styles.sheet, { backgroundColor: theme.background, paddingBottom: insets.bottom + Spacing.three }]}>
        {(sheet?.title || sheet?.message) && (
          <View style={styles.header}>
            {!!sheet?.title && (
              <ThemedText type="smallBold" style={styles.center}>
                {sheet.title}
              </ThemedText>
            )}
            {!!sheet?.message && (
              <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
                {sheet.message}
              </ThemedText>
            )}
          </View>
        )}
        {actions.map((action) => (
          <Pressable
            key={action.text}
            onPress={() => run(action)}
            accessibilityRole="button"
            // 아이콘 글꼴 글자가 이름에 섞이지 않게 글만으로 이름을 준다.
            accessibilityLabel={localizeText(language, action.text)}
            style={({ pressed }) => [
              styles.action,
              withIcons && styles.iconAction,
              { borderColor: theme.border, opacity: pressed ? 0.6 : 1 },
            ]}>
            {withIcons && (
              <Ionicons
                name={action.icon ?? 'ellipse-outline'}
                size={22}
                color={action.style === 'destructive' ? theme.danger : theme.text}
                style={!action.icon && styles.hidden}
              />
            )}
            <ThemedText
              style={[
                withIcons ? styles.iconText : styles.center,
                action.style === 'destructive' && { color: theme.danger },
              ]}>
              {action.text}
            </ThemedText>
          </Pressable>
        ))}
        <Pressable
          onPress={() => (cancel ? run(cancel) : close())}
          accessibilityRole="button"
          style={({ pressed }) => [styles.cancel, { backgroundColor: theme.backgroundElement, opacity: pressed ? 0.6 : 1 }]}>
          <ThemedText type="smallBold" style={styles.center}>
            {cancel?.text ?? t('cancel')}
          </ThemedText>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    marginTop: 'auto',
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.three,
    borderTopLeftRadius: Spacing.four,
    borderTopRightRadius: Spacing.four,
  },
  header: { gap: Spacing.one, paddingBottom: Spacing.two },
  center: { textAlign: 'center' },
  action: { paddingVertical: Spacing.three, borderTopWidth: StyleSheet.hairlineWidth },
  iconAction: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, paddingHorizontal: Spacing.two },
  iconText: { flex: 1 },
  hidden: { opacity: 0 },
  cancel: { marginTop: Spacing.two, paddingVertical: Spacing.three, borderRadius: Spacing.three },
});
