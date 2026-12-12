# Lamp → Quiet Time: "Make this a 7-day quiet time"

**Goal.** Under a Lamp answer about a subject the app can make a plan for (fear, prayer, forgiveness), show one link: "Make this a 7-day quiet time". When someone taps it, the app opens on its topic screen with the subject already filled in. If they don't have the app, they land on a page with the store links.

**Status.** This is a plan only; nothing is built. The app side has to ship in the next iOS and Android builds, after the build now in review.

## What already exists

- **Both apps open links from `thequiettime.getrelaytech.com`.** iOS opens them through `applinks:` in `TheQuietTime.entitlements`, Android through an `autoVerify` intent filter. Only `/start` and `/open` are handled today: `ios/.../Net/DeepLink.swift` and `android/.../DeepLink.kt`.
- **The site is `site/`, on Cloudflare.** It serves `start.html` and `open.html` as fallback pages. `apple-app-site-association` lists the paths `/start` and `/open`, and `assetlinks.json` lists the Android signing certificate.
- **The topic screen is `TopicStartScreen`.** `HomeScreen` presents it with `.fullScreenCover(isPresented: $startingTopic)`. It already deals with signed-out users (`needsAccount`) and with the limit of one plan a month (429).
- **Lamp is on a different domain** (`lamp.getrelaytech.com`). That matters, because iOS only hands a tapped link to the app when it crosses domains.

So iOS needs no new domain and no entitlement change. Each app just needs to handle one new path.

## The link

`https://thequiettime.getrelaytech.com/topic?t=<subject>`

- `t` is the subject, trimmed and at most 80 characters, which is `TopicStartScreen.maxLength`.
- Anything outside that is ignored, and the link then just opens the app.

## Tasks

1. **Holy AI (`src/chat.ts`).** Add `topic` to the model's reply schema. It holds 1–4 words naming a subject for a quiet-time plan, or null when the question is factual ("who wrote Hebrews") or a crisis. The reply type gains `topic: string | null`. Replies that aren't covered get `topic: null`.
   - Test: a covered reply passes `topic` through, and a crisis or not-covered reply gives null.
2. **QT server (`server/src/lamp`).** Add `topic` to `Answer` in `holy.client.ts` and keep it in the saved `reply` JSON, so a reopened chat shows the same link.
   - Test: `topic` is saved and comes back on the thread.
3. **Lamp.** Under an answer, render a plain `<a href>` link with the label "Make this a 7-day quiet time". It must be a plain link, not `window.open` or a JS redirect, because iOS ignores those for app links.
   - Show it only when all four hold: `reply.topic` is set, it isn't a crisis reply, `NEXT_PUBLIC_APP_LIVE=1` is set (left unset until the store approves), and it's the newest answer in the chat.
   - Check it in the browser at desktop and phone widths, light and dark.
4. **Site (`site/`).** Add `{ "/": "/topic" }` to `apple-app-site-association`.
   - Add `topic.html`. It reads `t`, shows "Your 7-day quiet time on *<subject>*" and the App Store and Google Play buttons, and tells the reader to type that subject under New topic once they're set up.
   - Check that Cloudflare serves `/topic` and that the association file still loads as JSON.
5. **iOS.** Add `DeepLink.topic(_ url: URL) -> String?`, which reads path `/topic` and `t`, trimmed, empty → nil, capped at 80.
   - `App.swift` `onOpenURL` passes the subject to `HomeScreen`, which sets `startingTopic` and hands `TopicStartScreen` a new `initialTopic: String`. That screen opens on `.topic` with the subject filled in. It never starts planning by itself: the reader taps Continue.
   - Test `DeepLink.topic` with a good link, an empty `t`, an 81-character `t`, another host, and `/open`.
6. **Android.** Add `<data android:path="/topic" />` to the verified intent filter.
   - Add `DeepLink.topic(uri)` with the same rules as iOS, plus a `topicRequests` flow that `RootRouter` reads to open the topic screen with the subject.
   - Extend `DeepLinkTest` with the same cases as iOS.

## Known limits

- **New installs lose the subject.** There's no deferred deep link, so someone who installs the app from the fallback page goes through onboarding without the subject. `topic.html` tells them to type it themselves. Making the subject survive the install would need a paid service such as Branch, or a hack with the clipboard. I'd skip it.
- **One plan a month.** That's fine for newcomers. Someone who has already used their plan this month gets the existing "one a month" message.
- **Android signing certificate.** If the app uses Play App Signing, `assetlinks.json` must list **Google's** signing certificate, not the upload key. Otherwise links open the browser instead of the app. Check this in Play Console when the first build goes live.
- **Measuring it.** Lamp (Vercel, page views only on Hobby) can't count the taps. Cloudflare Web Analytics on the site counts `/topic` views from people without the app. Counting app opens would need a `source` on `POST /topics`. Leave that out until we need it.

## Order

Tasks 1–4 can ship any time. The link stays hidden until `NEXT_PUBLIC_APP_LIVE` is set. Tasks 5–6 go into the next app builds. Turn the link on after those builds are approved. Until then, the app ignores `/topic` and simply opens.
