# What iRaceDeck is, and how we decide

Read this before proposing or designing a feature. It says what the product is for and which way to lean when a choice is open. How it is built is on the [Architecture page](../packages/website/src/content/docs/docs/development/architecture.md); how work is done is in `.claude/rules/`.

## What it is

iRaceDeck turns a Stream Deck, Mirabox or Ulanzi deck into a control panel for iRacing, and adds a Race Engineer who talks to the driver. It is one product on every deck: the same actions, the same engineer.

## Who it is for

A sim racer in the middle of a race, with both hands on the wheel, their eyes on the track, and sometimes a VR headset on. They can spare a glance or half a sentence.

After them come the people who work with replays and broadcasts, and the people who build voice packs, profiles and icons for others.

## What we hold to

1. **The race comes first.** Nothing distracts the driver, waits on them or gets in the way of the sim. A key can be read at a glance, and a call is over before it is in the way.
2. **Right, or silent.** A wrong call costs more than a missing one. If we can't know something well enough, we don't say it, or we say the part we do know. A call that comes too late is dropped.
3. **Say it once.** Repetition is what makes people turn an engineer off. When a true and useful line gets annoying after an hour, it is cut.
4. **The Race Engineer stands on its own.** It replaces the sim's spotter and does not add to it. "The sim already says that" is a reason to cover a moment, never a reason to skip it.
5. **The sim is the referee.** Whether a lap counts, a penalty or a result: we say what the sim says, never our own verdict.
6. **It works without setup.** New things come switched on with the best default we know. We add a setting when drivers really differ, not because we couldn't decide. Anything a driver may not want can be switched off.
7. **When something is broken, we say so.** If Windows, the sim or a deck stops us from working, the user is told what is wrong and what to do.
8. **Built for more than one sim.** iRacing is the only one today. New code is written so that a second sim could use it.
9. **Free, and private.** iRaceDeck stays free for personal use, with its source public. Usage data is off until someone turns it on, and they can see exactly what is sent.

## What we don't do

- Sell features, or keep some for people who pay.
- Drive for the driver. We press what they asked for and tell them what they need to know.
- Ship something that isn't good enough because it is finished. It stays switched off until it is.

## When two of these conflict

The one higher up wins. If that isn't enough to decide, it is a product decision, and it is Niklas's.
