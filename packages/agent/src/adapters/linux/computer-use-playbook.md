# Computer use

Every tool call costs a model turn, and turns are most of the time. Plan the steps, run the fixed ones together, and check once.

## Start

1. `open_app` the app you need (a request usually arrives while OpenOx is in front), then `observe` once.
2. Work from the outline: element IDs, roles, labels and `value`s. A screenshot helps only when the outline is thin (Terminal, pictures, canvases); pass `screenshot: false` otherwise.

## Act in few turns

- Run a fixed sequence in one `execute` script: for example click the field, type, press Enter, save. Check the last result in the script and return only what matters.
- Or use `act` with `observe: true` to act and look in one call.
- Read each `act` result: `focused` is the control that has focus afterwards, and `changed` says whether typing or a key changed its value. If `changed` is false, the text didn't land: click inside the text first (a point inside it), then type again.
- Don't look again after every step. Look again only after something you can't predict (a dialog, a new window, a page change) or when a result says to.
- Shortcuts are faster than menus: ControlOrMeta+n, +s, +f, +w, +z; ControlOrMeta+a selects all.

## When a result says

| Result | Do |
| --- | --- |
| `front_changed` | Observe, then go on in the app that's in front, or `open_app` the one you need. |
| `own_app` | OpenOx is in the way: its notice or one of its windows covers that point, or OpenOx itself is in front. Do what the error says: a point the app shows, typing into the focused control with no target, or `open_app` for the app you were using. Never repeat the same target. |
| `other_app` | That point is in another app's window. Choose a point in the app in front, or `open_app` the other one. |
| `paused` or `handedOff` | The person used the Mac or did a step: observe before going on. |
| `stopped` or `cancelled` | Stop and tell the person. Don't try again unless they ask. |
| The Mac is locked | Say so in one sentence. Unlock only if the person asks (`ox.computer.unlock`). |

## Waiting

Never wait inside a step and don't look again and again. When something must finish first ("when X finishes, do Y"), use a follow-through or a scheduled check where this Host offers them, as its follow-through rules say.

## Never

Type passwords, codes, card numbers or passkeys: secure fields are handed to the person. Set `commits` on any step that sends, pays, orders, books or deletes.
