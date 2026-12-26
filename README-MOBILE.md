# StudyStream Native Mobile Apps (Android `.apk` & iOS `.ipa`)

This kit packages StudyStream as real native mobile apps for **Android (`.apk`)** and **iOS (`.ipa` / Xcode `.app`)** using Capacitor 7.

## Option 1 — Build Automatically in the Cloud (No SDKs Needed)

1. Push this project to a GitHub repository.
2. Open the **Actions** tab on GitHub.
3. Select **Build StudyStream Mobile Apps (.apk & .ipa)** → **Run workflow**.
4. *(Optional)* Enter your StudyStream server URL (e.g. your public HTTPS URL or home server tunnel) so the apps connect directly to it.
5. Download the finished artifacts:
   - **`StudyStream-Android.apk`** — copy to your Android phone and tap to install.
   - **`StudyStream-iOS.ipa`** — unsigned iOS app package (install via AltStore, Sideloadly, or re-sign with your Apple Developer account / Xcode).

## Option 2 — Build Locally on Your Computer

- **Android `.apk` on macOS / Linux**: Install Node.js 22+, Java JDK 21, and Android Studio (for the Android SDK), then run `./Build-Android-APK.command`. Output: `release/StudyStream-Android.apk`.
- **Android `.apk` on Windows**: Install Node.js 22+, Java JDK 21, and Android Studio, then double-click `Build-Android-APK.bat`. Output: `release\StudyStream-Android.apk`.
- **iOS `.ipa` / Xcode on macOS**: Install Node.js 22+ and Xcode from the Mac App Store, then run `./Build-iOS-App.command`. Output: `release/StudyStream-iOS.ipa` (and opens Xcode so you can install straight to your iPhone/iPad with your Apple ID).

## Important Notes

- `capacitor.config.json` controls the app ID (`com.studystream.app`), app name (`StudyStream`), and optional connected `server.url`.
- Because video downloading/FFmpeg conversion runs on your StudyStream backend server, point `server.url` at your running StudyStream web server (or desktop app reachable over HTTPS/Wi-Fi).
- To distribute on the Google Play Store or Apple App Store, sign the generated `android/` or `ios/` projects with your own developer signing keys in Android Studio or Xcode.
