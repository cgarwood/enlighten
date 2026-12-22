/**
 * What the two test modules have in common: a module for a made-up lamp box that sends
 * "lamp <n> <on|off>" lines and takes "set <n> <on|off>". It connects and reconnects by itself, as
 * real modules do.
 */
const net = require('node:net');
const fs = require('node:fs');

exports.fields = [
  { type: 'static-text', id: 'info', width: 12, label: 'About', value: '<b>Lamps</b>' },
  { type: 'bonjour-device', id: 'bonjour', width: 6, label: 'Found' },
  // A documentation address, which nothing answers: a module started with defaults can't connect.
  { type: 'textinput', id: 'host', width: 6, label: 'IP', default: '192.0.2.1' },
  { type: 'number', id: 'port', width: 6, label: 'Port', default: 1, min: 1, max: 65535 },
  { type: 'static-text', id: 'info', width: 12, label: 'More', value: 'Again' },
];

const LAMPS = [1, 2, 3].map((id) => ({ id, label: `Lamp ${id}` }));
const lamp = { type: 'dropdown', id: 'lamp', label: 'Lamp', default: 1, choices: LAMPS };

exports.lamps = (Base) =>
  class Lamps extends Base {
    on = {};

    async init(config) {
      this.config = config;
      this.define();
      this.connect();
    }

    async destroy() {
      this.stopped = true;
      this.socket?.destroy();
    }

    getConfigFields() {
      return exports.fields;
    }

    async configUpdated() {}

    connect() {
      this.updateStatus('connecting');
      const socket = (this.socket = net.connect(this.config.port, this.config.host));
      let buffer = '';
      socket.on('connect', () => this.updateStatus('ok'));
      socket.on('data', (data) => {
        const lines = (buffer + data).split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const [, id, state] = line.split(' ');
          this.on[id] = state === 'on';
          this.setVariableValues({ [`Lamp_${id}`]: state });
        }
        this.checkFeedbacks('lamp_on');
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        if (this.stopped) return;
        this.updateStatus('disconnected', 'Lamp box gone');
        setTimeout(() => this.stopped || this.connect(), 100);
      });
    }

    define() {
      this.setActionDefinitions({
        set: {
          name: 'Set a lamp',
          options: [lamp, { type: 'checkbox', id: 'on', label: 'On', default: true }],
          callback: ({ options }) => {
            this.socket.write(`set ${options.lamp} ${options.on ? 'on' : 'off'}\n`);
          },
        },
        fail: {
          name: 'Fail',
          options: [],
          callback: () => {
            throw new Error('Lamp is broken');
          },
        },
        pair: {
          name: 'Save a token, and a new port',
          options: [{ type: 'number', id: 'port', label: 'Port', default: 1, min: 1, max: 65535 }],
          callback: ({ options }) => {
            this.config = { ...this.config, port: options.port, token: { value: 'abc' } };
            this.saveConfig(this.config);
          },
        },
        paired: {
          name: 'Fail unless paired',
          options: [],
          callback: () => {
            if (this.config.token?.value !== 'abc') throw new Error('Not paired');
          },
        },
        crash: { name: 'Crash', options: [], callback: () => process.exit(7) },
        peek: {
          name: 'Read a file, and look for a password',
          options: [{ type: 'textinput', id: 'file', label: 'File', default: '' }],
          callback: ({ options }) => {
            if (process.env.ENLIGHTEN_PASSWORD) throw new Error('Found a password');
            fs.readFileSync(options.file);
          },
        },
      });
      this.setFeedbackDefinitions({
        lamp_on: {
          type: 'boolean',
          name: 'Lamp is on',
          defaultStyle: {},
          options: [lamp],
          callback: ({ options }) => this.on[options.lamp] === true,
        },
        look: { type: 'advanced', name: 'Look', options: [], callback: () => ({}) },
      });
      const names = LAMPS.map(({ id, label }) => [`Lamp_${id}`, label]);
      this.setVariableDefinitions(this.variables(names));
    }
  };
