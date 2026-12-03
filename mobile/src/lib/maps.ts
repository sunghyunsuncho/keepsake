import { hasGoogleMapsKey } from '@modules/photo-meta';
import { Platform } from 'react-native';

// Android 지도(Google Maps)는 빌드할 때 넣은 API 키가 있어야 한다 (app.config.ts의 GOOGLE_MAPS_API_KEY).
// 키 없이 MapView를 만들면 'API key not found'로 앱이 바로 꺼지므로, 키가 없는 빌드에서는 지도를 감춘다.
// 키가 있는지는 설치된 앱의 AndroidManifest에서 직접 본다. JS 설정으로 보면 안 된다:
// - Constants.expoConfig에서는 Expo가 android.config를 지워 키를 넣은 빌드에서도 늘 없다고 나왔다.
// - extra 같은 JS 설정은 OTA로 바뀌어, 키를 넣은 환경에서 보낸 업데이트를 키 없는 예전 빌드가 받으면 지도를 열다 꺼진다.
// 확인 기능이 없는 예전 빌드는 키가 없는 것으로 본다. iOS는 Apple 지도를 써서 키가 필요 없다.
export const mapsAvailable = Platform.OS !== 'android' || hasGoogleMapsKey();
