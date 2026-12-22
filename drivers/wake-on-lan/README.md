# Wake-on-LAN computer

One device per computer, such as the ONYX PC or a ProPresenter machine. Its `power` entity
wakes the computer with a magic packet and shows whether it is on.

| Power        | Means                                                                              |
| ------------ | ---------------------------------------------------------------------------------- |
| `on`         | The computer answers on the network.                                               |
| `turning-on` | The magic packet went out; waiting for it to answer (up to the boot timeout).      |
| `off`        | It doesn't answer (after two missed checks, so one lost probe doesn't flicker it). |
| `unknown`    | No address to check is set.                                                        |

`power.set { state: on }` (or `toggle` while it is off) wakes it. Wake-on-LAN can't turn a
computer off; that fails as unsupported.

## Config

| Field                       | Meaning                                                                                                                        |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| MAC address                 | Of the network card that wakes the computer.                                                                                   |
| Send to (broadcast address) | `255.255.255.255` reaches the server's own network; for another subnet use its broadcast address (the router must forward it). |
| Port                        | Usually 9 (sometimes 7).                                                                                                       |
| Computer's IP address       | Used to tell whether it is on. Without it, power stays `unknown`.                                                              |
| Ports to check              | The computer is on when any of these accepts _or refuses_ a connection. Only silence means off.                                |
| Check every                 | Seconds between checks (every 2 s while it is starting).                                                                       |
| Give up waiting after       | How long `turning-on` lasts before it shows `off` again.                                                                       |

Checks open TCP connections rather than pinging, because ICMP needs privileges a container
doesn't have. Pick ports the computer answers on even with nothing running: 445 and 3389 on
most Windows PCs, 22 or 5900 on a Mac with remote login or screen sharing on. A refused
connection counts, so a firewall that rejects (rather than drops) is fine.

In Docker, broadcasts need host networking (`network_mode: host`).

## In a start-up script

```yaml
- alias: Wake the ProPresenter machines
  action: power.set
  target: { entity: [propresenter-side/power, propresenter-wall/power] }
  data: { state: 'on' }
- wait_template: >
    {{ state('propresenter-side/power') == 'on' && state('propresenter-wall/power') == 'on' }}
  timeout: 3m
```

## Before relying on it

Wake-on-LAN has to be turned on in each computer's BIOS/UEFI and network adapter settings, and
Windows' fast start-up turned off, or the card sleeps too deeply to hear the packet. Some
switches drop broadcasts. Check each machine once by hand.

Not yet tried on a real computer: see [TESTING.md](TESTING.md) for the plan.
