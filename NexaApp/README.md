# NEXA for Android

The phone app: an X-style social feed that keeps working with no Internet, plus the civic loop
(report → case → response → feedback). Kotlin, Jetpack Compose, Room, WorkManager, Google Nearby
Connections. Min Android 8.0 (API 26), target API 34.

> **Build status:** written, not yet compiled. The environment it was written in couldn't download
> the Android SDK, so the first compile happens in GitHub Actions or with `scripts/android-sdk.sh`.
> Pure-Kotlin parts (classifier, signing, verification) were compiled and checked separately:
> the classifier matches the server on all shared fixtures and a Kotlin-signed post verifies on the
> server. Expect a round of fixes from the first real build.

## Build

| Where | How |
|---|---|
| GitHub | push → **Actions → Android APK** → artifact `nexa-apk-<run>` |
| Codespaces / Linux / macOS | `bash scripts/android-sdk.sh` (repo root) → `NexaApp/dist/nexa-dev.apk` |
| Android Studio | open `NexaApp/`, run the `app` configuration |
| Command line with an SDK | `./gradlew testDebugUnitTest assembleDebug` |

Default server: `-PnexaApiUrl=https://…` or `NEXA_API_URL=…` at build time, otherwise
`http://10.0.2.2:8080` (the emulator's address for your computer). Changeable in **Settings → Server**.
The debug build (`com.nexa.app.dev`, "NEXA Dev") allows plain `http`; the release build doesn't.

Release signing (optional): `keystore.properties` in `NexaApp/` (`storeFile`, `storePassword`,
`keyAlias`, `keyPassword`) or the env vars `NEXA_KEYSTORE_PATH`, `NEXA_KEYSTORE_PASSWORD`,
`NEXA_KEY_ALIAS`, `NEXA_KEY_PASSWORD`. Without them the release APK is signed with the debug key.

## Screens

| Tab / screen | What it does |
|---|---|
| **Home** | *For you* (cloud feed, issues lifted by severity), *Following*, *Nearby* (everything on this phone and received over the mesh — works fully offline), *Issues*. Queued and offline states are shown as banners. |
| **Compose** | Text posts are signed, saved, sent to phones in range and queued for upload. Images and replies need a connection. The on-device Lens hint appears as you type; if the post looks like an issue you're offered — never forced — to report it. |
| **Post** | Full post, replies, provenance (mesh hops, signature state), delete own post. |
| **Explore** | Search (people, posts, cases, organisations) and Opinion Pulse: distinct voices over time, peaks with their drivers, share of voice, places, and "is anyone listening?" (response and resolution rates, unheard cases). |
| **Cases** | Open / all / my reports, filter by category, queued-report banner. Case detail: progress rail, public timeline, anonymous reports, and "did it actually get better?" feedback. |
| **Mesh** | A live checklist (permissions, Bluetooth, location services on Android ≤ 12, advertising, searching, last error) with fix buttons and *Restart mesh*, then the honest network screen: mesh and cloud state (both labelled REAL), phones in range, sent/received/relayed/duplicate/rejected counters, upload queue, device id and signing-key fingerprint. |
| **Alerts** | Official responses, case updates, replies, likes, follows, verification results. |
| **Profile** | Bio, verified badge, organisation, stats, posts, follow / block. |
| **Settings** | Profile, apply for organisation verification, server URL, sign out, and how NEXA treats you. |
| **Sign in** | Sign in, create an account, or **continue offline** (mesh only). |

## Architecture

```
presentation/  Compose screens + ViewModels (NxViewModel turns every failure into a message, never a crash)
  components/  PostCard (with provenance tags), SignalSheet (the confirmation step), charts, icons
domain/        Post model, MessageRepository, security (CanonicalPayload, EcdsaIntegrityVerifier, KeystoreSigner)
intelligence/  Lens (on-device classifier) + LensLexicon (generated from shared/lens-lexicon.json)
data/
  local/       Room v2: posts (+ sync state, lens fields), outbox, feed cache, devices, deliveries
  remote/      ApiClient (HttpURLConnection, envelope parsing, one refresh-token retry), DTOs
  session/     SessionStore (tokens, user, server URL, offline mode)
  sync/        CloudSyncManager (uploads own + carried posts and queued actions), SyncWorker
  repository/  MessageRepositoryImpl (mesh store), CloudRepository (social/civic + offline cache)
network/       PeerDiscovery / Transport interfaces, NearbyConnectionsManager, RelayEngine, MessageCodec
di/            ServiceLocator — wires mesh first; the cloud layer never blocks it
```

### Mesh rules

- Store-and-forward flooding: a new post is offered to every connected phone except the one it came
  from; TTL 5, max 5 hops.
- Connections: of two phones that find each other, only the one with the smaller device key sends the
  request (simultaneous requests make Nearby fail both); the other steps in after 4 s if needed.
  Failures retry with backoff, dropped links reconnect, and every error is shown on the Mesh screen.
- **Catch-up on connect:** when a phone comes into range it's offered everything this phone holds from
  the last 48 h (up to 100 posts), so a post written while alone still spreads.
- Duplicates are dropped by post id (check + database constraint).
- Payloads over 16 KB are refused before parsing.
- Every post this phone writes is signed (ECDSA P-256, key in the Android Keystore, over
  `nexa-post-v1|id|senderId|timestamp|content`). Received signed posts whose signature doesn't match are
  rejected; unsigned posts from older app versions are accepted and shown without the SIGNED tag.
- The mesh message format is backward compatible: new fields are optional, unknown fields ignored.

### Offline → online

- Everything written offline is queued: posts in the posts table (`syncState`), signals and likes in
  the outbox (each with an id the server de-duplicates on).
- Sync runs when the app opens, when a validated connection appears, after posting, and every 15 min
  in the background (WorkManager, network-constrained).
- Posts received over the mesh are uploaded too — this phone acts as the Internet gateway for its
  neighbours. The server credits the real author when their phone key is known.
- Server rejections (e.g. a failed signature) are marked NOT UPLOADED and never retried; transient
  failures back off exponentially.
- Screens show the last good server response when offline, labelled as a saved copy.

### Upgrading from the MVP

Room migrates v1 → v2 in place: every post already on the phone is kept and queued for upload on first
sign-in. The device id and mesh display name are unchanged.

## Tests

`./gradlew testDebugUnitTest` (JVM, no device needed):

- `RelayEngineTest` — fan-out, no bounce-back, TTL/hop limits, connected-only, catch-up backlog
- `MessageCodecTest`, `MessageCodecCompatTest` — round-trip, unknown fields, old-phone payloads, size cap
- `NoOpMessageVerifierTest`, `EcdsaIntegrityVerifierTest` — structure checks, intact / tampered / forged
  sender / unsigned / garbage input
- `LensParityTest` — replays `shared/lens-fixtures.json` (generated by the server) and requires an exact match

## Testing on phones (no Internet)

1. Install the APK on two or three phones. Open NEXA and grant the Bluetooth / Nearby devices /
   location permissions (Android requires them for discovery).
2. Airplane mode **on**, then turn **Bluetooth back on** (and Wi-Fi if your phone allows it) — this is
   the reproducible "no Internet" setup.
3. Choose *Continue offline* or sign in. Open **Mesh** on both and wait for the other phone to show as
   *Connected*.
4. Post on phone A → it appears under **Home → Nearby** on phone B, tagged `MESH · 1 HOP` and `SIGNED`.
5. Write a post on A **before** B is in range, then bring B close → B still receives it (catch-up).
6. Three phones, A and C out of each other's range, B in the middle → A's post reaches C as
   `MESH · 2 HOPS`; B's Mesh screen shows *Relayed* increasing.
7. Close and reopen the app → posts are still there.
8. Give B Internet and sign in → its upload queue empties; A's post appears in the cloud feed
   (credited to A if A has signed in on its phone before).

## Known limitations

- **Google Play Services required** for Nearby Connections; Play-Services-free phones can use the
  cloud features but not the mesh. A raw BLE / Wi-Fi Aware transport can be added behind the same
  `PeerDiscovery` / `Transport` interfaces.
- **Connections are auto-accepted.** Anyone running NEXA nearby can exchange posts with you; signatures
  protect integrity, not who you talk to. Rate limiting and blocking for mesh peers are future work.
- **Mesh carries text only.** Images, replies, likes and follows need the cloud.
- **Range and speed:** discovery is Bluetooth-class (tens of metres, a few seconds to connect).
- **Permission prompts vary by manufacturer** (MIUI, One UI, …) — if discovery doesn't start, check
  the app's permissions in system settings, then use *Turn on mesh* on the Mesh screen.
- **Not an emergency service.** Delivery is best-effort; critical reports show a "call 112" warning.
- Alerts are in-app only (no push notifications yet).
