# World clock, calendar and weather ownership

Agora research packet agora-0519.29, checked 2026-12-16. The authoritative design remains [TIME_CONTRACT.md](../../src/systems/time/TIME_CONTRACT.md).

## Current ownership

| Surface | Authority and live role | Verdict |
| --- | --- | --- |
| Journey clock | GameState.gameTime is a UTC Date. state/appState.ts initializes a new journey and materializes the saved time as a Date at load. state/reducers/worldReducer.ts ADVANCE_TIME writes the running clock, expires timed effects, and advances daily systems. hooks/app/useAppPhaseClock.ts dispatches eligible 1-second ticks and pauses over Atlas and blocking UI; actions commit their own durations through the reducer. | Authoritative state, not a calendar service. Keep the reducer as writer. |
| Calendar | utils/core/timeUtils.ts derives UTC day number, season, day part and formatted time. systems/time/CalendarSystem.ts supplies month names, holidays and moon phases. components/ui/TimeWidget.tsx and systems/planar/PortalSystem.ts use those outputs. | Pure projections, not second clocks. Calendar presentation and portal conditions intentionally share the same date. |
| Seasonal mechanics | systems/time/seasonContract.ts owns the modifier matrix. MapPane, route planning and WorldForge ground travel use it. SeasonalSystem.ts projects its older foraging shape from the same table; this audit found no production import of that adapter outside its own file. | Keep one modifier table. Audit any runtime foraging route and retire unused compatibility exports only with their callers verified. |
| Weather state | In worldReducer ADVANCE_TIME, crossing UTC day boundaries advances environment state through systems/environment/WeatherSystem.ts. Inputs are current environment, biome, time-of-day, and deterministic seeded RNG from world seed/date/previous conditions. Weather does not own current date or a second season counter; its update signature does not take a season. | Keep weather state independent. Any seasonal influence must be a deliberate input from the canonical date, not another calendar or a claim that seasons already affect weather. |
| WorldForge and residents | systems/worldforge/chronicle/worldChronicle.ts materializes seed-keyed generated history, not a living real-time clock. systems/worldforge/roster/gameClock.ts derives fractional UTC hours to animate actual resident schedules. systems/economy/businessAttendance.ts derives working hours from the building and town life; scheduled service is distinct from a keeper being physically present. | The schedule and prehistory are distinct consumers, not clock writers. |
| Real-time and journal | services/saveLoad/playSession.ts intentionally measures real-world play/activity with Date.now(). WorldHistoryService.ts explicitly combines a game-day timestamp with separate real-time metadata. appState.ts MOVE_TO_LOCATION and logReducer.ts discovery use an arrival-time view only to stamp the entry, not to write the game's clock. | Don't feed wall-clock metadata back into the in-world date. Preserve the two clocks' meanings. |

Short-rest day bookkeeping and town simulation's last processed day are cursors used to prevent repeated work, not second estimates of current time. Advancing long periods still runs the existing daily event pipeline; it is not the same as passive real time accumulating while paused.

## Verified finding

The ADVANCE_TIME reducer used the host-local getSeconds/setSeconds pair, contrary to the UTC contract. In the actual reducer under TZ=Europe/Amsterdam, advancing one second at 2026-10-25 00:59:59Z advanced 3,601 seconds. Starting at 01:00:00Z instead moved backward 3,599 seconds. These are forward-calendar fixtures, not a claim that ordinary Year 351 Dutch saves cross a modern DST transition.

Switched to UTC seconds only; no order, time-speed, storage, branch, or environment change. The fall-back tests fail before the change, then all 66 focused tests pass under Europe/Amsterdam for the clock boundary, reducer, core time utilities, and season contract. Test command: set TZ=Europe/Amsterdam in the host environment and run:

```text
node node_modules/vitest/vitest.mjs run src/state/reducers/__tests__/worldReducer.timeBoundary.test.ts src/state/reducers/__tests__/worldReducer.test.ts src/systems/time/__tests__/seasonContract.test.ts src/utils/core/__tests__/timeUtils.test.ts --maxWorkers=1
```

## Next independent checks

1. The retired useGameActions location-discovery callback still formats a host-local time-only string, but the live action registry only destructures it; legacy movement entries are no-ops. Do not revive that path. Current admitted 3D discovery and public-room producers already send a complete in-world ISO date. Add an exact payload regression to the living 3D discovery hook before removing the unused action-context plumbing. Keep historical clock-only entries untouched.
2. Trace the real foraging action to confirm if seasonal scarcity and yield are applied exactly once. No direct production consumer of the compatibility adapter was found; that does not prove that the action lacks season handling.
3. Before changing weather policy or merging modules, prove that the same world seed/cell and UTC day reach the same weather after one multi-day advance versus equivalent day steps. Current reducer tests protect basic weather evolution but are not a complete native save/reload proof.

