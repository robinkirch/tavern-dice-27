# Dice-Box (tavern fork)

[![npm](https://img.shields.io/npm/v/@robinkirch/dice-box.svg)](https://www.npmjs.com/package/@robinkirch/dice-box)
[![types](https://img.shields.io/npm/types/@robinkirch/dice-box.svg)](./index.d.ts)
[![license](https://img.shields.io/npm/l/@robinkirch/dice-box.svg)](./LICENSE)

3D dice roller for the browser, built with [BabylonJS](https://www.babylonjs.com/) 9 and [AmmoJS](https://github.com/kripken/ammo.js/), with rendering and physics in web workers.

This is a fork of [`@3d-dice/dice-box`](https://github.com/3d-dice/dice-box) by Frank Ali. Version 2 adds:

- **Multiplayer sync:** every roll is a recording that other clients replay frame for frame. Everyone sees the same dice, even when dice already lie on the board.
- **Board snapshots** for players who join late.
- **One queue for every board operation**, so rolls coming from the network never overlap.
- **Mobile support:** sharp rendering on high-dpi screens, automatic resizing, smaller shadow maps on touch devices, and safe handling of background tabs.
- Current dependencies (Babylon 9, Vite 8), TypeScript types, and many bug fixes (see [docs/OVERHAUL.md](docs/OVERHAUL.md)).

![Demo Screenshot](https://raw.githubusercontent.com/robinkirch/tavern-dice-27/main/dice-screenshot.jpg)

The upstream docs at [fantasticdice.games](https://fantasticdice.games) still describe the base API (config, notation, result objects). The changes are listed below.

## Install

```bash
npm install @robinkirch/dice-box
npx dice-box-assets            # copies ammo + themes to ./public/assets/dice-box
# or: npx dice-box-assets static/dice
```

Unlike 1.x there is no interactive `postinstall` step any more. Run `dice-box-assets` once, or add it to your build scripts.

```javascript
import DiceBox from '@robinkirch/dice-box'

const box = new DiceBox({
  container: '#dice-box',          // the canvas fills this element
  assetPath: '/assets/dice-box/',  // public URL of the copied assets
})

await box.init()
const results = await box.roll('2d20+3')
```

Give the container a size. The canvas defaults to `width: 100%; height: 100%`, and your own CSS always wins.

### Colors

Themes with a `color` material (like the bundled `default`) can be tinted per roll or per dice group. Light colors automatically get dark numbers. Colors are part of the recording, so every player sees the same colors.

```javascript
box.roll([
  { sides: 6, qty: 2, themeColor: '#c0392b' },
  { sides: 20, themeColor: '#2471a3' },
  { sides: 8, themeColor: '#f4d03f' },   // dark numbers
])
box.add('1d12', { themeColor: '#7d3c98' })
```

Themes with a `standard` material (fixed textures) ignore `themeColor`. Different themes can also be mixed per group (`{ sides: 6, theme: 'rust' }`).

## Migrating from `@3d-dice/dice-box` 1.x

| 1.x | 2.x |
|---|---|
| `npm install @3d-dice/dice-box` | `npm install @robinkirch/dice-box` |
| interactive `postinstall` copies the assets | run `npx dice-box-assets [target]` yourself |
| `import DiceBox from '@3d-dice/dice-box'` | `import DiceBox from '@robinkirch/dice-box'` |
| no cleanup | call `box.destroy()` when the component unmounts (React StrictMode) |
| `onCollision` reported raw physics ids | reports `dieId`s and box parts (`box_bottom`, `box_wall_north`, …) |
| d100 `00` + `0` was ambiguous | standard convention: `00` + `0` = 100 |

The rest of the config, the notation and the result objects stay compatible. Results additionally contain a `dieId`.

## Multiplayer

Each client creates its own box with the **same `arenaAspect`**, so the dice box has the same shape everywhere. Every change to the board (roll/add, remove, clear) is emitted as an *operation*. Broadcast it, and apply incoming operations in the same order on every client.

```javascript
const box = new DiceBox({
  container: '#dice-box',
  assetPath: '/assets/dice-box/',
  arenaAspect: 16 / 9,                                   // identical on all clients
  onOperation: (op) => socket.send(DiceBox.encodeOperation(op)),
  onDesync: (info) => console.warn('board out of sync', info),
})
await box.init()

socket.onmessage = (msg) => box.applyOperation(msg.data) // queued, duplicates ignored

box.roll('3d6')        // simulated locally, the recording goes to everyone else
```

How it works:

1. The rolling client simulates the whole throw in its physics worker with a fixed time step. This takes about 15 ms for 10 dice.
2. The result is a recording: transforms at 45 fps, the final resting pose, and the value of every die. `encodeOperation` packs the frames as int16 base64, about 0.85 kB per die per second of motion (typically 2–4 kB per die). The resting pose stays exact.
3. Every client, including the roller, plays the recording back. Physics engine, frame rate and device no longer matter.
4. Settled dice stay in every client's physics world as static bodies, so later rolls bounce off them identically.

**Joining late:** an existing client sends a snapshot, and the new client loads it, then applies the operations that follow.

```javascript
// host
peer.send(JSON.stringify(box.getSnapshot()))
// new player
await box.loadSnapshot(snapshotString)
```

Operations carry `baseRevision` and `id`. Operations already contained in a snapshot are skipped automatically. If two clients change the board at the same moment, their orders can differ. Route operations through a server that assigns the order, and watch `onDesync`.

### New API

| | |
|---|---|
| `onOperation(op)` | every local board change, ready to broadcast |
| `onRollRecorded(recording)` | only the roll recordings |
| `applyOperation(op \| string)` | apply a remote operation (queued) |
| `playRecording(recording \| string)` | play a remote recording (queued) |
| `getSnapshot()` / `loadSnapshot(s)` | board state for late joiners |
| `idle()` | resolves when the queue is empty |
| `revision` | number of applied board operations |
| `destroy()` | stop workers, remove the canvas |
| `DiceBox.encodeOperation` / `decodeOperation`, `encodeRecording` / `decodeRecording` | compact transport format |

Results now contain a `dieId` that is the same on every client.

### New / changed options

| option | default | |
|---|---|---|
| `container` | `null` (body) | css selector |
| `arenaAspect` | `null` | fixed width/depth ratio of the box. **Required for multiplayer.** `null` follows the canvas (old behaviour). |
| `devicePixelRatio` | `min(window.devicePixelRatio, maxDevicePixelRatio)` | render resolution |
| `maxDevicePixelRatio` | `2` | cap for phones with dpr 3+ |
| `shadowMapSize` | `1024` on touch devices, otherwise `2048` | |
| `preserveDrawingBuffer` | `false` | `true` if you need `canvas.toDataURL()` |
| `collisionThreshold` | `0.1` | minimum force for `onCollision` (now throttled per pair) |
| `clientId` | random | identifies this box in recordings |

`onCollision(a, b, force)` now reports die ids (`dieId`) or box parts (`box_bottom`, `box_wall_north`, …), in sync with the animation on every client.

## Security

- Recordings, operations and snapshots from other players are treated as **untrusted**. Before anything touches internal state or the workers, every field is whitelisted, type checked and bounded: max 300 dice, 60 s of frames per die, finite numbers only, theme names `[A-Za-z0-9_-]`, no `__proto__` ids, cross references checked. The claimed duration is recomputed. Rejected data makes the returned promise reject with a `DiceBoxValidationError`, and the board stays unchanged.
- Your network layer should still authenticate players and limit message size and rate.
- Content Security Policy: rendering and physics run in inline workers, so allow `worker-src blob:`. Ammo needs `script-src 'wasm-unsafe-eval'` to compile its wasm.

## Develop

```bash
npm install
npm run dev        # playground: index.html with 3 synced boxes (roller, mirror, late joiner)
npm test           # Node: physics, face values vs Babylon picking, leak check, recording format, input validation
npm run test:e2e   # browser: sync, snapshot, queue, mobile viewport (uses your installed Chrome)
npm run build      # dist/ + dist/assets
```

`node test/settle-stats.mjs` prints statistics on how dice come to rest (durations, tilt, timeouts).

## Credits

Original project and default theme by [Frank Ali](https://github.com/3d-dice/dice-box). Special thanks from the original author to [Quest Portal](https://www.questportal.com/) for license-free dice models. More themes: [3d-dice/dice-themes](https://github.com/3d-dice/dice-themes).
