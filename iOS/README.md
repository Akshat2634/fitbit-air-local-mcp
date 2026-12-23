# Air Offline for iPhone

Pair your Fitbit with the Google Health app and let it sync. Air Offline reads the previous 14 complete dates from Google Health using the Google and Fitbit wearables filter. A Pixel Watch on the same account can also contribute. Today's partial readings are excluded.

## Install once with Xcode

Use an iPhone running iOS 26 or later. Apple Intelligence is optional for the dashboard and required for natural-language questions. The app doesn't request Apple Health access.

1. If this checkout has no `iOS/Local.xcconfig`, complete the Google setup below.
2. Open [AirOffline.xcodeproj](../AirOffline.xcodeproj) in Xcode with iOS support installed. Under Xcode settings, add your Apple Account. Select the AirOffline target, open Signing & Capabilities, keep automatic signing enabled and choose your paid team. Keep the bundle ID identical to the Google iOS client. For a different bundle, also change both background task identifiers in AirApp.swift and Info.plist.
3. Connect your iPhone, unlock it and confirm trust on the phone. Select it as the run destination. Follow Apple's Developer Mode prompt if required. Press **Run**. [Apple device setup](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices). Development signing still needs renewal when the profile expires.
4. Choose **Connect Google Health**, sign in with the linked Google account and grant the four read permissions. Wait for the saved date and compare a completed day against Google Health. A successful download creates the encrypted copy. The app then works independently of the Mac.

## Sync and ask

- Opening the app requests a refresh if the saved file is at least an hour old or the saved window no longer ends yesterday in local time. **Sync now** requests a full refresh. A failed download leaves the previous copy intact. The download has a 90-second deadline, separate from sign-in and token refresh. The app also requests background refresh after three hours. The [system chooses when to run it](https://developer.apple.com/documentation/backgroundtasks/choosing-background-strategies-for-your-app). Enable Background App Refresh in iPhone settings.
- For a daily routine, open **Shortcuts → Automation → Time of Day**, choose the time and **Run Immediately**, then add **Sync Google wearables** from Air Offline. Try the action manually once to handle permission prompts. The action needs internet. It returns no readings.
- After a successful sync, try airplane mode. In the app, ask “Which day had the most steps?” or select the measure, calculation and number of days. The on-device model sees the question and measure names. The app calculates the result from dates ending at the last saved day. Check the chosen options. Missing days are excluded from averages.
- **Ask about saved readings** in Shortcuts requires an unlocked device and available Apple Intelligence. It returns text including the saved timestamp. Keep the result private when combining actions. The Siri phrases are “Sync Air Offline” and “Ask Air Offline”. System voice features may require connectivity. Use typed questions in the app when offline.

Saved reports show projected records as JSON lines. Use the dashboard for charts and calculations.

## Google setup for a fresh checkout

Create an iOS OAuth client matching the bundle identifier in your own Google Cloud project. Use [Google Health setup](https://developers.google.com/health/setup) and the four [read-only scopes](../README.md#google-health-permissions). Google’s [Personal Mode](https://support.google.com/cloud/answer/15544987?hl=en) is single-account and avoids the testing token timer. Initial sign-in and the first on-device sync worked with all four permissions in a personal project. Test subsequent refreshes and background delivery on your device. Keep separate test projects isolated. Leave the Mac OAuth client and credentials on the Mac.

Create a local file named `iOS/Local.xcconfig` with the part of the public iOS client ID before `.apps.googleusercontent.com`:

```xcconfig
GOOGLE_CLIENT_PREFIX = your-client-prefix
```

This file is ignored by Git. Never add a desktop client secret or a Google refresh token. Sign-in uses the system browser with PKCE. The iOS app filters the same 28 Google data types as the bridge, using JavaScriptCore to run the bundled filters. It has no Node or third-party package dependency.

## Privacy and removal

The app stores a refresh token and random encryption key in the device-only Keychain. Background access can occur while the phone is locked after the first unlock. The encrypted file contains dashboard totals, seven detailed reports and selected sensor samples and event times. It is excluded from device backups. A successful sync replaces it. Open **Disconnect and remove data** to delete the local file and Keychain entry. Use [Google connections](https://myaccount.google.com/connections) separately to revoke Google authorization. Manage copies shared through other apps separately.

## Development checks

Run from the repository root with Xcode selected. The host checks use synthetic data and require no Google sign-in.

```sh
node --test
bash iOS/check.sh
xcodebuild -project AirOffline.xcodeproj -scheme AirOffline -destination 'generic/platform=iOS Simulator' build
xcodebuild -project AirOffline.xcodeproj -scheme AirOffline -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
```

Verify a real Google sign-in, refresh, airplane-mode restart, both Shortcuts and disconnect on a dedicated test phone before relying on background updates.
