# Velos

`Velos` is a Safari-friendly Web Extension that strips distracting interfaces in place and hard-blocks selected sites behind a time-based authenticator code.

Current rules:

- `YouTube`: home and browse surfaces stay on YouTube but the feed UI is stripped away; watch pages keep the video and comments while losing the recommendation rail
- `Reddit`: direct subreddit and thread utility remains, while feed-style discovery surfaces are stripped down or hidden
- `Amazon`: home, deals, and browse surfaces become a search-only screen; results, product, cart, and checkout pages stay usable with sponsored/recommendation modules hidden
- Hard-block defaults: `X`, `Twitter`, `Instagram`, `TikTok`, and `Facebook`

Blocked surfaces are handled in place:

- stripped-mode sites keep the real site header or search controls and hide the addictive UI around them
- hard-blocked sites get a dark unlock overlay on top of the live page instead of a separate replacement page

## Files

- `manifest.json`: extension definition
- `icons/`: toolbar and store icons (regenerate with `node scripts/make-icons.js`)
- `src/content.js`: in-page stripping logic and hard-block overlay behavior
- `src/content.css`: dark overlay and in-page notice styling
- `src/background.js`: default settings bootstrap, quote fetching, adult-domain blocklist
- `popup.html`: the only setup surface for the blocked-site list, daily break, TOTP authentication setup, and the recent-unlocks log
- `src/popup.js`: popup settings logic, current-site shortcut, and unlock-log rendering
- `src/popup.css`: dark popup styling
- `scripts/check-static.js`: non-browser regression check for route gating, TOTP, breaks, bypass cleanup, and the 3-hour unlock cap
- `scripts/check-popup.js`: real-Chrome popup smoke test (screenshot + unlock-log render)
- `scripts/check-chrome.js`: full end-to-end suite in real Chrome (popup, YouTube, Reddit, Amazon, hard block, daily break)

## Load In Chrome Or Arc For Quick Testing

1. Open your browser's extensions page.
2. Enable developer mode.
3. Load the `focus-web-extension` folder as an unpacked extension.
4. Click the extension icon to open the popup.
5. Configure your authenticator in the popup before relying on hard-block mode.

## Safari Project

The Safari wrapper has already been generated in this repo:

- `safari/Velos/Velos/Velos.xcodeproj`

To run it:

1. Open `safari/Velos/Velos/Velos.xcodeproj` in Xcode.
2. Set your Apple developer team on the app and extension targets if Xcode asks.
3. The project is prefilled with `com.anikaitkadamb.velos`; change it in Xcode if you want a different reverse-DNS prefix before signing.
4. Run the `Velos (macOS)` app target once to install the extension into Safari.
5. In Safari, open `Settings > Extensions` and enable `Velos`.

## Local Safari Build Without Apple Signing

If you just want Velos running on your own Mac and do not care about Apple team signing, use:

```bash
bash scripts/build-safari-local.sh
bash scripts/install-safari-local.sh
```

That script:

- builds the `Velos (macOS)` target with Xcode's local ad-hoc "Sign to Run Locally" signing
- writes a stable app bundle to `dist/Velos.app`
- also creates `dist/Velos-macOS-local.zip`
- `scripts/install-safari-local.sh` installs the current build to a single canonical app path and re-registers the Safari extension

After it finishes:

1. Keep a single installed copy of Velos on disk. If you have old copies in `/Applications`, `~/Applications`, or earlier build folders, remove or replace them instead of leaving multiple `Velos.app` bundles around.
2. Prefer installing the current build to `/Applications/Velos.app` with `bash scripts/install-safari-local.sh` before opening it, so Safari tracks one stable host app path.
2. Open Safari.
3. Go to `Safari > Settings > Extensions`.
4. Enable `Velos`.

If Velos ever "builds but doesn't show up", the usual causes are:

- the app bundle was compiled without a valid local app-extension signature
- Safari is still tracking a different `Velos.app` copy than the one you just built

The helper script above uses the build settings that produce a Safari-visible local app on a personal Mac. The safest setup is one canonical `Velos.app` install path that you reuse for every rebuild.

Notes:

- The generated project includes both macOS and iOS Safari targets.
- The project references the root `manifest.json`, `src/`, `icons/`, and `popup.html`, so future web-extension edits stay in sync automatically.

## Hard-Block Behavior

- Velos stores the shared TOTP secret only in local extension storage.
- Google Authenticator works, but any standard TOTP app can generate the same rotating 6-digit codes.
- The popup is the only place you configure stripped mode, hard-block mode, the block list, and authentication setup.
- Each blocked-site prompt asks for a reason, a TOTP code, and how many minutes you want access for on that visit, capped at 3 hours.

## Local Testing

For a no-browser logic pass, run:

```bash
node scripts/check-static.js
```

That script checks the core workflow helpers without launching Chrome or Safari.

1. Load the folder as an unpacked extension in Chrome, Arc, or Edge first.
2. Open the popup and configure authentication.
3. Add a blocked host like `example.com` in the list.
4. Visit `https://example.com` and confirm you see the hard-block overlay.
5. Try a short or empty reason and confirm it refuses to unlock.
6. Try the wrong authenticator code and confirm it refuses to unlock.
7. Enter the right code and a 1-minute unlock, then confirm the site opens.
8. Wait one minute and refresh `https://example.com` to confirm it locks again.
9. Visit YouTube home and confirm the real YouTube header remains but the feed UI is stripped away.
10. Visit a YouTube results page like `https://www.youtube.com/results?search_query=test` and confirm results still load.
11. Open a YouTube watch page and confirm the video and comments remain while the recommendation rail is gone.
12. Visit Reddit home and confirm feed browsing is stripped down instead of being replaced by a fake page.
13. Open a Reddit thread or subreddit and confirm the main discussion remains while recommendation-heavy side modules are reduced.

For Safari specifically, open `safari/Velos/Velos/Velos.xcodeproj`, run it from Xcode, enable the extension in Safari settings, and then repeat the same test flow.

## Add More Sites

Add another entry inside `src/content.js` in `SITE_RULES`:

- `hosts`: domains to match
- `isAllowedPath(pathname)`: the only pages that should stay usable
- `buildSearchUrl(query)`: where the custom search box should send people
- `cleanup()`: CSS to hide distracting page chrome even on allowed pages

For full-block sites, add domains from the popup or directly in the hard-block host list stored by the extension.

## Dark-Pattern Model

- `YouTube`: the strongest retention loops are home-feed recommendations, Shorts surfaces, autoplay-adjacent next-up patterns, and watch-page related rails. The extension keeps search, the current video, and comments, but removes side recommendations and feed entry points.
- `Reddit`: the strongest loops are personalized “Best” ranking, cross-community recommendations, popular/all feed detours, and endless adjacent post discovery. The extension keeps direct search, subreddit access, and thread reading while suppressing recommendation modules and feed shortcuts.

## Next Improvements

- Add per-site custom bypass durations
- Add an export or backup flow for settings
- Add cooldowns after repeated unlocks
