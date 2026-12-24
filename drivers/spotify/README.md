# Spotify driver

Controls Spotify playback on whichever computer, phone or speaker is playing, through the
[Spotify Web API](https://developer.spotify.com/documentation/web-api). Driver id: `spotify`.

It needs the internet and a **Spotify Premium** account: Spotify refuses playback commands for
free accounts. When the internet is down or the account is signed out, the entities show as
unavailable with the reason, and everything else in Enlighten keeps running.

Not tried on a real account yet 🧪: it was written from Spotify's reference (including the
February and December 2026 changes) and tested against a fake. See [TESTING.md](TESTING.md).

## Setting it up

1. Sign in at <https://developer.spotify.com/dashboard> with any Spotify account and **Create
   app**. Give it a name (e.g. "Enlighten"), tick **Web API**, and agree to the terms.
2. Add a Device in Enlighten: **Admin › Devices › Add device › Spotify**. Copy the app's
   **Client ID** into it and save. There is no client secret: the driver signs in with the
   Authorization Code flow with PKCE, which doesn't need one.
3. Open the device again. Under **Sign in to Spotify** is the redirect URI, e.g.
   `http://127.0.0.1:3000/api/sign-in/callback`. In the Spotify app's **Settings › Redirect
   URIs**, add it **exactly** as shown, and save. Spotify accepts only HTTPS addresses or a
   loopback IP address (`127.0.0.1`; it refuses `localhost`), which is why it points at the
   server's own computer.
4. Press **Sign in to Spotify**, sign in with the account that plays the music, and press
   **Agree**.
   - On the server's own computer, the page Spotify sends you back to finishes the sign-in by
     itself.
   - On another computer or a tablet, that page won't load ("can't reach 127.0.0.1"). That's
     expected: copy the whole address from the address bar, paste it into the box under the
     button, and press **Finish**. It works once, within ten minutes.
5. A Spotify app in the Personal tier (Spotify's former "development mode") only lets in
   accounts added under the app's **User Management**. If the music account isn't the one that
   made the app, add it there.

The sign-in token is kept with the device's passwords: never shown again and left out of
exports unless the admin asks. Spotify replaces it now and then, and the driver saves the new
one. If someone removes the app from the Spotify account, the device says it is signed out:
sign in again.

**Default device** (optional) is the name of the Spotify Connect device to play on when Spotify
isn't playing anywhere, e.g. "Booth PC". Without it, play needs Spotify to be open and active
somewhere, as the Spotify app itself does.

## Entities

The same keys and capabilities as the simulator's `music` profile, so a dashboard made with the
simulator works unchanged.

| Key              | Name           | Capabilities                                                                                                                                                                  |
| ---------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spotify`        | Spotify        | transport (play, pause, next, previous, seek, shuffle, repeat), now-playing with artwork, playhead clock, source-select (your playlists), level (the device's volume), browse |
| `spotify-output` | Spotify output | source-select over the Spotify Connect devices; selecting one moves playback there                                                                                            |

Browse (for the `music-library` widget) has the account's playlists at the top, a playlist's
tracks below each, and search for songs and playlists (up to 10 of each, Spotify's limit).
Firing a playlist plays it from the start, a track in a playlist plays the playlist from that
track, and a song from search plays that song. Artwork comes through the server like every
other picture: panels never talk to Spotify.

| Action                      | Web API                                                                     |
| --------------------------- | --------------------------------------------------------------------------- |
| playback state              | `GET /v1/me/player`; devices `GET /v1/me/player/devices`                    |
| play, play a playlist/track | `PUT /v1/me/player/play` (`context_uri`, `offset.uri`, `uris`, `device_id`) |
| pause, next, previous       | `PUT /v1/me/player/pause`, `POST …/next`, `POST …/previous`                 |
| seek, shuffle, repeat       | `PUT /v1/me/player/seek`, `…/shuffle`, `…/repeat` (off/context/track)       |
| volume                      | `PUT /v1/me/player/volume`                                                  |
| move to another device      | `PUT /v1/me/player` with `device_ids`                                       |
| playlists, tracks, search   | `GET /v1/me/playlists`, `/v1/playlists/{id}/items`, `/v1/search`            |

Repeat is `off`, `all` (Spotify's "context") or `one` ("track").

## How it works

- **Polling.** Spotify doesn't push playback changes, so the driver reads playback every 3 s
  while something plays and every 10 s otherwise, devices every 15 s, playlists every 5
  minutes, and playback every second for a few seconds after each command, so panels see the
  command confirmed well within their 4 s. The position is sent as a playhead clock and re-sent
  only when Spotify's position drifts more than 1.5 s from it, so it moves smoothly on panels
  between reads.
- **Tokens.** The access token is refreshed a minute before it expires (and once more if Spotify
  answers 401). Refresh tokens are rotated by Spotify; each new one is saved straight away, and
  only one refresh runs at a time, because a used refresh token stops working.
- **429.** When Spotify answers "Too Many Requests", nothing is sent until its `Retry-After` has
  passed; commands meanwhile say to try again in so many seconds.
- **Offline and signed out.** The device status says `connection_failure` ("No internet
  connection") or `authentication_failure` ("Not signed in"), which takes both entities offline
  with that reason. The driver keeps checking and comes back by itself when the internet does;
  a revoked sign-in waits for someone to sign in again. This is the driver's normal polling,
  not a reconnect loop: `init` never fails because Spotify can't be reached.
- **Signing in** is the server's general sign-in mechanism (`signIn` in the manifest, see
  [driver-interface.md](../../docs/driver-interface.md#signing-in-to-an-online-account)): the
  driver makes the PKCE verifier and the authorize address, and exchanges the code; the server
  makes the one-time `state` and serves the callback.

## Why no npm client

Checked in December 2026: [`spotify-web-api-node`](https://www.npmjs.com/package/spotify-web-api-node)
(MIT) was last released in 2021, before PKCE support and the 2026 API changes;
[`@spotify/web-api-ts-sdk`](https://www.npmjs.com/package/@spotify/web-api-ts-sdk) (Apache-2.0)
was last released in January 2024, is built around the browser's own sign-in redirects, and
predates the 2026 field renames (`tracks` → `items`). The driver uses about fifteen endpoints,
so it has a small client of its own over `fetch` (`src/api.ts`, `src/auth.ts`).

## Verified so far

Nothing on a real account yet. Tested only against the fake in `test/fake-spotify.ts`.
