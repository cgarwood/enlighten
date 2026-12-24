# Testing the Spotify driver on a real account

For an agent (or person) with a Spotify Premium account and the internet. The driver was written
from Spotify's Web API reference and tested against a fake built from it. Record the results
under [Findings](#findings), fix the code where reality differs, make `test/fake-spotify.ts`
behave like the real thing, and add a test.

## Before you start

- **Ask whose account to use and when.** Spotify plays on real speakers: never while the room is
  in use (a service, rehearsal, stream or recording). Ask which device it may play on and at
  what volume, and keep the volume low.
- Note what is playing, where, and the volume, shuffle and repeat settings, and put them back at
  the end.
- Follow the [README](README.md#setting-it-up) to make a Spotify app and sign in. Don't commit
  the Client ID with site details, the token, or the account name.

Signing in to Enlighten and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md). Below,
`CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`Spotify`.

## Steps

### 1. Signing in

1. Sign in from a browser **on the server's computer**: does the callback page say "Signed in",
   and does the device turn Connected?
2. Sign in again from **another computer**, pasting the address: does it work, and is the error
   clear when the same address is pasted twice, or after ten minutes?
3. Press **Cancel** on Spotify's page instead of Agree and paste that address: is the message
   clear?
4. Restart the server: is it still signed in (the refresh token was saved)? Watch the log for
   "changed its own settings: refreshToken": does Spotify rotate the token on each refresh, and
   how often?

### 2. Reading (no sound)

1. With Spotify playing on a computer at low volume: `CMD watch spotify/spotify 30`. Do title,
   artist, album, artwork (open the asset URL), position, shuffle, repeat and volume match the
   Spotify app? Does the position stay in step for 30 s without new clock states?
2. `CMD watch spotify/spotify-output 10`: are all devices listed, with the playing one selected?
3. `CMD browse spotify/spotify`, then a playlist, then a search
   (`CMD browse spotify/spotify` with a query isn't in `command.ts`; use the music library
   widget). Do playlists show their track counts and covers? Does a playlist made by someone
   else, or one Spotify made ("Daily Mix"), list its tracks or answer 403/404?

### 3. Commands (ask first)

1. Pause and play from a panel. How long until the panel shows it confirmed?
2. Next, previous, seek on the bar, shuffle, each repeat mode, volume.
3. Tap a track in a playlist, a playlist's play button, a song from search.
4. Move playback to another device with "Playing on". Does it keep playing?
5. Close Spotify everywhere, then press play: is "Nothing is playing" clear? Set **Default
   device** to the computer's name, open Spotify there without playing, and press play.

### 4. Failures

1. Unplug the server's internet for a minute: does the device say "No internet connection", and
   does it recover by itself?
2. Remove the app from the account (spotify.com › Account › Apps): does the device say signed out?
3. With a free account, if one is at hand: is "Spotify Premium is needed" shown on commands?

## Findings

None yet.
