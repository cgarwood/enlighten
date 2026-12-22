# Testing Wake-on-LAN on real computers

For an agent (or person) on the same network as the computers to wake: at the church, the ONYX
PC and both ProPresenter machines. The driver has only been tested against local sockets.
Record the results under [Findings](#findings), one row per computer.

## Before you start

- **Ask before anyone shuts a computer down**, and confirm nobody is using it. A computer that
  doesn't wake needs someone standing next to it.
- Test one computer at a time, starting with the least important.
- Waking is harmless. The driver can't turn anything off.

## What you need

- For each computer: its MAC address (**wired** adapter; `getmac /v` on Windows, `ifconfig en0`
  on a Mac), IP address, and how it is normally turned off (shut down or sleep).
- Wake-on-LAN set up as the [README](README.md#before-relying-on-it) says.
- This computer on the **same subnet**, by cable. With Wi-Fi connected too, Windows may send
  `255.255.255.255` out of the wrong adapter: use the subnet's own broadcast address instead
  (for example `10.0.20.255`).

Signing in, adding a device and `command.ts` are explained in [CLAUDE.md](../../CLAUDE.md).
Below, `CMD` stands for `node packages/server/scripts/command.ts`, and the device is labelled
`Test PC`.

## Steps

### 1. While it is on

1. Add a "Wake-on-LAN computer" device labelled `Test PC` with the MAC, IP address and broadcast
   address.
2. `CMD watch test-pc/power 15`: it should be `on`. If it says `off`, a firewall is dropping every
   port checked: find one that answers (`Test-NetConnection <ip> -Port 445` in PowerShell) and
   set it in the device. For ProPresenter, use its own API port.

### 2. Off and on (with permission)

1. `CMD watch test-pc/power 120` while someone turns it off the normal way. It should become `off`
   after two missed checks. Record how long. If it stays `on`, something else is answering at
   that address.
2. Wait at least two minutes, so the network card has really gone to sleep.
3. `CMD send test-pc/power power.set state=on`, then `CMD watch test-pc/power 240`. It should go
   `turning-on`, then `on`. Record the time until `on`, and until its program (ONYX,
   ProPresenter) is ready to use.
4. If it doesn't wake, check in this order: the link light on its network port while off;
   BIOS/UEFI setting; the adapter's "Wake on Magic Packet"; Windows fast start-up; the wired
   MAC, not the Wi-Fi one; the broadcast address. Capturing on another machine
   (Wireshark, filter `wol`) shows whether the packet reaches the network.
5. Set "Give up waiting" to about twice the time measured.
6. Repeat after it has been off **overnight**, and once after its power has been cut and
   restored. Some computers don't wake after a power cut until started once by hand.

### 3. The real server

Repeat step 2.3 once from the machine Enlighten will really run on. In Docker this needs host
networking.

## Findings

Nothing yet.

| Computer | Date | Wakes from (shutdown / sleep) | Port that answers | Seconds to `on` | Seconds to program ready | Notes |
| -------- | ---- | ----------------------------- | ----------------- | --------------- | ------------------------ | ----- |
