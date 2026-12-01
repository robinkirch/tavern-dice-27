# Überarbeitung des Forks (v2)

Stand: 2026-11-30. Ausgangsbasis: Upstream `@3d-dice/dice-box` 1.1.4 (letzter Commit 2024-10-21).

## Ziele

1. Eigenständiges npm-Paket mit aktuellen Abhängigkeiten.
2. Mehrspieler: Alle Spieler sehen exakt denselben Wurf, auch wenn schon Würfel auf dem Brett liegen und auch wenn Spieler später dazukommen.
3. Mobile: Schärfe, Performance, Drehen, Hintergrund-Tabs.
4. Alle gefundenen Bugs beheben.

## Entscheidungen

| Thema | Entscheidung | Begründung |
|---|---|---|
| Babylon | 5.57 → **9.38** | Babylon zeichnet nur. Die Physik lief nie über das Babylon-Ammo-Plugin, sondern direkt im eigenen Worker. |
| Vite | 4 → **8.4** | Rolldown-Build, eigene kleine Plugins statt rollup-copy/delete |
| Physik-Engine | **Ammo bleibt** | Durch Aufnahme und Abspielen ist der Determinismus der Engine egal. Havok wäre nur noch eine Performance-Option. Die Vorab-Simulation braucht schon jetzt nur rund 15 ms für 10 Würfel. |
| Synchronisation | **Aufnahme statt Startwert** | Wer würfelt, simuliert den Wurf vorab mit festem Zeitschritt. Alle (auch er selbst) spielen die Aufnahme ab. |
| Brettzustand | **Momentaufnahme** (`getSnapshot` / `loadSnapshot`) | Für Spieler, die später dazukommen |
| Reihenfolge | **Eine Warteschlange** für alle Brett-Operationen | `roll`, `add`, `reroll`, `remove`, `clear`, `playRecording`, `applyOperation`, `loadSnapshot` |
| Paketname | `@robinkirch/dice-box` 2.0.0 | In `package.json` änderbar |

## Erledigt

### Determinismus und Mehrspieler
- [x] Seed-PRNG (mulberry32) statt `Math.random()` in der Physik
- [x] Fester Zeitschritt 1/90 s, ganzer Wurf vorab simuliert. Kein Zeitverlust und keine Zeitlupe bei niedriger Bildrate.
- [x] Ruhe-Erkennung und Timeout pro Physik-Schritt statt pro Frame
- [x] Startzeitpunkt der Würfel aus dem Index berechnet statt per `setTimeout`
- [x] Option `arenaAspect` für eine feste Box. Die Kamera passt sich an, damit die Box immer ganz sichtbar ist (z.B. Querformat-Box auf Hochformat-Handy).
- [x] Würfelwerte im Physik-Worker berechnet: Ray gegen die Collider-Dreiecke, getestet gegen Babylons `pickWithRay` in 2100 Lagen
- [x] Aufnahmeformat v1, Operationen (`recording`, `remove`, `clear`), `baseRevision`, Erkennung doppelter Zustellung über Operations-IDs, `onDesync`
- [x] Kompaktes Transportformat: Int16-Quantisierung, die Endlage bleibt exakt. Etwa 0,85 kB pro Würfel und Sekunde Bewegung.
- [x] Abgelegte Würfel bleiben als statische Körper in der Physik aller Clients (lokal, entfernt, aus der Momentaufnahme)

### Bugs aus dem Original
- [x] Speicherleck: `new Ammo.btVector3()` pro Kontakt und Frame
- [x] Speicherleck: `btTransform`, `btQuaternion` und `ConstructionInfo` wurden nie zerstört, entfernte Körper und Box-Teile auch nicht (Test: Heap nach 200 Würfen unverändert)
- [x] Flut von Kollisionsmeldungen → Schwelle `collisionThreshold` plus Abklingzeit pro Paar. Die Meldungen kommen jetzt synchron zur Animation auf allen Clients.
- [x] `updateConfig`: Das Ergebnis von `computeStartingHeight` wurde verworfen
- [x] `computeThrowForce` las das nicht existierende `defaultOptions.scale`
- [x] `removeDie` entfernte nur ruhende Körper
- [x] `removeBoxFromWorld` leerte `boxParts` nicht
- [x] `forEach(async …)` in `#makeRoll` (Reihenfolge, fehlende Würfel)
- [x] Ein erweitertes Theme wurde ohne `await` geladen
- [x] `roll()` und `add()` griffen auf ein noch nicht geladenes Theme zu
- [x] `show()` hängte bei jedem Aufruf einen neuen Resize-Listener an
- [x] Die Prüfung auf die alte Konstruktor-API war wirkungslos
- [x] Gleiche Canvas-ID bei mehreren Instanzen
- [x] `Random.range` war verzerrt → Rejection Sampling
- [x] `createUUID` brach im Worker
- [x] d100: Standardkonvention, 00 + 0 = 100
- [x] `getThemeConfig`: Absturz, wenn ein erweitertes Theme nicht lädt
- [x] **Würfel froren auf einer Kante ein**, wenn sie kurz stillstanden → ruhend nur noch, wenn sie flach liegen oder sich an Würfel oder Wand anlehnen (Regressionstest vorhanden)
- [x] W10 und W12 schaukeln minimal weiter und liefen deshalb immer in den 5-s-Timeout → zusätzliche Regel „1/3 s ruhig“
- [x] Vom Nutzer vergebene `rollId`s konnten mit dem automatischen Zähler kollidieren
- [x] Container-Nodes hingen an der „zuletzt erzeugten Szene“ (falsch bei mehreren Instanzen), und das Box-Material wurde nie freigegeben

