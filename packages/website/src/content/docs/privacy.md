---
title: Privacy
description: What iRaceDeck sends, what it never sends, where it is kept and for how long, and how to turn it off or have it deleted. Usage data is off unless you turn it on.
---

## Who is responsible

iRaceDeck is made by **Niklas Lampén**, who is personally responsible for the data described on this page (the "controller", in GDPR terms). For a copy of your data, to have it deleted, or for any question about privacy, email niklas@iracedeck.com.

## What iRaceDeck contacts without asking

A few things work without usage data being on, because they need the internet to work at all:

- **Update check.** When you open the Settings window, iRaceDeck fetches the published release notes from iracedeck.com, at most once an hour, to tell you whether a newer version exists. You can turn this off with **Tell me when a newer version is available** on the Settings window's **What's New** tab, under Updates.
- **Voice packs.** When the plugin starts, and from time to time while it runs, iRaceDeck fetches the list of official voice packs from iracedeck.com, so it can install the Race Engineer's voice and keep it up to date. A pre-release version of the plugin first looks for that list on its own release page on GitHub. The voice packs themselves are downloaded from iRaceDeck's releases on GitHub: the default voice, and updates to packs you have installed, automatically; any other pack when you press Install.
- **The What's New page after an update.** If you have asked for it on the **What's New** tab (it is off by default), your browser opens iracedeck.com's changelog page after iRaceDeck updates. The address it opens names your deck software and, on Stream Deck, the model of deck, so the page can greet you, and, if you have accepted the website's analytics, Google Analytics counts that visit (see the last section).

Each of these requests shows the server your computer's IP address, as every web request does. Apart from what that last point describes, none of them carries anything else about you: no ID, no settings, nothing about how you use iRaceDeck. Apart from these, and links you click yourself, iRaceDeck talks only to programs on your own computer or network: your deck software, iRacing, and SimHub if you have set it up.

## Usage data: off unless you turn it on

You can choose to help shape iRaceDeck by sharing usage data: which actions and features people actually use, and what kinds of sessions they use them in. **It is off by default**, and nothing is collected or sent until you turn it on.

When it is on, iRaceDeck sends two kinds of report, kept apart on purpose:

- **A daily summary**, under a random ID made on your computer. The ID is made from nothing about you, your computer or your iRacing account, but because one ID ties your summaries together from day to day, this data is **pseudonymous**, not anonymous.
- **A short note after each session**, with no ID of any kind. Session notes are **anonymous**.

Which keys you press, which dials you turn and which callouts you hear are counted **only in the daily summary**, split by how long the sessions they happened in were, and **never in a session note**. The daily summary never names a track or a car, and never the kind of event of any one session; it holds only the usual kind of event over the last 28 days (see Habits below). Session notes carry no ID and no usage counts. On a day with only one session, a summary and a note can still share the kind of session, the range of its scheduled length and about how long you drove, in the same week. A note matched that way adds that session's track and car to the summary. The note itself holds no key, dial or callout counts, but the summary does, so those counts could then be linked to that track and car. A race's note also says roughly how many pit stops and incidents you had, so the summary leaves out every callout that an incident or a pit stop of yours causes: their numbers can't be compared with a note. It also leaves out the calls of how many laps or how much time is left, which would tell the race's length more exactly than its range.

Reports are collected on your computer and sent once a day, in the background, never while you are in a session. If iracedeck.com cannot be reached, iRaceDeck quietly tries again the next day; anything older than a week is thrown away unsent. If iRaceDeck ever needs to stop collecting, iracedeck.com can pause it until your next update, and the setting then says so.

### What your yes covers

You say yes to sharing data for one purpose: deciding what to build and fix in iRaceDeck. It covers four kinds of data:

- **How you use iRaceDeck:** its actions, features and settings.
- **What you run it on:** versions, decks and Windows.
- **What you drive, and in general terms what happens in a session:** for example the track, the car, or how many times you refuelled.
- **How well iRaceDeck works:** for example errors and speed.

New versions may add to these without asking again. Every addition is listed below with its version, and the Usage data settings show the ones added since you said yes.

**We will always ask again** before collecting anything listed under "What is never sent", using the data for another purpose, or putting an ID on session notes. Sharing then turns off until you say yes.

### What has been added

- **3.12.0:** For races, the session note says how many stops took fuel, how many changed tires, and roughly how many 1x, 2x and 4x incidents you had.

Usage data first came with iRaceDeck 3.11.0.

## The daily summary

One per day on which iRaceDeck ran with sharing on. It holds:

