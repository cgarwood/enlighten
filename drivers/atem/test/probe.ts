/**
 * A read-only probe for testing against a real ATEM: connects, prints what the switcher says
 * about itself, then prints every change made on it for a while. It never sends a change.
 *
 *   node drivers/atem/test/probe.ts --check
 *   node drivers/atem/test/probe.ts --host 192.168.1.60 [--listen 30]
 *
 * --check only loads `atem-connection`, whose native font library application-control policies
 * can block. Run it before going on site; it needs no switcher.
 */
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    host: { type: 'string' },
    listen: { type: 'string', default: '10' },
    check: { type: 'boolean', default: false },
  },
});
if (!values.host && !values.check) {
  console.error('Usage: node drivers/atem/test/probe.ts --check | --host <ip> [--listen <s>]');
  process.exit(2);
}

const lib = await import('atem-connection').catch((error: unknown) => {
  console.error(`atem-connection can't load: ${error instanceof Error ? error.message : error}`);
  console.error('The ATEM driver will not work on this computer. Try Docker, Linux or macOS.');
  process.exit(1);
});
if (values.check) {
  console.log('atem-connection loads on this computer.');
  process.exit(0);
}

const started = Date.now();
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(3)}s`;
const atem = new lib.Atem({ disableExitHandlers: true, disableMultithreaded: true });

const giveUp = setTimeout(() => {
  console.error(`${stamp()} no answer from ${values.host} in 10 s`);
  process.exit(1);
}, 10_000);

atem.on('error', (message) => console.error(`${stamp()} error: ${message}`));
atem.on('disconnected', () => console.log(`${stamp()} disconnected`));
atem.on('connected', () => {
  clearTimeout(giveUp);
  const state = atem.state;
  if (!state) {
    console.error(`${stamp()} connected, but the switcher sent no state`);
    process.exit(1);
  }
  const { info } = state;
  console.log(`${stamp()} connected to ${info.productIdentifier ?? '(no product name)'}`);
  console.log(`model: ${lib.Enums.Model[info.model] ?? info.model}`);
  console.log(
    `protocol version: ${lib.Enums.ProtocolVersion[info.apiVersion] ?? info.apiVersion} (${info.apiVersion})`,
  );
  console.log(`capabilities: ${JSON.stringify(info.capabilities)}`);
  // Only whether these exist: the streaming settings hold the stream key.
  console.log(`built-in streaming: ${state.streaming ? 'yes' : 'no'}`);
  console.log(`built-in recording: ${state.recording ? 'yes' : 'no'}`);
  state.video.mixEffects.forEach((me, i) => {
    if (!me) return;
    console.log(
      `M/E ${i + 1}: program ${me.programInput}, preview ${me.previewInput}, ` +
        `${info.mixEffects[i]?.keyCount ?? '?'} upstream keyers`,
    );
  });
  console.log(`downstream keyers: ${state.video.downstreamKeyers.length}`);
  const macros = state.macro.macroProperties.filter((macro) => macro?.isUsed);
  console.log(`macros: ${macros.map((macro) => macro!.name || '(unnamed)').join(', ') || 'none'}`);
  const mixer = state.fairlight ? 'Fairlight' : state.audio ? 'classic' : 'none';
  console.log(`audio mixer: ${mixer}`);
  for (const [id, channel] of Object.entries(state.audio?.channels ?? {})) {
    if (!channel) continue;
    const { sourceType, portType, mixOption, gain } = channel;
    console.log(`  ${id}\ttype ${sourceType}\tport ${portType}\tmix ${mixOption}\t${gain} dB`);
  }
  for (const [id, input] of Object.entries(state.fairlight?.inputs ?? {})) {
    for (const [source, value] of Object.entries(input?.sources ?? {})) {
      const { mixOption, supportedMixOptions, faderGain } = value?.properties ?? {};
      console.log(
        `  ${id}/${source}\ttype ${input?.properties?.inputType}\t` +
          `port ${input?.properties?.externalPortType}\tmix ${mixOption} of ` +
          `${supportedMixOptions?.join(',')}\t${faderGain} (hundredths of a dB)`,
      );
    }
  }
  console.log('inputs (id, long name, short name, M/Es it can be used on):');
  for (const input of Object.values(state.inputs)) {
    if (!input) continue;
    const mes = [0, 1, 2, 3].filter((me) => input.meAvailability & (1 << me)).map((me) => me + 1);
    console.log(
      `  ${input.inputId}\t${input.longName}\t${input.shortName}\t${mes.join(',') || '-'}`,
    );
  }

  console.log(`${stamp()} watching for changes for ${values.listen} s`);
  atem.on('stateChanged', (now, paths) => {
    const buses = now.video.mixEffects.map(
      (me, i) => `M/E ${i + 1} pgm ${me?.programInput} pvw ${me?.previewInput}`,
    );
    // Some switchers report meters or the clock constantly; those aren't the driver's.
    const shown = paths.filter((p) => /^(video|inputs|macro|audio|fairlight)/.test(p));
    if (shown.length) console.log(`${stamp()} ${shown.join(' ')}  [${buses.join('; ')}]`);
  });
  setTimeout(
    () => {
      void atem.destroy().finally(() => process.exit(0));
    },
    Number(values.listen) * 1000,
  );
});

atem.connect(values.host!).catch((error: unknown) => {
  console.error(`${stamp()} can't connect: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
