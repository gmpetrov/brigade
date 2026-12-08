# Google Play

The Google Play App lets a workspace connect a Google account that has access to a Play Console
developer account, and gives teammates its apps' releases, store listings, reviews, products and
Android vitals. It is behind the `google_play` feature (docs/feature-flags.md) until Google has
verified its scopes.

Code: `apps/api/src/connectors/google-play.ts` (operations), `google-oauth.ts` (scopes). Tests:
`apps/api/test/google-play.test.ts`.

## How an account connects

Like Search Console, Analytics and Google Ads, Google Play signs in on Brigade's Google client
(`GOOGLE_CLIENT_ID`), with its own consent:

- `androidpublisher`: the Google Play Developer API (releases, listings, images, reviews,
  products);
- `playdeveloperreporting`: the Play Developer Reporting API, for the app list (the publisher API
  has none) and Android vitals;
- `userinfo.email`, which names the row.

No service account and no JSON key: calls run as the person who signed in, with their own Play
Console permissions (Users and permissions in Play Console). An app they cannot see, or a
permission they lack (such as Release to production), fails as it would for them. There is no
picker of apps: the account reaches every app its login reaches. The account is personal by
default.

Brigade's Cloud project (the one that owns `GOOGLE_CLIENT_ID`) needs the **Google Play Android
Developer API** and the **Google Play Developer Reporting API** enabled, and both scopes on its
OAuth consent screen. Until Google verifies them, Google warns at sign-in that the app is
unverified and caps new users, so the App stays behind `google_play`.

## Tools

Reads: `play_list_apps`, `play_get_releases` (each track's releases), `play_get_listing` (store
listing per language, with the app's contact details), `play_list_reviews` (Play keeps about the
last week of reviews with text here), `play_list_products` (in-app products or subscriptions),
`play_vitals` (crash or ANR rates per day, by version, Android version, device or country), and
`play_error_issues` (crash and ANR clusters).

Writes, each through the usual App-write approval: `play_upload_bundle` (an `.aab` sent with the
call, put on a track as a new release, a draft by default), `play_update_release` (promote, start,
widen, halt or complete a rollout, change release notes), `play_update_listing`,
`play_upload_image` (screenshots and graphics, or a whole set replaced) and `play_reply_review`.

Every change except a review reply goes through an **edit**: the connector opens one, makes the
change, and commits it; a read opens one and deletes it, and a failure deletes it rather than
leave it open (Play Console allows one open edit per app at a time, and an open edit is lost when
another is committed). When an app's changes are sent for review by hand (Publishing overview in
Play Console), Play refuses a commit unless it says `changesNotSentForReview`: the tools take
`sendForReview: false` for that, and the error says so. Someone then sends the changes for review
in Play Console.

A file a teammate sends is limited to 25 MB (`ATTACHMENT_MAX`), as for every App. Bigger bundles
go through EAS Submit (the Expo App) or Play Console.

Not in the API, so not in the App: creating an app, policy declarations (content rating, data
safety form, target audience, ads, trader status), appeals and the Play Console inbox.
