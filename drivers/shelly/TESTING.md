# Testing the Shelly driver on a real device

For an agent (or person) on a network with a Shelly. The driver was written from Shelly's
documentation and tested against fakes built from it. Record the results under
[Findings](#findings) and fix the code where reality differs. Test one Gen1 and one newer device if
both are in use.

## Before you start

- **Ask what each output feeds**, and get a yes for the one you'll switch. Cutting power can damage
  a projector or an amplifier, or crash a computer. Best is a spare plug with a lamp on it.
- Write down which outputs are on, and put them back at the end.
- Don't change the Shelly's settings yourself. Ask its owner to.

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md). Below,
`CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`Test Shelly`.

### Shelly Plug US Gen4 (S4PL-00116US)

The first model to be tested. From [Shelly's documentation](https://shelly-api-docs.shelly.cloud/gen2/Devices/Gen4/ShellyPlugUSG4):

- One relay (`switch:0`) and a power meter, so expect `relay1` and `relay1-power`, and no `input1`:
  the button isn't listed as an input. The light sensor (`illuminance:0`) is ignored.
- It uses 2.4 GHz Wi-Fi only.
- It ships with Matter firmware. **Five quick presses of the button switch it to Zigbee firmware**,
  so press it once at a time. Shelly's pages don't say whether the local API works in Zigbee mode.
- Its limit is 15 A, 1800 W, resistive loads only. Test with a lamp.

## Steps

### 1. Read (read-only)

1. `node drivers/shelly/test/probe.ts --host <ip> --listen 120`. If it has a login, have the person
   set `SHELLY_PASSWORD` in their own terminal. Record the model and firmware.
2. Are the relay count, names, states and power right? Compare with the Shelly's web page.
3. While it runs, have someone press the device's button or wall switch. How soon does it show?
4. How often does the power reading change with a steady load?

### 2. The driver

1. Add a "Shelly relay or plug" device labelled `Test Shelly`. `CMD list test-shelly`: all online.
2. `CMD send test-shelly/relay1 switch.set on=true`, then `on=false`, then `switch.toggle`. Have
   someone confirm the load really switched.
3. Ask the owner to rename the output. Gen2+ should follow in a second, Gen1 within a minute.
4. If it has a login: does it work with the right password, and say so with a wrong one? Leave it
   connected for over an hour, then switch again (the sign-in expires after an hour).

### 3. Connection

1. Unplug the Shelly: it should show disconnected within about 20 s, and recover by itself.
2. Open the Shelly's web page and app at the same time. Does the driver stay connected?

## Findings

Nothing yet. Record the date, model, firmware, and the answer to each step.

| Question                                              | Step | Driver assumption                         |
| ----------------------------------------------------- | ---- | ----------------------------------------- |
| Are changes pushed after the first signed-in request? | 1.3  | Yes (Gen2+)                               |
| Sign-in on firmware before 2.0                        | 2.4  | Numeric nonce, `nc` as the device gave it |
| Is a cleared fault sent as `errors: null`?            | –    | Yes; if not, the 15 s re-read clears it   |
| Plug US Gen4 reports power as `apower` on `switch:0`? | 1.2  | Yes; if not, there is no `relay1-power`   |
| Gen1 with a refused password                          | 2.4  | Answers 401                               |
