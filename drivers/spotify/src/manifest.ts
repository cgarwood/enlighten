import type { DriverManifest } from '@enlighten/core';

export const manifest: DriverManifest = {
  id: 'spotify',
  name: 'Spotify',
  version: '0.1.0',
  manufacturer: 'Spotify',
  categories: ['audio'],
  keywords: ['music', 'streaming', 'playlist'],
  description:
    'Spotify playback on whichever computer or speaker is playing, over the Spotify Web API: play, pause, skip, seek, shuffle, repeat, volume, playlists, search and the device it plays on. Needs the internet and Spotify Premium.',
  signIn: {
    label: 'Sign in to Spotify',
    help: 'Save the Client ID first. Then sign in with the Spotify account that plays the music.',
  },
  configFields: [
    {
      type: 'static-text',
      id: 'help',
      label: 'Before you add it',
      value:
        'Create an app at developer.spotify.com/dashboard (Web API), and add the redirect URI shown under “Sign in to Spotify” below exactly as it is. Copy the app’s Client ID here. No client secret is needed. The account that signs in needs Spotify Premium to control playback.',
    },
    {
      type: 'textinput',
      id: 'clientId',
      label: 'Client ID',
      minLength: 1,
      regex: '/^[A-Za-z0-9]{16,64}$/',
    },
    {
      type: 'textinput',
      id: 'defaultDevice',
      label: 'Default device',
      description:
        'The Spotify Connect device to play on when nothing is playing, by its name as Spotify shows it, e.g. “Booth PC”. Leave empty to only play where Spotify is already active.',
    },
    {
      type: 'secret-text',
      id: 'refreshToken',
      label: 'Sign-in token',
      hidden: true,
    },
  ],
};