- **Your random install ID and the date** (`installId`, `date`), the day in UTC.
- **Versions** (`build`): the iRaceDeck version and whether it is a pre-release, which plugin (Stream Deck, Mirabox or Ulanzi), the name and version of your deck software, your Windows version and processor type.
- **The sim** (`sim`): which sim was connected that day, or none.
- **Your decks** (`devices`): each deck model and how many of it were connected, never a deck's serial number or ID.
- **Your layout** (`layout`): for each action and mode, how many keys or dials it was on.
- **Presses** (`presses`), **dial turns** (`dialTicks`) and **Race Engineer callouts heard** (`callouts`): counted per action and mode (per callout for callouts), each split by the scheduled length of the session it happened in, or outside any session. Callouts caused by your own incidents and pit stops, such as those about damage, penalties, the pit box and the laps of fuel left, are not counted at all, and neither are the calls of the laps or time left in a race.
- **Time** (`minutes`): how long iRaceDeck ran and how long iRacing was connected, each rounded to the nearest 5 minutes.
- **Sessions** (`sessions`): how many sessions you had that day, counted by kind (practice, qualifying, race and so on) and, separately, by scheduled length; never by kind of event, and never which track or car.
- **Habits** (`traits`): over the last 28 days, your usual race length (sprint, mid-length or endurance), the usual kind of event (official, league, hosted or AI) and whether you race solo or in a team; each reads "none" until it has seen at least five sessions.
- **Settings** (`settings`, `actionSettings`): the settings that are an on/off switch, a choice from a fixed list, or a number from a small fixed range such as a volume; for your keys' settings, only how many keys hold each value. A setting you type text into is never included, whatever it holds.
- **Key bindings** (`bindings`): for each binding iRaceDeck knows, only whether it is unbound, set to a keyboard key or set to SimHub; never which key.
- **The Race Engineer's voice** (`voicePack`): which official voice pack and voice, "custom" for one of your own, or "none".
- **Units** (`displayUnits`): whether iRacing shows metric or imperial units.
- **How iRaceDeck's built-in Windows components loaded** (`nativeAddons`): for each one, whether it loaded, was blocked by Windows, failed to load or is turned off in this build.
- **Errors** (`errors`): how many times each kind of internal error happened, by a name iRaceDeck's own code gives it (one tied to something that happened in the sim counts once a day); never an error message, a file path or anything from a log.

## The session note

One per sim session you were in for at least two minutes. A live session in which your car never went on track, such as spectating or sitting in the garage, sends no note; watching a replay for at least two minutes does, with a driven length of "none". It holds:

- **The week** (`week`): the Monday of the week the session ended in; never the day or the time.
- **The sim** (`sim`).
- **The kind of event** (`eventType`): official, hosted, league, AI, test drive, or other.
- **The kind of session** (`kind`): practice, qualifying, race, test, replay, or other.
- **Team or solo** (`team`).
- **Scheduled length** (`scheduled`): in 5-minute steps, or "laps only", or "unlimited".
- **Lap limit** (`scheduledLaps`): the session's lap limit, or empty when it has none.
- **Driven length** (`driven`): how long your car was on track, in 5-minute steps (1 to 5 minutes counts as 5), or "none" under a minute.
- **The track** (`track`): the sim's own ID for the track, its name and its configuration.
- **The car** (`car`, `carClass`): the sim's own ID for your car and its class.
- **For a race, your pit stops and incidents** (`raceEvents`): how many of your stops took fuel (`refuelStops`) and how many changed at least one tire (`tireStops`), each as none, 1, 2 or "3+"; and how many 1x, 2x and 4x incidents you had (`incidents1x`, `incidents2x`, `incidents4x`), each as none, "1-2" or "3+". A value is empty when iRaceDeck could not tell, and all of it is empty for any other kind of session. Never an exact number of incidents, a time or a lap.

The track and car IDs identify a track layout and a car model, never a driver, and they appear only on the session note, which has no ID. A note holds nothing about your results: no finishing result, position, incident total, number of laps driven or lap time.

## What is never sent

- Anything you typed: your name, chat messages, titles, profile names, addresses, text in any setting.
- The iRacing identifiers of people and events: your customer ID, session, subsession, league and series IDs, iRating, licence and team name.
- Car setups, results, positions and lap times.
- Any time finer than a day in the daily summary, or than a week in a session note.
- Which keys your bindings use, your decks' serial numbers or IDs, log files and crash reports.

## See exactly what is sent

