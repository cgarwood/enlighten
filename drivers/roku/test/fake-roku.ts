/**
 * A fake Roku TV answering ECP, built from Roku's ECP documentation. It acts on the keys and
 * launches the driver sends (power, inputs, apps, home) the way the documentation describes,
 * so it can't catch a misreading of that documentation: only a real TV can.
 */
import http from 'node:http';
import { closeServer, listenLocally } from '@enlighten/driver-kit/testing';

export interface FakeApp {
  id: string;
  type: 'appl' | 'tvin';
  name: string;
}

export const DEFAULT_APPS: FakeApp[] = [
  { id: 'tvinput.hdmi1', type: 'tvin', name: 'ProPresenter' },
  { id: 'tvinput.hdmi2', type: 'tvin', name: 'HDMI 2' },
  { id: 'tvinput.cvbs', type: 'tvin', name: 'AV' },
  { id: 'tvinput.dtv', type: 'tvin', name: 'Live TV' },
  { id: 'tvinput.hdmi5', type: 'tvin', name: 'Lobby feed' },
  { id: '12', type: 'appl', name: 'Netflix' },
  { id: '837', type: 'appl', name: 'YouTube & Kids' },
];

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class FakeRoku {
  isTv = true;
  powerMode = 'PowerOn';
  apps: FakeApp[] = DEFAULT_APPS.map((app) => ({ ...app }));
  /** The app on screen; `null` is the home screen. */
  active: string | null = 'tvinput.hdmi1';
  screensaver = false;
  /** Answer 403 to commands, as with "Control by mobile apps" set to Limited. */
  forbidCommands = false;
  /** Don't answer at all. */
  silent = false;
  readonly posts: string[] = [];
  queries = 0;
  readonly #server = http.createServer((req, res) => this.#handle(req, res));

  start(): Promise<number> {
    return listenLocally(this.#server);
  }

  async stop(): Promise<void> {
    await closeServer(this.#server);
  }

  #handle(req: http.IncomingMessage, res: http.ServerResponse) {
    if (this.silent) return; // never answers; the client times out
    const url = decodeURIComponent(req.url ?? '');
    const xml = (body: string) =>
      res
        .writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"' })
        .end(`<?xml version="1.0" encoding="UTF-8" ?>\n${body}`);

    if (req.method === 'GET') {
      this.queries++;
      if (url === '/query/device-info') {
        return xml(
          `<device-info>\n\t<udn>015e5108-9000-1046-8035-b0a737964dfb</udn>\n` +
            `\t<model-name>55R635</model-name>\n\t<user-device-name>Lobby TV</user-device-name>\n` +
            `\t<is-tv>${this.isTv}</is-tv>\n\t<supports-find-remote>true</supports-find-remote>\n` +
            `\t<power-mode>${this.powerMode}</power-mode>\n\t<software-version>12.5.0</software-version>\n` +
            `</device-info>`,
        );
      }
      if (url === '/query/apps') {
        const apps = this.apps
          .filter((app) => this.isTv || app.type === 'appl')
          .map(
            (app) =>
              `\t<app id="${app.id}" type="${app.type}" version="1.0.0">${escape(app.name)}</app>`,
          );
        return xml(`<apps>\n${apps.join('\n')}\n</apps>`);
      }
      if (url === '/query/active-app') {
        const app = this.apps.find((a) => a.id === this.active);
        const main = app
          ? `<app id="${app.id}" type="${app.type}" version="1.0.0">${escape(app.name)}</app>`
          : // As Roku OS 16 reports it; older versions send `<app>Roku</app>`.
            '<app id="562859" type="home" version="1.0.0">Roku Dynamic Menu</app>';
        const saver = this.screensaver
          ? '<screensaver id="55545" type="ssvr" version="2.0.1">Default screensaver</screensaver>'
          : '';
        return xml(`<active-app>\n\t${main}\n\t${saver}\n</active-app>`);
      }
      return res.writeHead(404).end();
    }

    if (req.method === 'POST') {
      this.posts.push(url);
      if (this.forbidCommands) return res.writeHead(403).end();
      const [, verb, arg = ''] = url.split('/');
      if (verb === 'keypress') {
        if (arg === 'PowerOn') this.powerMode = 'PowerOn';
        else if (arg === 'PowerOff') this.powerMode = 'Ready';
        // While off, a real TV neither obeys an input key nor answers.
        else if (arg.startsWith('Input') && this.powerMode !== 'PowerOn') return;
        else if (arg === 'Home') this.active = null;
        else if (arg.startsWith('Input')) {
          const input = { InputTuner: 'dtv', InputAV1: 'cvbs' }[arg] ?? arg.slice(5).toLowerCase();
          this.active = `tvinput.${input}`;
        }
        return res.writeHead(200).end();
      }
      if (verb === 'launch') {
        if (!this.apps.some((app) => app.id === arg)) return res.writeHead(404).end();
        this.active = arg;
        return res.writeHead(200).end();
      }
      return res.writeHead(404).end();
    }
    res.writeHead(405).end();
  }
}
