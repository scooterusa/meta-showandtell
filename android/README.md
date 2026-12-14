# Show and Tell: Android app (glasses camera)

Meta's web apps for the Ray-Ban Display cannot use the glasses' camera or microphone. This Android
app can, through Meta's **Wearables Device Access Toolkit**. It sits between your glasses and the
existing Cloudflare Worker + viewer page, which are unchanged:

```
Glasses camera ──Bluetooth──► Android phone (this app) ──WebRTC──► your boss's browser
Glasses mic/speakers ◄─Bluetooth headset audio─►        ▲
                                  key check + signaling │ Cloudflare Worker (ACCESS_KEY)
```

Your boss uses the same viewer link as before:
`https://scooterusa.github.io/meta-showandtell/watch/?key=YOUR_KEY`

## What you need

- An Android phone (Android 10 or newer) with the **Meta AI** app installed and your glasses paired.
- **Developer Mode** turned on for your glasses/Meta AI app. Meta's setup guide lists the exact
  steps: <https://wearables.developer.meta.com> (look for "Getting started" under the Device
  Access Toolkit).
- A computer with the current **Android Studio**.
- The Worker from the main project, already deployed with your `ACCESS_KEY`.

## Build and install

1. Open the **`android`** folder (not the whole project) in Android Studio and let Gradle sync.
   Studio may offer to upgrade the Android Gradle plugin or Kotlin; accepting is fine.
2. The app has no built-in Worker address. You type yours into the app the first time (it is
   remembered on that phone).
3. On your phone, turn on Developer options and USB debugging, plug it in, and press **Run**.

## Use it

1. Open **Show and Tell**. Tap **Connect glasses**; Meta AI opens, approve, and you return to the app.
2. Tap **Allow glasses camera** and approve in Meta AI.
3. Enter your 24-character key (saved on the phone for next time). Leave "Use the glasses'
   microphone and speakers" on to talk through the glasses.
4. Tap **Start sharing**. Allow the microphone and notification prompts.
5. Send your boss the viewer link. Their picture of the glasses appears in your preview, and you
   can talk both ways. **Mute my microphone** silences you and shows them a note.
6. Tap **Stop sharing** (or the notification's Stop) when done. The camera stream ends.

A notification stays visible while sharing. That is required by Android and keeps the stream alive
with the screen off.

## If something does not work

| Symptom | Likely cause |
| --- | --- |
| Gradle warns about `android.newDsl`, `android.builtInKotlin` and similar options | Delete those lines from `gradle.properties`; they are leftovers from an older upgrade step. |
| Gradle sync fails on `com.meta.wearable` | Check the toolkit version in `gradle/libs.versions.toml` against the toolkit's current release. |
| Build errors mentioning `Wearables`, `DeviceSession`, `Camera`, `VideoFrame` | The toolkit's API may have changed slightly since this was written; compare `GlassesCamera.kt` with Meta's current Android camera-streaming guide. |
| "Could not reach the glasses" | Glasses off or out of range, not paired, or Developer Mode off in Meta AI. |
| "Key was not accepted" | Wrong key (capitals matter), or it does not match the `ACCESS_KEY` secret on the Worker. |
| "Could not reach the server" | Wrong Worker address; it must start with `https://`. The app adds it if you leave it off. |
| Camera permission check says "All discovered devices are powered off or disconnected" | The toolkit must start after the **Nearby devices** (Bluetooth) permission is granted; this app now asks on launch. Allow it, fully close the app, toggle the phone's Bluetooth off and on, then reopen. If it persists with the permission granted, it matches a known Meta toolkit issue where the glasses' link to Meta AI blocks the app's link (github.com/facebook/meta-wearables-dat-android, issue 150). |
| Video works but audio goes through the phone | The glasses did not appear as a Bluetooth headset. Check Bluetooth audio for the glasses in Android settings, or turn the switch off to use the phone. |
| Stream stops with the screen off | Allow notifications and set the app's battery use to "Unrestricted". |

## Video quality and frame rate

The glasses send video to the phone over Bluetooth Classic, which has limited room. Meta's toolkit
automatically lowers the resolution first and then the frame rate (never below 15 fps) when that
link is busy, so **a lower quality setting is what gives you more frames per second**.

- Choose **Medium** or **Low** with **30 fps** for the smoothest video. **High** looks sharper but
  usually ends up near 15 fps.
- The app shows what the glasses actually deliver ("From glasses") and what is sent to the viewer
  ("Sent to viewer"), so you can see the effect of each setting.

## Building the APK

Use **Build > Build APK(s)** (or **Generate Signed App Bundle or APK**) in Android Studio. After the
build, a copy named **`xenoshowandtell.apk`** is placed in
`app/build/outputs/xenoshowandtell/<debug or release>/`. The usual `app/build/outputs/apk/...`
folder still holds the default-named file too.

This project uses Android Gradle plugin 9 with its built-in Kotlin support (there is no separate
`kotlin-android` plugin) and none of the old opt-out flags in `gradle.properties`.

## Notes

- The sending cap is about 4 Mbps. The glasses video is portrait, so viewers on a computer will
  see black bars at the sides.
- Treat the app like the web version: anyone with the key can join the viewer link, so keep it private.

## License

Same as the rest of the project; see `../LICENSE`.
