import { FlatList, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Library = { name: string; version: string; license: string; copyright: string };

const EXPO = 'Copyright (c) 2015-present 650 Industries, Inc. (aka Expo)';

// 앱에 들어가는 패키지 (package.json dependencies, 빌드 도구 제외). 버전·라이선스·저작권은 node_modules에서 옮겨 적었다.
// 패키지를 추가하거나 올리면 함께 고친다.
const LIBRARIES: Library[] = [
  { name: 'React', version: '19.3.0', license: 'MIT', copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.' },
  { name: 'React Native', version: '0.88.1', license: 'MIT', copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.' },
  { name: 'Expo', version: '58.1.1', license: 'MIT', copyright: EXPO },
  { name: 'expo-router', version: '58.0.34', license: 'MIT', copyright: EXPO },
  { name: 'expo-apple-authentication', version: '58.0.3', license: 'MIT', copyright: EXPO },
  { name: 'expo-application', version: '58.1.2', license: 'MIT', copyright: EXPO },
  { name: 'expo-constants', version: '58.0.16', license: 'MIT', copyright: EXPO },
  { name: 'expo-crypto', version: '58.0.9', license: 'MIT', copyright: EXPO },
  { name: 'expo-file-system', version: '58.0.16', license: 'MIT', copyright: EXPO },
  { name: 'expo-font', version: '58.0.12', license: 'MIT', copyright: EXPO },
  { name: 'expo-image', version: '58.0.19', license: 'MIT', copyright: EXPO },
  { name: 'expo-image-manipulator', version: '58.0.16', license: 'MIT', copyright: EXPO },
  { name: 'expo-linking', version: '58.0.17', license: 'MIT', copyright: EXPO },
  { name: 'expo-media-library', version: '58.0.14', license: 'MIT', copyright: EXPO },
  { name: 'expo-network', version: '58.0.6', license: 'MIT', copyright: EXPO },
  { name: 'expo-notifications', version: '58.1.11', license: 'MIT', copyright: EXPO },
  { name: 'expo-secure-store', version: '58.0.3', license: 'MIT', copyright: EXPO },
  { name: 'expo-splash-screen', version: '58.0.15', license: 'MIT', copyright: EXPO },
  { name: 'expo-sqlite', version: '58.0.18', license: 'MIT', copyright: EXPO },
  { name: 'expo-status-bar', version: '58.0.5', license: 'MIT', copyright: EXPO },
  { name: 'expo-system-ui', version: '58.0.7', license: 'MIT', copyright: EXPO },
  { name: 'expo-keep-awake', version: '58.0.4', license: 'MIT', copyright: EXPO },
  { name: 'expo-local-authentication', version: '58.0.3', license: 'MIT', copyright: EXPO },
  { name: 'expo-localization', version: '58.0.5', license: 'MIT', copyright: EXPO },
  { name: 'expo-sharing', version: '58.0.24', license: 'MIT', copyright: EXPO },
  { name: 'expo-tracking-transparency', version: '58.1.0', license: 'MIT', copyright: EXPO },
  { name: 'expo-updates', version: '58.0.23', license: 'MIT', copyright: EXPO },
  { name: 'expo-video', version: '58.0.14', license: 'MIT', copyright: EXPO },
  { name: 'expo-video-thumbnails', version: '58.0.3', license: 'MIT', copyright: EXPO },
  { name: '@expo/vector-icons', version: '15.1.1', license: 'MIT', copyright: 'Copyright (c) 2015 Joel Arvidsson' },
  { name: '@react-native-community/datetimepicker', version: '9.2.1', license: 'MIT', copyright: 'Copyright (c) 2019 React Native Community' },
  { name: '@react-native-google-signin/google-signin', version: '16.1.5', license: 'MIT', copyright: 'Copyright (c) 2015 Apptailor' },
  { name: 'React Navigation (expo-router에 포함)', version: '58.0.34', license: 'MIT', copyright: 'Copyright (c) 2017 React Navigation Contributors' },
  { name: '@sentry/react-native', version: '8.28.1', license: 'MIT', copyright: 'Copyright (c) 2017-2024 Sentry' },
  { name: '@shopify/flash-list', version: '2.3.3', license: 'MIT', copyright: 'Copyright 2022-present, Shopify Inc.' },
  { name: 'openapi-fetch', version: '0.17.0', license: 'MIT', copyright: 'Copyright (c) 2023 Drew Powers' },
  { name: 'phosphor-react-native', version: '3.0.6', license: 'MIT', copyright: 'Copyright (c) 2020 Dustin Do' },
  { name: 'react-native-gesture-handler', version: '3.3.0', license: 'MIT', copyright: 'Copyright (c) 2016 Software Mansion <swmansion.com>' },
  { name: 'react-native-google-mobile-ads', version: '16.3.0', license: 'Apache-2.0', copyright: 'Copyright (c) 2021-present Invertase Limited' },
  { name: 'react-native-maps', version: '1.29.11', license: 'MIT', copyright: 'Copyright (c) 2015 Airbnb' },
  { name: 'react-native-purchases', version: '10.16.0', license: 'MIT', copyright: 'Copyright (c) 2023 RevenueCat' },
  { name: 'react-native-reanimated', version: '4.7.1', license: 'MIT', copyright: 'Copyright (c) 2016 Software Mansion <swmansion.com>' },
  { name: 'react-native-safe-area-context', version: '5.11.1', license: 'MIT', copyright: 'Copyright (c) 2019 Th3rd Wave' },
  { name: 'react-native-screens', version: '4.30.1', license: 'MIT', copyright: 'Copyright (c) 2018 Software Mansion <swmansion.com>' },
  { name: 'react-native-svg', version: '15.16.0', license: 'MIT', copyright: 'Copyright (c) 2015-2016 Horcrux' },
  { name: 'react-native-worklets', version: '0.13.0', license: 'MIT', copyright: 'Copyright (c) 2024 Software Mansion <swmansion.com>' },
];

export default function OpenSourceLicensesScreen() {
  const theme = useTheme();
  return (
    <ThemedView style={styles.flex}>
      <FlatList
        data={LIBRARIES}
        keyExtractor={(library) => library.name}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <ThemedText type="small" themeColor="textSecondary" style={styles.intro}>
            Keepsake는 아래 오픈소스 소프트웨어를 사용해요. 각 소프트웨어는 표시된 라이선스를 따릅니다.
          </ThemedText>
        }
        renderItem={({ item }) => (
          <View style={[styles.card, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.cardHeader}>
              <ThemedText type="smallBold" style={styles.flex}>
                {item.name}
              </ThemedText>
              <View style={[styles.badge, { backgroundColor: theme.backgroundSelected }]}>
                <ThemedText type="small" style={styles.badgeText}>
                  {item.license}
                </ThemedText>
              </View>
            </View>
            <ThemedText type="small" themeColor="textSecondary" style={styles.meta}>
              v{item.version}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" style={styles.meta}>
              {item.copyright}
            </ThemedText>
          </View>
        )}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { padding: Spacing.three, gap: Spacing.two, paddingBottom: Spacing.six },
  intro: { marginBottom: Spacing.one },
  card: { padding: Spacing.three, borderRadius: Spacing.three, gap: Spacing.half },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  badge: { paddingHorizontal: Spacing.two, paddingVertical: Spacing.half, borderRadius: Spacing.one },
  badgeText: { fontSize: 12, lineHeight: 16, fontWeight: '700' },
  meta: { fontSize: 12, lineHeight: 17 },
});
