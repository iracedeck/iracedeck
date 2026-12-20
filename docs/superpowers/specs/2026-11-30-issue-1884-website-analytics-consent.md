# iracedeck.com asks before it loads Google Analytics

> **Issue:** [#1884](https://github.com/iracedeck/iracedeck/issues/1884) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

The site loads Google Analytics 4 from Starlight's `head` config on every page (`packages/website/astro.config.mjs:99-111`). It loads an async `gtag.js` from `www.googletagmanager.com` for property `G-HKB3F7KB00`, and an inline stub that defines `window.gtag`, pushes into `dataLayer` and calls `gtag('js', …)` and `gtag('config', …)` before any page event. Nothing asks first. Two components send custom events through `window.gtag`, each guarded by `typeof window.gtag === "function"`:

- `src/components/DownloadLink.astro:54`: `file_download` with `platform`, `method` and `app_version` on a download click (#685).
- `src/components/ChangelogLeadIn.astro:29-33`: `changelog_view` with `ecosystem` and `device_type`, fired on load when the plugin opens the changelog after an update.

Issue #691 (open) plans a third, `docs_view`, on `/docs/` pages. #1814 adds the Privacy page (`src/content/docs/privacy.md`), whose last section describes this GA use as it is today, cookies included. #1814 also adds a Starlight `Footer` override (`src/components/Footer.astro`) with a Privacy link on every page except `/`, whose own `landing-footer` in `index.mdx` carries it. The Privacy page is also rendered offline by the Settings window's pane parser (`scripts/lib/pane-page-parse.mjs`), whose grammar is headings, paragraphs, lists and `<!-- ird:action id -->` markers, and which refuses raw HTML. The page is honest; the site is still not compliant.

**This work depends on #1814**: its `privacy.md`, its `Footer.astro` override and its `landing-footer` Privacy link.

## Decision

**A first-party consent banner gates Google Analytics in Google's "basic" consent mode: `gtag.js` is not loaded, and no request goes to any Google host, until the visitor presses Accept.**

1. **The head keeps only a stub.** The two GA entries leave `astro.config.mjs`. The one head entry that remains is an inline string script, which cannot import from `src/`. It defines `window.gtag` as a function that pushes its `arguments` object to a private queue (not to `dataLayer`), and nothing else. It reads no storage, loads nothing and names no Google host. Events a page fires before a choice, like `changelog_view`, wait in that queue in page memory, and leave the browser only if the visitor accepts on that page.
2. **One consent module owns every decision.** It is a TypeScript module under `src/`, bundled by Astro as a processed `<script>` in `Footer.astro`, which renders on every page (decision 5). It is the only code that reads or writes the stored choice, shows the banner, loads `gtag.js`, or withdraws. Its logic is pure functions over injected storage, cookie access, clock, location and script loader, so it is unit-testable. Nothing else in the site may name a Google Analytics host.
3. **Queue order on Accept** is an invariant the unit tests assert. It applies both when the visitor presses Accept and when the page loads for a returning visitor whose stored choice is Accept:
   1. Create `window.dataLayer`, and replace `window.gtag` with the standard `function gtag(){dataLayer.push(arguments)}`, so every later call goes straight to `dataLayer`.
   2. Push `consent default` with `ad_storage`, `ad_user_data` and `ad_personalization` denied and `analytics_storage` granted.
   3. Push `js` with the current date.
   4. Push `config` for `G-HKB3F7KB00` with `cookie_expires` and `cookie_domain` from the module's constants (decision 6).
   5. Replay the private queue in order, pushing the original `arguments` objects, not copies or arrays. gtag.js reads `dataLayer` command entries as `arguments` objects, which is why the stub keeps them.
   6. Load `gtag.js`, once.
4. **The stored choice** lives in `localStorage` as `{ choice: "accepted" | "declined", at: <ISO date> }` under one key. Both answers are stored, so a decline is not asked again on every page. Storage that is missing, unreadable or throws counts as no choice. Storing the visitor's own consent answer is treated as strictly necessary to honour it. That reading is common practice but was not checked against a primary source (see *Facts not verified*).
5. **The banner** lives in the same `Footer.astro` override, rendered for every path. On `/` it skips only the Privacy link, never the banner. Starlight's `Page.astro` renders `<Footer />` in both the hero (splash) and the normal branch, and `src/pages/404.astro` renders through `StarlightPage`. Starlight's own `Banner` slot is per-page frontmatter content and is not used. The banner is a fixed-position region and contains:
   - one sentence;
   - a link to the Privacy page's analytics section;
   - two buttons of equal size and weight, **Accept** and **Decline**.

   It has no pre-ticked box, no "continue browsing means yes", and no close button that counts as either answer. It does not cover content, is reachable by keyboard, is announced to screen readers, and fits at phone width. **Its markup ships with `hidden`, and only the module reveals it.** The pages are prerendered, so a returning visitor never sees the banner flash, and a visitor without JavaScript never sees a banner that could not work (nothing loads for them anyway). It shows to every visitor: a static site on Firebase Hosting cannot tell where a visitor is. **The banner sentence is user-facing text: Niklas approves its draft at the manual-test step.**
6. **Lifetimes and cookie domain.**
   - `config` sets `cookie_expires` to 13 months instead of GA's two-year default. A stored choice older than 13 months counts as no choice. When such an expired choice brings the banner back, the module first deletes the `_ga` and `_ga_HKB3F7KB00` cookies. GA renews its cookies on every hit, so they can outlive the choice that allowed them. **Thirteen months is Niklas's call**: it ties the consent to the cookie it covers, and no Finnish rule names it.
   - `config` sets `cookie_domain` explicitly. One module function derives it from the host: `iracedeck.com` on `iracedeck.com` and its subdomains, `none` (a host-only cookie) elsewhere, so a local preview still sets cookies. Every deletion uses that same function, so the cookies are always set and deleted with the same domain attribute.
7. **Changing the choice is as easy as making it.** One mechanism is reached from three places: the fragment `#analytics-choice`. The module opens the banner when the page loads with that fragment or when the hash changes to it, then clears the fragment with `history.replaceState`. The fragment matches no heading slug. The three places are:
   - **a link in `Footer.astro`**, `<a href="#analytics-choice">Analytics choice</a>`, beside the Privacy link on every page except `/`;
   - **the same link added to `index.mdx`'s `landing-footer`**;
   - **an ordinary Markdown link in `privacy.md`**, `[change your analytics choice](/privacy/#analytics-choice)`.

   The pane grammar already accepts that link. Its renderer rebases a site-absolute path onto `https://iracedeck.com` (`changelog-inline-html.mjs:45`). From the Settings window, the link therefore opens the Privacy page in the browser with the banner open, so the sentence is true on both surfaces. No pane grammar change and no website-only block are needed.
8. **Withdrawing a previous Accept** happens in this order, asserted by the unit tests:
   1. Set `window['ga-disable-G-HKB3F7KB00'] = true`. Once `gtag.js` is loaded, a consent update to denied alone would leave advanced-mode cookieless pings and a page-hide engagement hit on the reload.
   2. Push `consent update` with `analytics_storage` denied.
   3. Delete both `_ga` cookies with the `cookie_domain` function's value.
   4. Store the decline.
   5. Reload. On the reload the stored decline means `gtag.js` never loads.
9. **Events stay where they are.** `DownloadLink.astro` and `ChangelogLeadIn.astro` keep calling `window.gtag`, and their behaviour does not change. #691's `docs_view` must do the same and must not load GA by itself.

## Approaches weighed

### Chosen: consent banner, basic consent mode

It is the only option that is clearly compliant under the Finnish reading below. It keeps every event the maintainer uses and keeps #691 possible. Its costs are accepted: a banner on the first visit, and analytics only for visitors who accept. Basic mode gets only Google's general modelling, not the per-site modelling that advanced mode feeds ([Google, consent mode](https://developers.google.com/tag-platform/security/concepts/consent-mode)), so declined visits are simply absent from GA. Direct downloads stay countable without GA, from the `download_count` GitHub keeps on each release asset (checked for v3.10.0). Store installs do not.

### Rejected: GA4 "advanced" consent mode with cookieless pings

With consent denied, advanced mode still loads `gtag.js` and sends cookieless pings. Google lists their contents as a timestamp, user agent, referrer, a consent flag and a per-page random number ([Google, consent mode](https://developers.google.com/tag-platform/security/concepts/consent-mode)). That does not remove the need for consent. The EDPB's Guidelines 2/2023 on the technical scope of Art. 5(3) ePrivacy (v2.0, adopted 7 October 2024) say that JavaScript which instructs the browser to send information is "gaining access" within Art. 5(3) (paragraph 33). The same holds for the applicative logic of a dynamically built tracking pixel (paragraph 51), cookies or not. Only an exemption could then avoid consent, and third-party analytics is not strictly necessary for the page the visitor asked for. Advanced mode would keep exactly the pre-consent traffic to Google that the banner exists to stop.

### Rejected: replace GA with a cookieless, privacy-first tool

A self-hosted or EU-hosted cookieless counter (Plausible, Umami, GoatCounter and the like) would remove Google and the cookies, and some vendors present it as needing no banner. The same EDPB paragraphs apply to its script, though. Traficom's cookie guidance names no exemption for analytics or audience measurement beyond what is strictly necessary. It also says legitimate interest is no ground for cookies "or similar tracking technologies" ([Traficom, cookies](https://kyberturvallisuuskeskus.fi/en/our-activities/regulation-and-supervision/cookies)). Whether such a tool is consent-free in Finland is therefore not settled. A swap would carry that risk and still cost a migration: re-creating the custom events, losing the GA history, and either paying for a service or running a server, where the site today is static on Firebase Hosting. If the law later gives first-party aggregated audience measurement its own exemption, this is the option to revisit (*Out of scope*).

### Rejected: drop GA

It is compliant and needs the least code. It loses page views, the download-click breakdown by platform, method and version (#685), the `changelog_view` platform breakdown, and #691's plan. GitHub's asset counts cover only direct downloads, and #1814's usage data counts only installs that opt in, never website visits. The maintainer approved "a consent banner or cookieless analytics", not removal.

### Rejected: a third-party consent platform

A hosted consent platform adds a vendor script that itself runs before consent and needs its own entry on the Privacy page. It is far larger than a two-button banner for one tool on a static site.

### Rejected for the Privacy page control: a website-only block, or a Starlight override that places a control

A website-only marker (an `<!-- ird:web … -->` block the pane skips and a website Markdown plugin renders) would extend `pane-page-parse.mjs`, its tests and the website's Markdown pipeline for one control. It would also leave a reader of the Settings window pane no route to the choice. An override that injects a control into `/privacy/` content cannot place it inside the right section without parsing the page. The fragment link in decision 7 needs neither: it is plain Markdown on both surfaces, and it reaches the same banner as the footer.

## Load-bearing constraints

- **No Google request before Accept.** That rules out the library, a ping, a preconnect and a web font from fonts.googleapis.com: the site serves its Exo font itself (`@fontsource-variable/exo`, OFL), and the source check refuses the Google font hosts too. Every other rule here serves this one.
- **Equal choices.** Decline is as easy and as visible as Accept, and withdrawing is as easy as accepting (GDPR Art. 7(3)). Traficom refuses pre-ticked boxes, consent inferred from continued use, and consent from browser settings.
- **Static hosting.** Everything runs in the visitor's browser. No server decides anything, and no geolocation is available.
- **One gate.** Only the consent module names a Google Analytics host or loads `gtag.js`. Every analytics event, now and in #691, goes through `window.gtag`. A second loader anywhere in the site would defeat the gate silently.
- **One source, two surfaces.** `privacy.md` is read by the website and by the pane parser. Every sentence in it must be true and renderable on both, which is why the control is a link.
- **The Privacy page states only what is true.** It names the cookies and lifetimes the code sets. Of the GA property's settings, it names only what Niklas has confirmed in the GA admin, which is outside the repo.

## The Privacy page after this

The section *The website's Google Analytics* in `privacy.md` (#1814) is rewritten. Each point reads true in the Settings window pane as well as on the site:

- **On iracedeck.com, Google Analytics loads only if you press Accept on the site's banner.** Until then, and after Decline, nothing is loaded from Google and no analytics cookie is set.
- **What is recorded if you accept.** The pages you view, with the usual details (browser, device type, rough location). The site sets the cookies `_ga` and `_ga_HKB3F7KB00` for up to 13 months, and records two events:
  - a download click: platform, install method and current version;
  - the changelog opened by iRaceDeck after an update: deck software and deck model.
- **How your choice is kept and changed.** Your browser's local storage keeps the choice, and the site asks again after 13 months. You can change it at any time with the **Analytics choice** link at the foot of every page on iracedeck.com, or with [change your analytics choice](/privacy/#analytics-choice). From the Settings window, that link opens the page in your browser. Withdrawing deletes the cookies.
- **Who runs it.** Google, under Google's privacy policy, with the property settings Niklas confirmed (for example Google signals off, and the data retention period).

The What's New bullet near the top of the page changes from "the website's Google Analytics counts that visit" to "if you have accepted the website's analytics, it counts that visit". Everything the page says about the plugin's own usage data is unchanged: iRaceDeck still never loads GA.

## Facts not verified

- **Google's consent-mode and GA4 behaviour.** Read from Google's developer page on 2026-11-30, not observed in a browser. This covers:
  - the cookieless pings after a denied update;
  - the page-hide engagement hit;
  - `ga-disable-<id>` stopping both;
  - gtag.js ignoring `dataLayer` command entries that are not `arguments` objects.

  The by-hand test observes the first three. The unit tests only assert what the module does.
- **Storing the consent answer itself.** That keeping the answer in `localStorage` needs no consent of its own is common practice, but was not checked against a primary Finnish or EDPB text.
- **Cookieless analytics in Finland.** Whether a cookieless tool is consent-free there is open. The EDPB guidelines point to no, and no Finnish ruling on it was found.
- **The EU Digital Omnibus exemption.** The proposal's exemption for aggregated first-party audience measurement is, by secondary sources, still in negotiation in late 2026 (a Council mandate was reported in October 2026), with conflicting accounts of its form. It is not law, and this decision does not rely on it.
- **The US transfer mechanism.** How GA data reaches the US, which the Privacy page may name (for example the EU-US Data Privacy Framework), is to be checked when the page is written.

## Out of scope

- Replacing Google Analytics with another tool, or building first-party measurement on #1814's endpoint.
- Geolocating visitors, or showing the banner only in the EU.
- Advertising, remarketing or Google Ads tags. The site has none, and `ad_storage`, `ad_user_data` and `ad_personalization` are never granted.
- #691's PI link parameters and its `docs_view` event. This issue only fixes the gate that event must use.
- The GA property's admin settings themselves. Niklas sets them, and the page states what he confirms.
- Any change to the pane grammar in `pane-page-parse.mjs`.
- Revisiting the decision if the Digital Omnibus or a Finnish change creates an analytics exemption. That would be a new spec.
- The plugin, the Property Inspectors and the Settings window, which load no analytics.

## Testing

**Suite.**

- **The consent module's unit tests**, with injected storage, cookie access, clock, location and script loader:
  - no choice shows the banner and loads nothing;
  - Accept stores the choice and runs decision 3's steps in order: `gtag` replaced, consent default with the ad keys denied, `js`, `config` with both constants, the private queue replayed as the same `arguments` objects in order, then one load;
  - a returning accepted visitor gets the same order on load;
  - Decline stores the choice, loads nothing and leaves the queue undelivered;
  - a choice older than 13 months deletes both `_ga` cookies, then shows the banner;
  - withdrawal runs decision 8's order, with `ga-disable-G-HKB3F7KB00` set before anything else;
  - `cookie_domain` resolves to `iracedeck.com` there and to `none` on `localhost`, and deletion uses the same value;
  - `#analytics-choice`, on load and on a hash change, opens the banner and clears the fragment;
  - unreadable or throwing storage behaves as no choice and loads nothing.
- **A source-level check**, `scripts/website-*.test.mjs`, run in `pnpm test` without a build. It reads:
  - every `head` entry in `astro.config.mjs`;
  - every file under `packages/website/src/` (content included);
  - every file under `packages/website/public/`, including `public/docs/template-variables.html` and `diagram-zoom.js`.

  It fails on any mention of a Google Analytics host (`googletagmanager.com`, `google-analytics.com`) or of `gtag/js` outside the consent module. A planted source naming the host turns it red (positive control). It is source-level because the website suite does not build, and a `dist/` on disk may be stale. A host injected by a dependency is beyond it, and the by-hand Network check covers that.
- **The pane parser's existing tests** stay green on the rewritten `privacy.md`. The new link is ordinary inline Markdown.
- **Build and typecheck.** `pnpm --filter @iracedeck/website build` and `typecheck` stay green.

**By hand.** These are Niklas's steps, since it is the website he sees. Steps 1 to 7 run on the local preview and again on the deployed site; step 8 needs the deployed site.

1. **Nothing before a choice.** In a fresh browser profile, open the home page with DevTools' Network tab filtered to `google`: no request, and no `_ga` cookie under Application → Cookies. The banner shows, with both buttons equal and no flash. Check the banner also appears on a docs page and on a missing URL (the 404 page).
2. **Decline.** Still no request and no cookie. Navigating to other pages shows no banner.
3. **Accept.** Reopen the choice from the footer's **Analytics choice** link and Accept. `gtag.js` loads, a page view appears in GA's Realtime or DebugView, and both `_ga` cookies appear with about 13 months to run. Reload: there is no banner and no flash of it.
4. **Download click.** Click a download link: `file_download` arrives with platform, method and version.
5. **What's New.** In a fresh profile, open `/changelog/?ecosystem=stream-deck&type=7`. No request goes out before the choice. Accept on that page, and `changelog_view` arrives with both parameters. Repeat with Decline: nothing is sent.
6. **Withdraw.** Use the Privacy page's link, keeping the Network tab open with "Preserve log" on through the reload. After the click no request goes to Google, not even on page hide, both `_ga` cookies are gone, and the reloaded page loads nothing from Google.
7. **Accessibility.** Tab through the banner with the keyboard, check it with a screen reader, and view it at phone width.
8. **Settings window.** On the deployed site, open the Privacy pane, click the change-your-choice link, and confirm the browser opens `/privacy/` with the banner open.
9. **Privacy page.** Read the rewritten section against what steps 1 to 6 showed, and approve the banner sentence's draft.
