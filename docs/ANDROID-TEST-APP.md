# Ashmere Staff: Android test app

**Test build. Fictional data only. Not for real staff data.**

The Android app is a thin shell around the Staff App. It holds no data and has no server of its own:
it opens the Staff App from the Ashmere Workforce PC on the same network. Nothing is hosted online.

## What you need

- The Windows PC that runs Ashmere Workforce (see `WINDOWS.md`).
- Android phones on the **same Wi-Fi / network** as that PC.
- The file `ashmere-staff-test.apk`.

## 1. Start Ashmere Workforce for phones (on the PC)

1. Double-click **start-for-phones.bat** (instead of start-ashmere-workforce.bat).
2. The black window shows an address such as `http://192.168.1.20:4300`. Note it down.
3. If Windows asks about the firewall, tick **Private networks** and click **Allow**.
   Your Wi-Fi must be set as a *Private* network in Windows, not Public.
4. Leave the window open. Closing it stops the app for everyone.

## 2. Install the app (on each phone)

1. Send `ashmere-staff-test.apk` to the phone (email, Teams, Drive or a USB cable) and tap it.
2. Android will say installing from this source isn't allowed. Tap **Settings**, turn on **Allow from this source**, go back and tap **Install**.
   Google Play Protect may warn that the app is unknown; choose **Install anyway**. This is because it is a test build that is not on the Play Store.
3. Open **Ashmere Staff (test)**, type the PC address (for example `192.168.1.20:4300`) and tap **Connect**.
4. Sign in with a fictional test account. The phone remembers the address; next time it connects on its own.
   To change it, tap **Change PC address** while it says "Connecting…".

No app? Any phone (Android or iPhone) can open the same address in Chrome or Safari, add `/staff`,
and use **Add to Home screen**. It works the same way.

## Limits of this test set-up

- Phones only work **on the same network as the PC**, and only while the PC and the window are on.
  The other homes can't reach it unless they are on that network (for example once Geostream's VLAN joins the sites) or until it is hosted.
- The connection is plain `http` inside your network, without HTTPS. That is acceptable for fictional data on a private network and **not** for real staff data.
- The app is signed with a test (debug) key. A real release would use Ashmere's own signing key and, ideally, the Play Store or managed Google Play.
- The app only opens private-network addresses (192.168.x.x, 10.x.x.x, 172.x.x.x or a single-word PC name).

## Suggested first tests

Holiday request from the app to the website:

1. Staff member (phone): **My details → Holiday → Request holiday**, pick a day, send.
2. Home Manager (PC website): **Holiday**, find the request, **Checks**, then **Approve**.
3. Phone: pull down / reopen the Holiday page. The request shows **Approved**, and the day shows on the rota.

Then work through the acceptance test plan: clock in and out, report sickness, availability, extra shifts, swaps, training tracker and documents.

## Rebuilding the APK (developer)

Needs Node, JDK 21 and the Android SDK (platform 35, build-tools 35).

```
cd mobile
npm install
npm run apk
# output: mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

The first screen is `mobile/www/index.html`; app settings are in `mobile/capacitor.config.json`.
