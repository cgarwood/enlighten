# Planning Center Services driver

The order of service from [Planning Center Services](https://www.planningcenter.com/services), with
each item's length and notes, and **Services Live**: which item is on, how long it has left, and how
long the earlier ones took. Driver id: `planning-center-services`.

It reads only, unless an admin ticks **Let panels run Services Live**. It needs the internet; when
that is down its entities show as unavailable and everything else keeps running.

Not tried on a real account yet 🧪: see [Verified so far](#verified-so-far).

## Setting it up

1. Sign in to Planning Center as the person Enlighten should act as, open
   <https://api.planningcenteronline.com/oauth/applications>, and create a **Personal Access
   Token**. It has a Client ID and a Secret.
2. In Enlighten: **Admin › Devices › Add device › Planning Center Services**. Enter both, and the
   **service type** by name ("Sunday Morning") or number. With one service type it can stay empty.
   Add a device for each service type you use.
3. Leave **Let panels run Services Live** unticked unless panels should move Live.

**Whose token?** Enlighten sees and can do what that person can. Prefer an account of its own, for
two reasons. Planning Center knows control of Live by person, so if someone runs Live in a browser
as the same person, Enlighten counts that as its own control. And the token stops working when
that person's account goes. Reading needs only view access to the service type; running Live needs
an editor, or someone given control of Live in the service type's settings.

## Entities

| Key               | Name               | Capabilities                                                                                                         |
| ----------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `plan`            | Service order      | sequence (every item, the live one marked; `next` and `previous` run Live), browse (an item's notes)                 |
| `plan-select`     | Plan               | source-select: "Today's or the next", or a plan from the list                                                        |
| `current-item`    | Current item       | sensor: its title, or nothing                                                                                        |
| `next-item`       | Next item          | sensor: its title. Headers and items left out of this service are skipped                                            |
| `item-clock`      | Item time left     | clock: counts down the live item's planned length, and on past zero                                                  |
| `live-state`      | Services Live      | sensor: `not started`, `live` or `ended`                                                                             |
| `live-controller` | Live controlled by | sensor: who is running Live, or nothing                                                                              |
| `live-control`    | Control of Live    | switch: on while Enlighten has control. Only with **Let panels run Services Live**                                   |
| `note-<category>` | <Category> notes   | sensor: the live item's note in that category, e.g. `note-audio`. One for each of the service type's note categories |

An item's text in `plan` is its planned length, then `took 5:10` once Live has moved on, then its
notes. The times are those of the service Live is in, or was last in.

### On a dashboard

```yaml
- type: cue-list # the order of service; add `controls: true` for Previous and Next
  entity: planning-center/plan
- type: clock
  entity: planning-center/item-clock
- type: status # just the audio team's note for what is on now
  entity: planning-center/note-audio
- type: browser # tap an item to read all its notes
  entity: planning-center/plan
```

An automation can follow Live by triggering on `current-item` or `live-state`.

## Running Live

- **Next** and **Previous** first take control if nobody has it. If someone else does, they are
  refused, with that person's name.
- Turning on **Control of Live** takes it from whoever has it. That is a deliberate step: give the
  button a `confirm`.
- Turning it off lets go only if Enlighten has it.
- Live only moves one item at a time, so tapping an item in the list doesn't go to it.
- Planning Center records the times, and everyone watching Live sees the change. Enlighten can't
  undo a recorded time. **Previous** goes back an item; what that does to its recorded time hasn't
  been checked.

## How it works

- **Which plan.** The first whose planned end is less than an hour ago, going by its service times
  (two hours are assumed when it has no end). A plan that is live stays until Live ends. A plan
  picked on a panel stays picked until someone picks another or the device reconnects.
- **Polling.** Where Live is: every 3 s from an hour before a service until an hour after and while
  Live runs, otherwise every 15 s. Items and notes: every 30 s and whenever Live moves. Plans and
  note categories: every 5 minutes. That is about 25 requests a minute. Planning Center's own docs
  weren't readable on limits; community clients give 100 requests per 20 seconds. After a 429
  nothing is sent until its `Retry-After` has passed.
- **Commands** are never repeated by themselves: a repeated Next would skip an item.
- **Clocks.** Time left is counted from Planning Center's start time by the server's clock, so the
  server's clock has to be right.

| What                 | API (`https://api.planningcenteronline.com/services/v2`)                             |
| -------------------- | ------------------------------------------------------------------------------------ |
| service type, person | `GET /service_types`, `GET /me`                                                      |
| plans                | `GET /service_types/{id}/plans?filter=after&include=plan_times`                      |
| items, notes, times  | `GET …/plans/{id}/items?include=item_notes,item_times`                               |
| note categories      | `GET /service_types/{id}/item_note_categories`                                       |
| Live                 | `GET …/plans/{id}/live?include=items,current_item_time,controller`                   |
| running Live         | `POST …/live/toggle_control`, `…/live/go_to_next_item`, `…/live/go_to_previous_item` |

`toggle_control` frees Live when anyone has it and takes it when nobody does, so the driver always
reads who has it first.

## Sources, and why no npm client

Written from Planning Center's
[API documentation](https://api.planningcenteronline.com/services/v2/documentation) (version
2018-11-01). It lists the Live actions without explaining them; how they behave comes from
Bitfocus's [Companion module](https://github.com/bitfocus/companion-module-planningcenter-serviceslive)
(MIT).

Checked in December 2026: Planning Center's own `@planningcenter/api-client` has no open licence;
`planning-center-api` (MIT) is at 0.0.20; the `@rachelallyson` packages (MIT) that were found cover
People and Check-Ins. The driver needs eight addresses, so it has a small client of its own over
`fetch` (`src/api.ts`).

## Not covered

Moving straight to an item, resetting Live's times, Live's chat, who is scheduled, attachments, and
changing plans or notes.

## Verified so far

Nothing on a real account. Tested only against the fake in `test/fake-planning-center.ts`.
