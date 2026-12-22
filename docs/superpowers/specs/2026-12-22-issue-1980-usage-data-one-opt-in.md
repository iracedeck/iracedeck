# Usage data: one opt-in that covers later additions

> **Issue:** [#1980](https://github.com/iracedeck/iracedeck/issues/1980) · **Supersedes:** the "consent scope" paragraph in section 6 of `2026-11-28-issue-1814-usage-data.md` · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

#1814 asks everyone again whenever a new kind of fact is collected. Niklas wants one yes to cover later additions (2026-12-22). 3.11.0 is the first release that asks, so changing the question now means nobody is asked twice.

## Decisions

1. **The yes is to a purpose and four kinds of data,** not to a list of fields: how iRaceDeck is used, what it runs on, what is driven and in general terms what happens in a session, and how well iRaceDeck works. The purpose is deciding what to build and fix. Consent under the GDPR must be specific and informed, so it cannot be open-ended; naming the purpose and the kinds is what makes it cover additions.
2. **`USAGE_DATA_SCOPE` stays and stays at 1.** Only the rule for raising it changes. It goes up, and the user is asked again, for: anything on the Privacy page's "What is never sent" list, a new purpose, a new kind of data outside the four, or an ID on session notes. It does not go up for a new field within the four kinds.
3. **Every addition is told, never asked.** A list in the code holds each addition as its version and one plain sentence. The Privacy page shows all of them. The Usage data settings show the ones newer than `_usageDataAskedVersion`, which already holds the version in which the toggle last changed, so no new stored key is needed. No banner and no pop-up.
4. **A test holds the list to the format.** The report fields of 3.11.0 are the baseline. A field beyond them without an entry fails, and so does an entry missing from the Privacy page.
5. **#1814's privacy model does not move.** Session notes and daily summaries stay impossible to join by an ID, and usage counts stay out of session notes.
6. **The session note's promise is narrowed** from "nothing about how you did" to nothing about results, so #1883 can count incidents. 3.11.0 collects none.

## Texts (approved by Niklas on 2026-12-22)

**The question** (title and buttons unchanged):

> iRaceDeck can send a small daily summary of how you use it, under a random ID made on this computer, and a short anonymous note about each session, such as the track, the car and roughly how long. It helps decide what to build and fix. New versions may add to what's shared, and every addition is listed on the Privacy page. Never your name, your iRacing account or session IDs, or anything you typed. You can see exactly what's sent and turn it off any time.

**Settings, General, Usage data:**

> Help shape iRaceDeck: a small daily summary of how you use it, and a short anonymous note about each session, sent with the daily summary. New versions may add to what's shared, within the limits on the Privacy page. No names, no iRacing account or session IDs, nothing you typed.

**Getting Started,** one added sentence:

> New versions may add to what's shared, and the Privacy page lists every addition.

**Privacy page,** replacing "If a later version wants to collect a new kind of data, sharing turns itself off and iRaceDeck asks you again.":

> ### What your yes covers
>
> You say yes to sharing data for one purpose: deciding what to build and fix in iRaceDeck. It covers four kinds of data:
>
> - **How you use iRaceDeck:** its actions, features and settings.
> - **What you run it on:** versions, decks and Windows.
> - **What you drive, and in general terms what happens in a session:** for example the track, the car, or how many times you refuelled.
> - **How well iRaceDeck works:** for example errors and speed.
>
> New versions may add to these without asking again. Every addition is listed below with its version, and the Usage data settings show the ones added since you said yes.
>
> **We will always ask again** before collecting anything listed under "What is never sent", using the data for another purpose, or putting an ID on session notes. Sharing then turns off until you say yes.
>
> ### What has been added
>
> Nothing yet. Usage data first came with iRaceDeck 3.11.0.

**Privacy page, the session note:**

> A note holds nothing about your results: no finishing result, position, number of laps driven or lap time.

## Rejected

- **A yes to anything we may collect later.** Not specific, so not valid consent, and a promise nobody should trust.
- **Asking again only for some additions within the four kinds.** Each case would need a judgement, which is today's problem.
- **A banner for every addition.** It nags those who already said yes.

## Out of scope

- Collecting anything new; #1883 is the first addition.
- The website's Google Analytics question.

## Order

#1933 changes the same Privacy page and merges first. #1814's changelog fragment is edited; no second fragment.

## Testing

- Unit: the settings line shows only additions newer than the stored version and nothing when there are none; the list, the format and the Privacy page agree, with a planted unlisted field failing; a raised scope still turns sharing off and asks again.
- By hand: Niklas reads the question, the settings text and the Privacy tab in the Settings window, and sees the "added" line in a build with a planted addition.