### Durch das Update aufgefallen
- [x] Babylon 9 macht für Meshes **ohne Material** nur noch Bounding-Box-Picking. Der alte Raycast hätte für jeden Würfel 0 geliefert. Gelöst, weil die Werte jetzt in der Physik berechnet werden.
- [x] Babylon 9 lädt Shader per dynamischem Import, das bricht in Inline-Workern (Blob-URL) → Worker-Bundles mit `inlineDynamicImports`
- [x] `SerializationHelper` ist umgezogen (`decorators.serialization`)
- [x] Der kopierte `.babylon`-Loader (interne APIs) wurde entfernt, Meshes werden direkt mit `Mesh.Parse` geladen
- [x] Babylon ist im Main-Thread-Bundle extern, die App bündelt es also nur einmal. Die Worker bleiben eigenständig.

### Sicherheit (zweite Runde)
- [x] `npm audit`: Library 0 Lücken. Das React-Demo hatte 15 (11 hoch, alle in Dev-Tools: Vite 5, Rollup, PostCSS) → React 19, Vite 8, plugin-react 6, ESLint 9.39 (ESLint 10 wird von `eslint-plugin-react` noch nicht unterstützt) → 0 Lücken
- [x] Prüfung aller Daten von anderen Spielern (`src/helpers/validate.js`): Whitelist der Felder, Typen, Grenzen (300 Würfel, 60 s Frames pro Würfel, 10.000 Kollisionen), nur endliche Zahlen, sichere Theme-/Mesh-Namen (vorher Path Traversal in Fetch-URLs möglich), keine `__proto__`-IDs (vorher Prototyp-Manipulation der Ergebnis-Tabelle), Querverweise geprüft, Dauer neu berechnet (vorher ließ sich die Warteschlange mit `frameRate: 0` oder riesiger `duration` blockieren). Ungültige Daten werden abgelehnt, bevor sich am Brett etwas ändert.
- [x] Mehrere Farben pro Wurf getestet (E2E), inklusive heller Farben mit dunklen Zahlen

### Mobile
- [x] Rendern in Display-Pixeln (`devicePixelRatio`, standardmäßig auf 2 begrenzt)
- [x] Standard-CSS mit `:where()` (Spezifität 0). Ohne CSS-Größe wäre der Canvas bei jedem Resize gewachsen.
- [x] `ResizeObserver` plus `window.resize` für DPR-Wechsel. Getestet: Drehen und Hochformat.
- [x] Schattenkarte 1024 auf Touch-Geräten, `preserveDrawingBuffer` standardmäßig aus
- [x] Hintergrund-Tab: kein Abspielen bei `document.hidden`, Abbruch bei `visibilitychange`, Sicherheits-Timer. Die Warteschlange hängt nie.
- [x] Render-Schleife nur während einer Animation, Neuzeichnen nach Verlust des WebGL-Kontexts

### Paket
- [x] Kein interaktiver `postinstall` mehr → `npx dice-box-assets [ziel]`
- [x] `copy-dir`, `node-abort-controller` und `@babylonjs/loaders` entfernt
- [x] `exports`, `types` (`index.d.ts`), `engines`, `bin`
- [x] `destroy()` (wichtig für React StrictMode), `idle()`, `revision`
- [x] Playground (`npm run dev`) mit Roller, Spiegel und Nachzügler
- [x] Tests: `npm test` (Node) und `npm run test:e2e` (Chrome, Desktop und iPhone-Viewport)
- [x] Tarball in einem frischen Projekt installiert, gebaut und im Browser ausgeführt (offscreen und onscreen)
- [x] React-Demo auf das neue Paket umgestellt

## Architektur

```
WorldFacade (Main-Thread)
  ├─ opQueue ─ alle Brett-Operationen nacheinander
  ├─ Physik-Worker (physics.worker.js → physicsCore.js, Ammo)
  │     simulate → Aufnahme, place, remove, clear, setArena, updateConfig
  └─ Renderer (Renderer.js, onscreen oder im renderer.worker.js über RendererProxy, NullRenderer ohne WebGL)
        play(aufnahme) → dieSettled / collision, place, remove, clear, resize, setArena
```

Ablauf eines Wurfs: Notation parsen → Themes laden → `simulate` → Aufnahme → `onRollRecorded` und `onOperation` → im Brett eintragen (die Momentaufnahme enthält ihn sofort) → abspielen → `onDieComplete` pro Würfel → `onRollComplete`.

## Offen / bewusst nicht gemacht

- **Gleichzeitige Würfe zweier Clients:** Ohne Server, der die Reihenfolge festlegt, können die Bretter auseinanderlaufen. Erkennung über `onDesync`. Empfehlung: Operationen über einen Server mit fester Reihenfolge verteilen.
- **Echte Geräte:** Getestet wurde nur mit iPhone-Emulation in Chrome. Safari auf iOS (OffscreenCanvas mit WebGL erst ab 17) sollte auf einem echten Gerät geprüft werden.
- Nur das mitgelieferte `default`-Theme wurde getestet. Themes aus `3d-dice/dice-themes` sollten funktionieren, sind aber ungeprüft.
- Havok als alternative Engine, Schutz vor Schummeln (Server legt das Ergebnis fest), Umstieg der Mesh-Dateien auf glTF
- `remove(…, { hide })` ist wie im Original nicht implementiert
- Die Würfel rollen mit den Original-Dämpfungswerten mehrere Sekunden (`linearDamping` und `angularDamping` sind einstellbar). Diagnose mit `node test/settle-stats.mjs`.