The **Usage data** section of the Settings window's **General** tab has a **See exactly what's sent** button. It shows the next send, including today's summary while it is still being collected, and the last one that was sent, exactly as they go over the wire. It also names the IDs this computer has had for its daily summaries, the current one and any before it, whether sharing is on or off. The format is public too, in [iRaceDeck's source code](https://github.com/iracedeck/iracedeck/tree/master/packages/usage-report): a report with a field that is not described there is refused, both by iRaceDeck and by the server.

## Where it is stored and for how long

Reports go to iRaceDeck's own service on Google Cloud, in the EU (Belgium, `europe-west1`), and are stored there in a database in the same region. Daily summaries and session notes are stored in separate tables, and the session notes are stored with nothing that ties them to the request they came in or to anyone's ID.

- **Everything is deleted after 24 months**, automatically.
- **Your IP address is never stored.** The server sees it, as with any request, but never writes it anywhere, and Google Cloud's own log of requests to the service, which would record it, is discarded before it is stored.
- **One honest caveat:** for up to two days after a send, the database's own change history could relate the moment a session note was written to the moment a daily summary was; after two days nothing does.

## Who sees it

Niklas Lampén looks at the data to decide what to build and fix in iRaceDeck. We may publish or share aggregate statistics that cannot identify any individual install, and only over groups of at least ten installs (for daily summaries) or ten session notes. We never sell your data. If iRaceDeck changes hands, this data goes with it under the same terms as on this page.

## Your choices

You can change all of this in the Settings window's **General** tab, under **Usage data**.

<!-- ird:action open-usage-data-settings -->

- **Turn it off** at any time. Collecting stops at once, and whatever had not been sent yet is thrown away; nothing is sent after that. Summaries already sent stay until they expire, unless you also delete them.
- **Reset my ID** gives this computer a new random ID, so from then on your summaries are no longer tied to the old ones. Summaries waiting to be sent under the old ID are thrown away.
- **Delete my data** asks iracedeck.com to delete every daily summary stored under this computer's IDs, the current one and any it had before a reset or after turning sharing off. They disappear from everything we look at at once and from storage within three days. If iracedeck.com cannot be reached, the request waits and goes out at the next chance, even with sharing off. The IDs you asked to delete are kept on their own, for about 25 months, so a report that was still on its way gets deleted too.
- **Session notes cannot be deleted on request**, because they carry no ID: nothing, not you and not us, can tell which notes are yours. They are deleted after 24 months like everything else.

Each deck software runs its own copy of iRaceDeck, so on a computer with two of them, each has its own switch and its own ID.

## The legal part

Usage data is collected only with your consent, which is its legal basis under the GDPR, and you can withdraw it at any time by turning sharing off. Google stores and processes the data for iRaceDeck as a processor, under Google Cloud's data processing terms, and does not use it for its own purposes.

You have the right to:

- **Access your data.** What **See exactly what's sent** shows under **Last sent** is what was stored; for a copy of everything stored under your install ID, email niklas@iracedeck.com with the ID, which that viewer shows.
- **Have it deleted**, with **Delete my data** or by email.
- **Withdraw your consent**, by turning sharing off.
- **Complain** to your country's data protection authority.

## The website's Google Analytics

The website iracedeck.com can use Google Analytics to count visits, but only if you allow it. It is the website's, not the plugin's: iRaceDeck itself never loads it and never reports to it, and it only runs in your browser while you are on iracedeck.com.

- **Nothing until you accept.** The first time you visit iracedeck.com, a bar at the bottom of the page asks whether the site may use Google Analytics, with **Accept** and **Decline**. Until you press Accept, and never after you press Decline, nothing is loaded from Google and no analytics cookie is set.
- **What is recorded if you accept.** The pages you view, with the usual details any website analytics sees, such as your browser, device type and rough location. On top of that the site records two things: when you click a download link, which platform, how you install and the version that was current; and when iRaceDeck opens the changelog page after an update, which deck software and deck model it named. That changelog visit is counted only if you accept on that page or had accepted before.
- **Cookies.** Google Analytics sets two cookies to tell visits apart, `_ga` and `_ga_HKB3F7KB00`, each lasting up to 13 months.
- **How your choice is kept.** Your browser's local storage keeps your answer and the date you gave it, and nothing else. After 13 months the site deletes the analytics cookies and asks you again.
- **Changing your mind.** You can change your choice at any time with the **Analytics choice** link at the foot of every page on iracedeck.com, or here: [change your analytics choice](/privacy/#analytics-choice). In the Settings window, that link opens this page in your browser. If you had accepted, choosing Decline stops Google Analytics on the page at once, deletes its cookies and reloads the page.
- **Who runs it.** Google, under [Google's privacy policy](https://policies.google.com/privacy). Google may process the data in the United States, under the EU-US Data Privacy Framework.

Google Analytics is used only with your consent, which is its legal basis, and you can withdraw it at any time as above.
