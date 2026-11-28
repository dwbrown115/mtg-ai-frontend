/**
 * Capacitor configuration for building a native Android APK wrapper locally
 * (requires Node.js, JDK 17+, and Android Studio / Android SDK on your machine).
 *
 * Build steps after downloading/exporting this project:
 *   npm install
 *   npm install @capacitor/core @capacitor/cli @capacitor/android
 *   npm run build
 *   npx cap add android
 *   npx cap sync android
 *   cd android && ./gradlew assembleDebug
 *   -> Output APK: android/app/build/outputs/apk/debug/app-debug.apk
 */
const config = {
  appId: 'com.aetherforge.mtg',
  appName: 'AetherForge',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#0d1017',
    webContentsDebuggingEnabled: true,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
