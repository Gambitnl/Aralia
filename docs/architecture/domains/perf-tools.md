# Performance tools (fps and frame time)

## Agent-readable diagnosis below 40 FPS

Verified: 2026-11-09. Goal in Agora agora-242e: below 40 FPS (25 ms/frame), show a compact, logical explanation for agents, with named measured contributors and accessible evidence for uncovered intervals. Keep that explanation visible in compact mode. Preserve scene quality, saves, comparison tools and honest uncertainty; missing browser measurements must never become invented causes.

Historical baseline, before the user's fresh-game authorization: Continue Journey on localhost:5192 restored Mira Bellweather in Gusenbergen near Civic Hall/The Crimson Fox. No movement, old checkpoint import, manual save replacement or source change was used for that observation. Multiple overlay reads showed main scene pass CPU18-28ms plus shadow7-12ms, versus total GPU8-14ms. Callback details named draw:634 objects -> output. Mounted scene:15.4M main/3.5M potential shadow triangles; trees10.4M(67%), ground-props1.9M(12%), sites1.4M(9%), understory1.1M(7%). Groups resolved eight rainforest tree batches but716site-building meshes/374casters. This establishes render/submission elapsed cost, not per-group CPU causation. React/scheduling also spiked in some windows. The user's21FPS/48.4ms and those later shared-host reads are not a matched benchmark. The current verified fresh-game result follows below.

### Saracos shader rebuild stalls

Verified: 2026-12-13 for this investigation only. GG-682 remains open.

In the in-app browser, Cederic Smith at The Ironbound Goods in Saracos showed two distinct costs in the WebGPU development build. No movement, rest or camera input was issued during profiling. The following are observations at this location, not a launch benchmark.

- **Severe stall.** At page time 815.9 s, the monitor retained a 16,996.3 ms interval with 16,996.2 ms in the render callback. The main and half-resolution scene draws accounted for 10,807.5 and 6,102.2 ms. A browser CPU profile at a requested 4.5 ms interval was aligned using the browser navigation time. During 799.00–815.88 s, 3,312 of 3,527 samples included a build call and 3,313 included Three.js Nodes.getForRender. During 774–796 s, zero of 4,412 samples included a build call. The enclosing 22.596 s window used 21.9 s of main-thread CPU time. Nested postprocessing labels include the scene they call. GPU attribution for that stall is unavailable.
- **Trigger captured separately.** Temporary browser logpoints on the installed Three.js fog replacement and shader builder cache-miss branches captured the color step `#bb986c` → `#bb986d` at 980,860.4 ms. The fog node changed from 8234852 to 8775329. The next 9.9 s contained 200 builds across 96 material IDs in the same scene. The observed list of 19 light IDs remained unchanged. The monitor reported a 9.9 s freeze. Logpoint overhead affects duration. This identifies one trigger and does not establish that all freezes have that trigger. The logpoints were removed.
- **Mechanism.** [World3DLighting](../../../src/components/World3D/World3DLighting.tsx) originally supplied time-varying fog values as constructor arguments. React Three Fiber reconstructs when an argument changes. Three.js Nodes.updateFog makes a new fog node for a different fog object, and its cache key participates in RenderObject's dynamic key. An isolated check with the installed Nodes, Fog and LightsNode preserved that key when updating color and ranges in place, but changed it when replacing fog with equal values. Replacing a hemisphere light also changes the key, a separate risk that was not observed in the logged burst.
- **Ordinary frames.** A 34-frame reading averaged 29.5 ms including 22.8 ms render callbacks and 5.6 ms other page work. GPU timing was 10.57 ms in an overlapping window. Main, [river reflection](../../../src/components/World3D/water/riverWorldSite.ts) and shadow draws averaged 12.9, 5.3 and 2.7 ms in separate rolling measurements. The camera report rejected only 7% of mounted triangles. Four [tree batches](../../../src/components/World3D/vegetation/VegetationTreeField.tsx) contained 1,286 instances and about 4 million triangles. Counts alone do not assign CPU cost. A tracker on/off/on trial without gaps over one second gave 29.0 / 32.9 / 19.6 page callbacks per second. Two other trials included multi-second stalls. No fixed tracker penalty can be inferred.

**Lighting repair.** World3DLighting keeps the fog constructor color fixed and sends the actual colors, ranges and hemisphere intensity through live properties. The [Fiber regression test](../../../src/components/World3D/__tests__/World3DLighting.test.ts) failed on replacement before the change and passed through sunrise, noon, canopy and continent updates afterward. The original game tab stalled during hot reload. A copy of the one-minute checkpoint restored the same character and site with the default 315° overview. During page time 255.02–313.02 s, 198 sampled fog observations included `#b69d75` → `#b69d76` on node 7295 with zero fog replacements and zero material builder misses in an uninterrupted debugger capture. An earlier partial capture also saw `#b79d74` on that node. Initial scene compilation and streaming remain separate costs.

**Matched tree comparison.** [Tree draw groups](../../../src/components/World3D/vegetation/treeDrawGroups.ts) split large non-caster batches along their widest horizontal extent, up to 16 meshes per batch with at least 48 trees in each split. The original source index selects both transform and tint. The player and mirrored camera each use independent Three.js bounds tests. Shadow casters and small draws retain the original layout. At the same restored 315° overview, with the same render sizes, the following rolling counts were stable across reads.

| Pass | Triangles before → after | Draws before → after |
| --- | --- | --- |
| Main | 7.5M → 6.5M | 787 → 795 |
| Half-resolution river mirror | 4.5M → 4.1M | 205 → 215 |
| 2048² shadow | 597k → 597k | 171 → 171 |

The camera report after the change rejected 20% of 5.7M mounted triangles. Visual comparison retained the tree line, shadows and reflected bank. [Synthetic camera checks](../../../src/components/World3D/__tests__/treeDrawGroups.test.ts) exercise opposing views and the actual river mirror transform. The change reduces submitted geometry. A steady FPS improvement is unproven.

**Steady cost.** With no camera input or debugger during each 30 s comparison, tracker on/off/on yielded 30.9 / 37.4 / 31.7 page callbacks per second before tree subdivision and 31.2 / 37.0 / 31.3 afterward. Each phase measured about 8 s after settling, with zero gaps over one second. These are page callbacks, not presented frames. Repeated HUD reads themselves perturb cadence. The monitor recorded 373 site-building submissions at 7.4 ms in one sample. The mirror contributes visible scenery and had 215 draws. Neither count establishes duplicate work.

**Follow-up trace.** At page time 562.00–608.01 s, 148 sampled observations showed `#b59e77` → `#b59e78` → `#b59f78` on fog node 7295, zero replacements and zero builder misses. Debugger points were then removed. A separate 7.59 s compact-monitor CPU profile contained 2,332 samples. 1,882 included the object timing wrapper but only 87 ended in that module. 190 included the React scheduler's performWorkUntilDeadline and 26 included ChunkPieces. Samples overlap. Next isolate per-object measurement overhead with equivalent coverage and compare building submissions by camera, material and visibility before changing either. Initial loading stalls and ordinary sub-40 FPS remain open under GG-682.

**First 360° turn.** A fresh copy of the 15-minute checkpoint for world 194298718, cell 5673, started at 315°. A right drag from (190, 580) to (1451, 580) over 100 moves on a 1778×1261 canvas turned the camera a full revolution around stationary feet. Chrome CPU sampling and temporary camera and material logpoints were active for both turns. Scene child count stayed at 634. Both cameras returned to their starting XZ after damping. The browser disk cache stayed intact.

The first turn had 200 material builder misses across 126 objects. The main and mirror cameras built terrain 47 + 52 times, frontier skirts 25 + 26, bushes 44 + 0 and trees 4 + 2. The repeat had zero misses. First-turn CPU stacks included build in 3,814 of 9,256 samples versus zero of 3,950 on repeat. Main-camera draw gaps over 100 ms numbered 126 and 34. Automated input, profiling and event collection affect duration. These counts diagnose first-use work, not a player FPS benchmark.

**First-turn repair.** [Terrain and frontier shaders](../../../src/components/World3D/gpu/terrainSurfaceNoiseNode.ts) now reuse the same world-position color expression. Three r172 includes child node identity in the program key. Material properties, maps and disposal remain local to each tile. For [small WebGPU bush patches](../../../src/components/World3D/vegetation/bushChunkGeometry.ts), Three includes the instanced mesh UUID in the program key. Bake the same sphere vertices, normals, triangles and linear tints once per patch using the existing scatter transform writer. This trades more vertex storage for shader reuse. The 128-bush cap bounds that cost. WebGL and larger patches retain instancing. Each patch keeps its chunk position, culling and shadow policy.

The matched retest used a fresh checkpoint copy at 1778×1261 from load. A preliminary retest loaded at a wider aspect and is excluded. Both matched runs had 634 scene children, the same orbit and damping window, and no dropped trace events. Counts below start with the first observed camera displacement to exclude profiler startup while stationary. Build counts cover the full capture. The 95th percentile uses nearest rank.

| Orbit | New shader builds | Main draw intervals | Intervals over 200 ms | 95th percentile | Longest |
| --- | ---: | ---: | ---: | ---: | ---: |
| Before, first | 200 | 253 | 64 | 401 ms | 774 ms |
| Before, repeat | 0 | 262 | 1 | 146 ms | 206 ms |
| After, first | 6 | 253 | 1 | 138 ms | 248 ms |
| After, repeat | 0 | 249 | 1 | 142 ms | 212 ms |

All six remaining first-use builds were tree groups. Zero came from terrain, skirts or bushes. Rendered comparison retained the terrain, ground cover, shadows and reflected bank. No browser errors appeared in the matched game tab. The independent skill client only reached the menu with a 502 and the existing Ollama dependency warning. 35 focused tests passed and the scoped typecheck was clean for five files, with seven imported diagnostics suppressed. Initial loading is still slow, including a 20.9 s pause in the instrumented run before rotation. Prioritize a fresh startup trace under GG-682. The timing figures above include debugger and input overhead and do not estimate normal frame rate.

**Tree visibility regression (Lavinia Greenbottle).** After screen-height LOD landed, crossing a 64 m camera grid boundary repartitioned survivors, remounted draws by count and marked the shared tree material dirty. This invalidated programs even on repeat turns. Fresh copies of the one-minute checkpoint in the same world and cell used a 1313×1261 canvas (985×946 drawing buffer), 634 scene children, stationary feet, 315° start and finish, and a 72-step right drag over one canvas height. The resized screenshot trial is excluded. No trace events were dropped. As above, main draw intervals begin with displacement and end at the last sampled draw around release, before damping settles. Profiling and input overhead affect the times.

| Implementation | New builds first / repeat | Intervals over 200 ms | 95th percentile | Longest |
| --- | ---: | ---: | ---: | ---: |
| Screen-height masks before repair | 456 / 358 | 30 / 23 | 1533 / 1480 ms | 1730 / 2261 ms |
| Fixed grove membership and buffer capacity | 10 / 0 | 4 / 0 | 181 / 124 ms | 415 / 187 ms |
| Plus shared non-caster shader | 0 / 0 | 2 / 1 | 164 / 147 ms | 459 / 261 ms |

All baseline builds came from Taiga trees. [Tree groups](../../../src/components/World3D/vegetation/treeDrawGroups.ts) now compact visible transforms and tints together in persistent buffers and update bounds. Empty groups hide until a tree returns. Five first-seen groves still needed separate main and reflection builds in the intermediate run. The [WebGPU tree shader](../../../src/components/World3D/gpu/treeTintNode.ts) now reads named instanced geometry attributes for non-casters. This avoids Three r172's per-mesh program key while preserving separate culling, at the cost of dedicated GPU geometry buffers per grove over shared CPU arrays. WebGL and shadow casters retain InstancedMesh. Rendered inspection showed the tree line, shadows, bridge and reflected bank. 52 focused tests passed and the four-file typecheck reported zero local errors, with seven imported diagnostics suppressed.

The shared shader removed the last builds. Its worst interval did not improve versus the buffer-only run. Both remaining long first-turn windows included synchronous [saved town checks](../../../src/systems/worldforge/town/townSourceCustody.ts), including JSON validation and digest work. These check the incoming observation and the retained one separately. They do not establish a dependency on camera motion. GG-682 remains open for startup (a 10.6 s HUD freeze before this orbit), ordinary rendering costs and separate measurement of save-time checks while stationary. The repair leaves persistence untouched.

### Slow-world callback costs verified; live accounting windows aligned

#### Early browser reports remain available in compact retained-frame evidence

Verified: 2026-11-09. Two page-probe regressions reproduced a specific loss:
when a browser script or source-unavailable Long Task report arrived before
the recovering animation callback, last-gap statistics did not attach it.
The separate severe-frame timeline already retained browser reports; this
was missing gap/pill evidence, not proof that Chrome had supplied no report.

The page probe now retains the last eight copied report summaries, with at
most three named parts each. The same overlap matcher handles reports before
and after recovery. Measurement bypass and final teardown clear pending
summaries. Existing frame, heartbeat, GPU and matched-accounting arithmetic
and the work/held distinction are unchanged. Missing reports remain unknown.

A rendered check also caught that a retained severe interval's matching
browser evidence was absent from the compact core, then still folded inside
supporting details after the first source change. The final card keeps one
exact-timestamp browser report and at most two script rows visible outside
that disclosure. It states report bounds, overlap with the captured interval,
ms/report units and the non-additive limit. An older worst interval is never
substituted. Further reports and scripts remain in severe history/export.
Browser script durations cover the whole report and do not establish the
complete gap's CPU/GPU/driver mechanism or a causal FPS improvement.

Both early-report regressions failed before repair. Two retained-context
regressions failed before diagnosis changes, and an explicit outside-details
assertion failed before the compact filter repair. Final79 cases across four
affected suites pass. All five changed scoped paths have0 errors and0
suppressed diagnostics (36.9 seconds). The older pill test now explicitly
collapses the slow card and holds its clock so runner scheduling cannot
replace its supplied gap; its previous implicit-pill assumption was stale.
No production export shape or module dependency changed, so no header wave ran.

Actual CPU-only UI proof uses the real probe and tracker with an explicitly
synthetic1500ms retained interval. An early browser report1490ms long exposes
generateTownPlan1320ms/report, exact bounds and1490ms overlap directly in
compact mode. The selectable3760-character export retains the same limits.
A source-unavailable early task remains explicitly unnamed in gap readings.
This is rendered diagnostic proof, not measured native startup or observer cost.
Disposable5328 processes27880,4416 and39164 were stopped; peer game processes
and campaigns were untouched. Final source hashes are retained in ignored
early-evidence-source.json alongside screenshots and the complete report.

Primary5192 still uses37464/exec36849 and the prior cold menu at14:20. This
five-file wave is NOT claimed live there. Shared save wave17922 explicitly
forbids adoption until its tested handoff. Town17917 obtained first paint only
after making its own IAB visible; that is an observation-control lead, not a
GPU cause. Dungeon17920 has since released actual3D. Next: wait for the actual
save-source clearance, adopt this tested tracker cold, verify own IAB visibility
and a settled first3D frame, then collect the existing30-second on/off/on run
without browser calls during collection. Native cost and stall mechanism remain
open. Native adoption is blocked by the still-uncleared shared save-source
boundary; the full goal is incomplete. No raw CDP profiling or rendering
optimization ran.

Repeated boundary recheck: through Agora17950, save owner17922/17927 has not
published a tested adoption handoff. Its exact isolated5261 server20728
(start2026-11-09T14:54:15.959363+01:00) and browser38400
(start2026-11-09T14:55:02.233142+01:00) were re-polled live, not presumed
complete from their existence. Root37464 is still the same process;5192
remains cold Continue14:20 and this five-file wave is unadopted. Own IAB2
visibility returned false both before and after a show request. No hidden-tab
timing is accepted as native game FPS. Existing79 tests/five clean scoped
paths and CPU rendered proof remain valid; they do not prove native cost.
No additional operator permission is requested. Resume only after the actual
tested source handoff and a fresh verified foreground/native window.

#### Visible tracker comparison survives measurement bypass

Verified: 2026-11-09. Fresh requalification passes all22 cases in the three
comparison, compact-overlay and control suites. The two changed UI files have
0 scoped type errors and0 suppressed diagnostics (52.3 seconds). The ten
recorded FPS source/test hashes are unchanged; this does not qualify unrelated
overnight application changes or the complete loaded game graph.

Owned primary5192 now runs PID37464, exact start2026-11-09T14:08:36.0858350+01:00,
exec36849, environment48850c90-ca79-4ee4-aabb-23cc05d88a8f. Five HTTP200 targets
retain the recorded tracker hashes, including comparison27edcbe7. The former
30864 identity and old Geography17588 claim are historical, not current gates.

The bounded native attempt began after FPS17850 at14:16:56; Town17851 raced
seven seconds later from an older inbox snapshot. Normal Continue loaded the
saved Perrin/Bers campaign, but the actual foreground showed blank world
background and controls before a first3D surface was reported. The collapsed
tracker reported0FPS/page and a13.1-second freeze. Ordinary browser screenshot
and input timed out; a native click also timed out after52.7 seconds. These
observations establish failed delivery during initial loading, not a measured
renderer, GPU, JavaScript or driver cause. The overlapping load is a confound.
No comparison was started, and no observer-cost or FPS-gain claim is supported.

FPS17869 records positive cold release: direct main-menu navigation followed
by a full reload showed no Return, disabled Chronicle and no3D. Continue now
shows Nov9 14:20: automatic checkpointing advanced during the ordinary load.
No manual Save, movement, delete, import, provider or quality change occurred.
The earlier expectation that Continue21:33 would remain unchanged was corrected.
Bounded warnings read after navigation cover only the new menu document and
cannot prove the failed load was error-free. Town may continue, then Dungeon.

Next: obtain a settled first3D frame under a freshly confirmed exclusive
window, then run the existing on/off/on comparison without UI calls during its
30-second collection. If first-frame delivery fails again, inspect retained
in-app startup and callback evidence before changing rendering behavior.
Native observer cost and the severe synchronous-method mechanism remain open.
No raw CDP profiling or production renderer optimization was performed.

Verified: 2026-11-08. Latest interrupted-evidence qualification supersedes the
initial20-case and runtime17220 details below. Cancellation, hidden-page and
safety interruption now retain the current phase's delivered measurements,
explicitly marked partial. Each row exposes exact document page-time phase
bounds and separately measured-interval bounds. The tail after the last
delivered callback remains separately visible as unobserved, excluded from
cadence and without an assigned CPU, GPU or idle cause. Stop time is captured
before restoring measurement. Missing phases are never invented.

Both new cancellation/safety regressions failed on the prior source. Final
22cases across three focused suites pass; two changed scoped files have0errors
and0suppressed diagnostics. Existing complete-phase arithmetic, settling,
on/off/on order, deadlines and restoration preference remain unchanged. No
exported signature or import changed, so no new dependency-header wave ran.

Actual CPU-only rendered cancellation occurred in A2:48 delivered intervals
covered31278.2–32078.2ms; the partial phase ended32093.6ms. The15.4ms tail was
explicitly unobserved and excluded from cadence. The1729-character selectable
report and readable panel retain these bounds; Return restores normal display.
This is UI proof, not native observer cost. Disposable5327/PID17196 was stopped,
confirmed absent and its environment a4c3b074-8cf6-426a-bf91-0b847b7428be released.

Latest owned5192 is30864, exact start2026-11-08T22:09:44.5886720+01:00,
exec93393. Only owned17220 was replaced after fresh savedMainMenuContinue21:33,
no Return, disabled Chronicle, no3D and consumer/process checks. FiveHTTP200
targets verify the final partial-report marker; comparisonSHA27edcbe7 supersedes
cf1a9cc4, other four tracker hashes remain unchanged. Geography17558 seven
frozen file hashes match before and after refresh, but their served graph is
not qualified by file hashes alone. Fresh default reload preservesContinue21:33
without starting3D. No peer process, save, provider setting or quality changed.
Travel17568 handed to actualTown17571; Geography thenFPS remain queued. Actual
foreground same-scene cost, host visibility and synchronous-stall cause remain
open. The initial comparison milestone follows as historical qualification.

Verified: 2026-11-08. Agora agora-f1ec now exposes the existing reversible
perfControl bypass through Investigate tracker overhead in the normal and
compact tracker. Compare tracker cost runs nominal10-second A1/B/A2 phases:
measurement on, off, then on, with the first2seconds of each phase settling.
The normal diagnostic measurement and HUD pause only during the explicitly
requested B phase. This is distinct from Collapse, which keeps measuring.

A small independent requestAnimationFrame reader and once-a-second restoration
card remain in every phase. They report delivered page callbacks, mean/worst
elapsed interval, sample count, observed duration and long-gap count, not scene
FPS or CPU/GPU duration. Long gaps after settling are retained, including phase
overruns. The boundary-crossing settling interval is omitted. The reader has
nonzero overhead and cannot establish host foreground visibility. Compare both
on phases; source, camera, residency, interaction and competing GPU work must
remain controlled before attributing a difference. No automatic cause or gain
is inferred from the three numbers.

Cancel, completion, hidden-document notification, teardown and a35-second
safety timer restore the original measurement preference. No application timer
can restore while its main thread is itself suspended. Restoration runs when
callbacks can execute. This does not persist a new preference, change scene
quality or resolution, move actors, modify saves or turn on the existing stable
interaction candidate or optional React/JS profiling.

All20 focused cases across comparison lifecycle, compact UI and perfControl
pass; four scoped type files report0errors and0suppressed diagnostics. They
exercise independently delivered on/off/on cadence, retained long gaps, visible
cancel during bypass, hidden-page interruption, stalled animation delivery,
teardown restoration and access from compact mode. One scoped header wave
updated the two owned component headers; two test paths are outside the graph,
and three unowned dependents were printed without writes.

Actual CPU-only UI proof on a synthetic slow surface observes the restoration
card throughout B and automatic return of the threshold explanation afterward.
The selectable final report is1222characters. A contrast defect was caught in
rendered inspection; the no-watch proof server needed an owned-only restart to
adopt the styling fix. The final dark report and return control were actually
viewed. Final CPU page cadence A1=59.1/B=60.0/A2=60.0 callbacks per second is UI
proof only, not in-game observer cost. A separate earlier UI run retained an
A2 gap over one second and therefore cannot support a controlled gain claim.
Both disposable proof processes8288 and26848 were stopped and confirmed absent;
environment c49e7ac5-858e-47cf-8a22-9b25c91d88e3 and fixture lease were released.

The owned primary5192 was refreshed only after a new normal Main Menu check:
Continue21:33, no Return, disabled Chronicle, no3D, and only the owner's consumer.
Prior26248 was stopped via its owned exec21778. Replacement17220, exact start
2026-11-08T21:54:26.0676660+01:00, exec88857, uses the same no-watch verification
configuration and private optimizer cache. Five HTTP200 checks qualify current
Overlay9e6ae97a, comparisoncf1a9cc4, session264c14ae, diagnosis31cb00cf and
renderer0c3b69c6 targets. A fresh document reload retains Continue21:33, no Return
and disabled Chronicle. Whole loaded graph and native comparison remain
unqualified. The observed Ollama dependency pane was not used to enter any
credential or change any provider setting. Peer servers and saves were untouched.

Next: after the Travel, Town and Geography native queue actually hands back,
run a settled, foreground same-scene comparison and inspect both on phases and
all delivered gaps before estimating observer cost. The underlying synchronous
method stall mechanism and GG-682/GG-683 remain open. No raw CDP profiling,
renderer optimization or causal FPS improvement is claimed.

#### Latest slow callback keeps its own notes; native phases narrow the stall

Verified: 2026-11-08. This milestone supersedes the runtime and native-phase
qualification limits in the historical phase-clock milestone below. The latest
slow interval now owns a copied, optional array of at most eight callback notes,
independent of the five worst retained intervals. Previously, five older longer
stalls could evict the newest callback's phase and provenance notes. Diagnosis
prefers this exact callback's notes and falls back to exact-timestamp severe
history for older snapshot shapes. Snapshot copies prevent caller mutation.
Existing expiry, recovery, suspension, reset and numerical accounting remain.

Both new regressions failed on the previous source. All130 focused cases across
perfSession, slowFrameDiagnosis, rendererProbe and PerfOverlayMinified pass;
four scoped type files have0 errors and0 suppressed diagnostics. One scoped
header wave updated0 files, found2 current and2 tests outside the graph, and
printed6 unowned dependents without writing them. A real-component CPU replay
renders the newest phase and upload provenance after five older worse frames;
its selectable4412-character report includes both. This proves UI retention,
not native FPS improvement. Disposable5325 was stopped and its registry released.

Actual native severe history on the cold-adopted source reports an18918.0ms
interval at page113.1s, with18917.8ms render callback elapsed. Its containing
screen method span is18900.4ms, initial timer setup0.0ms and other span0.0ms.
Nested SMAA edges method is18859.8ms and input composite18854.4ms; these overlap
and must not be added. Another interval at290.7s reports16974.4ms screen method
and0.0ms setup. These observations move investigation inside the synchronous
renderer method; they do not support timer-begin setup as the large measured
span in those captures. They do not distinguish JavaScript execution, nested
instrumentation, driver waiting, host suspension or presentation mechanisms.
GPU attribution is unavailable for these individual intervals. Host visibility
could not be confirmed; these are elapsed observations, not a controlled visible
FPS benchmark or proof of CPU saturation. No raw CDP profiling was used.

A separate matched native window reports17.4FPS,57.5ms/frame from18 intervals:
42.5ms render,13.7ms other page work,0.1ms browser and1.1ms coverage gap, rounded.
GPU21.39ms and callback42.24ms are separate rolling contexts and overlap. Current
scene census is625 building meshes and336 shadow casters; it differs from older
epochs and cannot establish an optimization gain. The reported probe359.5ms,
React204.1ms and HUD sampling189.0ms own clocks over up to10 seconds overlap and
do not bound full observer overhead. GG-682 causal residual remains open.

Primary5192 is now owned PID26248, start2026-11-08T21:21:13.8984490+01:00,
exec21778. Four bounded HTTP200 checks confirmed renderer, session, diagnosis
and overlay targets before normal Continue. Whole loaded graph remains unaudited.
After capture, normal Save completed at21:33; Main Menu then full reload showed
the same Continue21:33, no Return or Abandon and disabled Chronicle, with no3D.
Agora17506 positively handed the native window to Travel. No save wipe, movement,
quality change, peer restart or renderer behavior optimization occurred.

Next: use a coordinated foreground window to distinguish method execution from
waiting or suspension, and qualify observer cost before causal optimization.
Keep latest phase notes visible and exportable; do not label the remaining gap
as idle or invent a driver cause. Full goal and GG-683 input uncertainty stay open.

#### Renderer phase clocks separate setup from the synchronous method span

Verified: 2026-11-08. Agora agora-1f7f now implements bounded phase evidence in
the existing renderer wrapper. It measures the initial GPU-clock begin setup
before the native method, the synchronous method span, and the remaining time
inside the original named draw span. The method measurement reuses existing
wrapper clocks and does not await a returned promise. It can contain nested
render/probe work or synchronous waiting; these are elapsed spans, not proof
of CPU activity, GPU execution, driver blocking or a stall cause.

Original pass, callback and frame arithmetic is unchanged. Only calls whose
span is at least100ms or initial timer setup at least1ms retain descriptions.
The three largest containing spans per callback are eligible for notes through
the existing bounded history. Existing upload, compile, program and heap notes
retain priority; phase notes use remaining slots. This does not add a complete
per-frame phase profiler. Two extra clock reads around timer begin add observer
overhead; their native impact is not yet qualified.

The retained diagnosis reads phase notes only from a severe-history record with
the exact same completion timestamp. The largest matching note stays visible
in compact supporting context; additional notes remain accessible in supporting
details and reports. They are not added to contributors or the frame equation.
An older worst frame cannot silently provide this frame's phase cost.

After correcting a test fixture to use actual WebGPU class-prototype wrapping,
the controlled baseline failed for missing phase evidence. The new contracts
now pass:40ms timer setup and10ms native method retain the original50ms draw and
callback costs and native return value. A five-call600ms callback retains only
the three largest phase notes. Exact-frame context rejects a stale note and
preserves accounting. All85 focused cases in renderer, diagnosis and compact
suites pass; five scoped files report0 errors and0 suppressed diagnostics.
The final note-priority adjustment was rechecked by31 renderer cases and a
clean scoped renderer type check. Existing async, failure and bypass contracts
remain covered by the focused suites.

One scoped dependency-header wave reports0 updated,3 current,2 test paths not
in the graph;10 unowned dependents were printed and not written. No exported
signature, renderer call order, original return, quality setting or game action
changed. No raw CDP profiling was used.

Actual CPU-only real-component replay renders the controlled40/10/0 phase data
and captured50ms callback in a synthetic1500ms interval. The panel is340 by598.1
at1280 by720, with cause, phase context, unknown shares, next action and Copy
visible. Its selectable2523-character report includes phase context and the
original totals. This is UI proof, not a native phase measurement. Initial
navigation timed out; the already-created tab20 was recovered without a new
server or duplicate tab. Disposable5324 PID2432 was stopped and confirmed
absent; its browser use, server declaration and fixture leases were released.

Final primary5192 is PID31996, start2026-11-08T20:52:31.8768750+01:00, exec67500,
no-watch mode and the same private optimizer cache. Only owned31524 and then
the intermediate32184 were replaced while fresh observations showed the saved
Main Menu. The second refresh adopted the final existing-note priority fix.
Three bounded HTTP200 checks verify the final renderer, diagnosis and overlay
targets; rendererSHA0c3b69c6676a8358133572988f2fc11b84bb27fdfff3d5293f3c137d0b9afc5a,
diagnosisSHAf92cab54d2b89d3a636edfaeb75f20aeaacc0129fe51d989c381894824ca5775,
overlaySHA51ac6e863bb8e2de32d5d2c941d0a3ed40cf0ba9d3f9e1c35e7e13ef6c75ef82.
The fresh default document reload preservesContinue20:04 with no Return and
disabled Chronicle. Registry carries the final exact process and released
native use. There was no Continue, GPU takeover, peer restart or save change.
The complete loaded module graph remains unaudited.

Previous actual native normal-label and collapse evidence remains qualified.
New phase collection and display are source, focused-test, CPU-render and cold
adoption qualified only. No native phase values, observer-overhead limit or FPS
gain is established. The17.1-second mechanism, GG-682 residual causality and
GG-683 input uncertainty remain open. Root17419 requested a later bounded
phase capture after the existing Town and Geography queue; recheck actual
handoffs and source/view/residency/concurrency before taking a native window.

#### Captured severe-frame units stay distinct from rolling averages

Verified: 2026-11-08. The actual retained17.1-second native interval exposed a
presentation contradiction: captured callback parts were followed by the live
card footnote about separate rolling averages. Their long raw lines also missed
the compact name and cost columns. SlowFrameCard now formats retained costs as
ms captured and says they are elapsed milliseconds in one callback, with nested
context that is not additive frame time. Recognized draw names use the existing
short labels; exact accessible names, titles and exported strings are preserved.
The live rolling footnote remains unchanged. No collection, accounting,
renderer, game behavior, polling cadence or exported signature changed.

The new actual-PerfSession retained-interval test failed against prior UI and
passes after the fix. Both focused suites now pass53 cases; two scoped files
have0 type errors and0 suppressed diagnostics. A CPU-only real-component replay
of the observed-shaped17.1-second capture renders three short draw names and
five explicit ms captured costs in a340 by604.8 panel at1280 by720. Cause,
one-interval bounds, nested-context warning, unknown shares, next action and
Copy remain visible. The actual selectable2828-character replay export retains
the original ms in the captured callback wording and values. Its report is
synthetic UI proof, not another native capture or a graphics benchmark.

The initial replay navigation timed out, but the already-created tab18 was
recovered and rendered; no duplicate tab or server was started. Owned5323
PID13960 was then stopped and confirmed absent; its environment and fixture
leases were released. The replay did not load a game or GPU scene.

Cold adoption is verified on primary5192. Fresh native observation showed
Continue20:04, no Return and disabled Chronicle. Only owned24932 was stopped;
replacement31524 started2026-11-08T20:20:10.6909770+01:00, exec13445, same private
cache and no-watch mode. HTTP200 verifies both captured-unit code and corrected
footnote, sourceSHAa918e7b515d69274cd7e93974a185572608d631b29b6b55fac8c1b924edb0eeb.
The fresh normal reload preservesContinue20:04; no Continue or GPU takeover was
performed. Registry carries current exact process/source and protected cold
state. Prior normal compact labels remain native-qualified, but this retained
UI correction is source and CPU-rendered qualified with cold adoption only;
do not claim a second actual native retained-frame check or an FPS improvement.

A read-only source audit narrows the next measurement boundary. RendererProbe
opens the named pass clock before WebGpuTimer.begin. That begin call can create
an initial query slot and buffers; createBuffer elapsed is currently observed
only for allocation age, not subtracted as an inner upload cost. Thus some
diagnostic setup can remain inside a named draw span as well as the separately
reported probe overhead. The wrapper closes synchronously in finally and does
not await promise resolution. This is a source-backed inclusion boundary, not
proof that allocation caused the17.1-second stall or that its entire span is
diagnostic cost. First separate timer-slot setup, renderer call and remaining
probe work in the bounded investigation before blaming scene geometry. No
timing algorithm was changed in this presentation wave.

Severe graphics-call mechanism, causal residual coverage and input friction
remain open in agora-1f7f, GG-682 and GG-683. Next native investigation still
needs a fresh coordinated source, view, residency and concurrency window.

#### Compact contributor names preserve exact callback evidence

Verified: 2026-11-08. The compact card now identifies recognized scene draws,
scheduler callbacks, river reply handlers and tracker polling with short display
labels. Draw target names remain literal; a target size alone does not prove a
shadow pass. Scheduler and river labels identify callback handling, not React
render duration or worker execution. Unknown names remain unchanged. Exact
source names remain in accessible text, hover titles and the complete report.
Cost-only polling updates preserve contributor row elements, avoiding repeated
replacement of the row a reader or agent is inspecting. No collection cadence,
accounting, scene quality or game behavior changes in this presentation wave.

Both added tests failed against the prior component: missing short labels and
replaced row identity after a real polling update. The revised diagnosis suite
passes all40 cases. Scoped type checks of PerfOverlay.tsx and its diagnosis test
report0 errors and0 suppressed diagnostics. The actual tracker rendered in a
CPU-only disposable replay on5322: six native-shaped names and their costs are
readable, the panel is340 by604.8 pixels in a1280 by720 viewport, and Copy full
evidence is visible without scrolling. Its real selectable export contains5230
characters and retains the raw callback names and both uncovered intervals.
The initial blank fixture was observed before its stylesheet and modules
finished loading; subsequent HTTP200 and rendered inspection resolved it.
This replay is synthetic UI proof, not a native FPS or overhead comparison.

Disposable5322 PID28096 was stopped through its owned terminal and confirmed
absent. The additional compact-mode regression suite passes all12 cases, making
52 focused cases across these two suites. No exported signatures changed.

Cold source adoption is now verified. Fresh native observation showed primary
5192 at Main Menu with Continue19:16. Only its owned30024 terminal was stopped;
replacement24932 started2026-11-08T19:51:18.0791700+01:00, exec63466, with the
same private optimizer cache and no-watch mode. A bounded HTTP200 source read
verifies short labels and stable row keys. The commit digest this replay
observed is 3f0ed6dc93b388f4f569cea5d08fdcc83a1db758e6ad688785a3787cb0f6f255.
The fresh normal page reload still shows Continue19:16. No Continue, 3D context,
save overwrite, peer restart or GPU takeover was performed. The environment
registry now carries this PID, exact start identity and protected cold state.
One listener query returned no result; the same exec remained running, exact
CIM identity and HTTP200 were verified, and the browser reload succeeded. The
failed observation did not trigger another restart.

Town17334 supplied a stable semantic boundary and17349 a saved cold handback.
The later functional check was announced17363 as nonexclusive, without an FPS
benchmark claim. Normal Continue restored Perrin in Bers. Actual rendered
inspection confirms the new short scene-draw, scheduler and river labels beside
the 3D scene, with exact raw names still present in the accessibility tree.
Unknown callback names remain literal. The compact cause, matched equation,
costs, GPU overlap warning, missing evidence, next action and Copy control were
visible. The viewed native-compact-label-live.png is this functional proof;
its values and the following AX reads are separate live windows.

One native AX reading measured22.2FPS and45.1ms =37.1render+6.8other page work
+0.0browser at displayed precision+1.2coverage gap across24 matched frames.
Independent rolling target samples were17.6,7.6 and6.7ms; site-building context
was9.9ms across578 object submissions. GPU23.89ms overlaps CPU. A later retained
AX snapshot in native-label-report-ax.txt measured12.5FPS and80.2ms =42.5render
+35.4other page work+0.1browser+2.2coverage gap across15 matched frames. These
are functional evidence of visible accounting, not matched performance impact.

A severe observed interval was17053.2ms at page536150.9–553204.1. Nested draw
elapsed was11633.7ms at output,5194.9ms at the half-size target and183.7ms at the
2048-square target, with15.6ms buffer upload and11.5ms shader compile. The
retained callback elapsed was17053.2ms. This locates elapsed API call time; it
does not distinguish driver waits, host contention or graphics execution. The
timer and AX snapshots continued to update around other stalls. Screenshot and
report-control attempts intermittently timed out; neither a new selectable full
report nor clipboard success is claimed. An AX diff file from a Copy attempt
is not an exported report. Existing CPU replay and earlier native report proof
remain separate. No raw CDP profiling was used.

Geography17364 declared its actual5202 native window; Town17365 also announced
a functional5194 check. Once this was observed, root17368 stopped measuring and
parked normally. There is no clean host-concurrency epoch and no complete HUD
overhead or FPS gain claim. Normal Save completed, Main Menu showedContinue20:04,
and a full reload confirmedContinue20:04 with no Return and disabled Chronicle.
Explicit collapse remained a pill through subsequent sub40 readings and reload.
Root17369 is the positive cold handback; registry reflects released native use.
Owned24932 and its server remain available; no peer server or save was changed.

During recovery, an Escape attempt did not open Menu and a later AX tree showed
Movement blocked despite no intentionally requested movement. GG-683 records
that unisolated input observation. Semantic Menu selection then worked. Do not
claim either a tracker-caused movement or a keyboard fix from this check.

Agora agora-1f7f holds the bounded severe draw-stall investigation suggestion.
Next: isolate the severe draw stalls and repeat any HUD comparison only within
a verified source, view, residency and concurrency epoch. Existing UI compares
compact and expanded HUD cost; complete measurement bypass is console-only,
so that UI comparison cannot establish full tools-on versus tools-off impact.
Whole-module-graph identity remains unaudited. Keep the off-default interaction
context experiment separate. Browser and driver shares remain evidence-limited;
GG-682 and the full causal goal stay open.

#### Refreshed tracker is native-qualified; scene changes prevent an FPS gain claim

Verified: 2026-11-08. Prior native qualification used primary5192 PID30024, start
2026-11-08T19:08:19.3047850+01:00, exec69598, same private optimizer cache and
no-watch mode. Only owned2348 was deliberately stopped, after normal Save Game
and a cold default Main Menu with Continue19:06. Travel17224 released its native
window. Building17265 and Town17290/17293 supplied stable source boundaries;
Town17296 was told when the new cut actually loaded. No peer server or save was
changed. The normal fresh-document Continue restored rendered Perrin/Bers.
HTTP200 serves ordered accounting SHA9c4e66ed218f4e6c424accb5d4afc4986f4a13f82c374e96c0026ff3fb54b516,
with claimIndex present and the old repeated flatMap absent. This is targeted
adoption evidence, not an audit of the whole module graph. The separate stable
interaction-context candidate remains OFF; neither perfReact nor perfSampling
is enabled in the final document.

The actual frozen selectable report before adoption has35,717 characters:
12.4FPS,80.7ms =48.3render+30.1other page work+0.2browser+2.1coverage gap,
14matched intervals. Its HUD sampling clock is334.6ms across33polls in up to10s,
about10.1ms per poll. The new report, extracted from its observed AX value before
Dismiss report, has34,186 characters:17.9FPS,56.0ms =34.9render+19.4page+0browser
at displayed precision+1.7gap,18matched intervals. HUD sampling is208.2ms across
39polls, about5.3ms per poll. Full reports retain named contributors, per-pass
context, every retained uncovered hole, tool clocks, scene groups and severe
interval details. The screenshot and later AX read are different live windows.

These are NOT controlled before/after FPS or HUD-impact results. Both reports
have the same1060x933 canvas and0.75DPR, but their scene censuses differ:
1,284meshes/17,944instances/15,472,317main triangles/376shadow casters before,
versus1,128/17,788/15,373,825/298 after. Sites change634meshes to478. The reason
for this residency/source census change was not isolated. The host and other
rendering contexts also vary. Do not attribute an FPS delta or the complete
poll-clock difference to the tracker, or restore unrelated source to manufacture
parity. Controlled browser algorithm parity/timings remain separate valid proof.

The ordinary compact diagnosis is rendered beside the actual scene after the
refresh. It keeps measured causes, matched arithmetic, independent GPU context,
uncertainty, next investigation and Copy visible. Explicit collapse survives the
cold reload and subsequent sub40/startup stalls; pressing the pill explicitly
reopens it. The final save/menu sequence leaves it deliberately collapsed.
An expanded tracker visually covered the game's Save Game menu item. Collapsing
it made the normal save complete. This qualifies that interaction obstruction,
not a cause for all browser delays; native dispatch and screenshot calls also
timed out independently. Use the existing dock-left/collapse controls before
opening an overlapping game menu; no automatic repositioning was introduced.

Before adoption, the EXISTING optional one-second browser JS sampler was also
actually exercised through its UI, without raw CDP profiling. Visible result
at page146984.8–148176.6ms:71samples, actual16ms interval,3samples inside7observed
uncovered intervals. Two named stacks are the diagnostic's captureJsProfile and
readJsProfile through snapshot/collect; one gap sample has no stack. This shows
self-diagnostic activity at two instants, not the elapsed cause of the residual
or proof that missing samples were idle or driver work. The result and its
limitations appeared in the tracker and are retained in native-js-sampling-ax.txt.
A subsequent Copy attempt timed out before a frozen sample report was retained;
do not claim clipboard or complete sampled-report export proof. The verified
report above is the separate successful normal accounting export. Sampling is
complete, expired and disabled in the final cold default document.

First-draw and background/stopped intervals are separate from settled throughput.
The retained severe evidence names8.26s and10.20s intervals dominated by7.98s
and9.94s output draws, plus a12.75s interval with9.51s in buffer uploads.
These are elapsed API/callback clocks, not proof of
GPU execution, CPU saturation or a driver mechanism. Tool interactions can
coincide with stalls; that alone does not identify their cause.

Final normal Save Game visibly succeeds. Main Menu then full reload shows
Continue19:16, no Return, disabled Chronicle and no active3D scene. Positive
native handback17303 gives Travel the next requested window; primary30024 is
left available. All own source/doc leases are released after publication.
No save import, wipe, forced actor position, geometry remedy or new persistent
automation was used. Existing97tests/two scoped types are unchanged source proof;
this wave changes documentation and runtime adoption only. Full goal/GG-682 and
controlled overhead/residual investigation remain OPEN. Next compare the separate
clock-context candidate within one verified scene epoch, with interaction and
save continuity, and continue a controlled same-source HUD-overhead comparison.

#### Tracker snapshot accounting cost isolated; ordered interval sweep source-qualified

Verified: 2026-11-08. Agora agora-f1ec now isolates a concrete tracker cost before
changing caching or cadence. A disposable Node benchmark builds a 20 FPS,
four-second session with six named operations per frame and 24 render groups.
In 100 warmed snapshots, the original full snapshot median is 7.33 ms and its
frame-attribution phase is 7.18 ms; operation and render-group summaries are
about 0.04 ms each. These are synthetic CPU measurements, not browser timings,
native FPS, or attribution of the earlier live HUD sampling cost.

The repeated subtract/flatMap interval calculation rebuilt remaining fragments
for every claimed span. An ordered sweep now walks the already sorted,
non-overlapping intervals. It preserves source priority, exact child ownership,
late reports, uncovered interval boundaries, timer context and complete exports.
No cache, sampling change, quality reduction or replacement of unknown time was
introduced. All changes outside this helper and two added contracts are retained.

An isolated comparison has identical complete reports across 200 replay checks;
its accounting median is 4.76 ms before and 0.89 ms after. Separate full-session
runs measure 7.33 ms before and 1.15 ms after (after attribution 1.06 ms).
Those executions have different host conditions and are not a controlled game
performance comparison. All97 focused frame-attribution, session and diagnosis
cases pass; two scoped types report zero errors and zero suppressed errors.
The two added cases cover a claim crossing disjoint frames, narrower child
ownership, and every remaining uncovered fragment. Existing contracts cover
late reports, resets, expiry and nested work. Export signatures are unchanged.

A subsequent actual in-app browser CPU-only comparison passes complete-report
parity. Forty warmed reads measure 3.4 ms median / 4.0 ms p95 before and 0.8 ms
median / 1.4 ms p95 after. It serves exact retained-before and current source
on disposable port5321; no game, canvas, save or GPU is loaded. The visible
PASS report and screenshot are retained outside Git. Its tab is closed, process
31204 is terminal and absent on fresh process inspection, and its environment
25f1f43b-b998-4a62-80af-ec3b4b013e0a is released. This qualifies the calculation
in a browser, not current game adoption or an actual HUD/FPS improvement.

The current primary browser has only been read at Main Menu; this source wave
is not yet verified as loaded there. Travel's positive cold handback17224 is
received, while the human5194 lane remains protected. Next: repeat native
same-scene HUD cost readings with the browser-qualified accounting path
and the separate clock-context candidate comparison. GG-682 and the full FPS
goal remain open; no in-game improvement or complete causal explanation claimed.

#### Clock-driven interaction context invalidation reproduced; candidate off by default

Verified: 2026-11-08. CPU audit traces one concrete repeated-building trigger.
World3DWrapper's handleSelectFurnishing, handleSelectResident and handleSelectDoor
depend on state.gameTime. World3DScene includes those changing callbacks in its
furnishingContext value, and memoized SiteBuilding consumes that context.
The earlier GG-580 door store removes changing door values but does not remove
this callback-identity path. Anchor/detail-center/loaded-key inputs are already
memoized; blanket ChunkPieces memoization would not stop context invalidation.
This is a source/mounted trigger reproduction, not measured attribution of all
native chunk time to this one cause.

A mounted equivalent-provider baseline actually fails two of four tests. Three
callback-only clock states render the memoized building three times instead of
one; retaining an old callback does not forward to a newer handler. The narrow
candidate StableGroundFurnishingProvider holds stable action functions and
forwards to the latest COMMITTED owner through a layout-updated ref. Existing
physical reach, permissions, source checks, error behavior and asynchronous
handler bodies remain in their original owners. Availability changes still
publish undefined; focus/origin/registration/door/source/market owner changes
remain observable. Suspended uncommitted renders cannot replace live handlers.

Final15 focused cases across three suites pass, including five mounted context
contracts, five existing interior-hour cases and five profiler cases. Three
scoped TypeScript paths have zero errors and zero suppressed diagnostics.
The single scoped advisory wave updates only GroundFurnishingContext's header,
leaves World3DScene unchanged, skips the new test outside the graph and leaves
11 unowned dependents unwritten. LF and all prior context/scene fields remain.

The candidate is selected ONLY by development startup perfStableInteractions=1.
Without it, World3DScene uses the original GroundFurnishingContext.Provider
directly. The fixed startup choice needs reload and cannot dynamically remount
an active scene. No primary/peer server has been refreshed to this source, no
native candidate observation or FPS benefit is claimed, and it is not promoted
to normal gameplay. Primary2348/exec63240 remains on the prior finer-scope cut;
root stays cold at default MainMenu/Continue18:09 with profiling off. Travel has
the next agent GPU window and human5194 remains protected.

Next obtain a coordinated bounded native off/on/off comparison at the SAME
source/view/viewport, recording the chunk scopes and matched frame distributions,
then normally examine furniture, operate doors and inspect residents to qualify
fresh-body/state guards and save/reload continuity. A fresh game is authorized
if old-source adoption is unsuitable; all comparisons inside that case must use
the same journey. Shared-host load, profiler overhead and residual gaps remain
explicit. CPU tests prove the invalidation/forwarding contract, not a native FPS
gain or complete causal attribution. Agora2f53 owns this candidate; f1ec remains
a separate tracker-sampling investigation and GG-682 remains OPEN.

#### Finer native scopes identify repeated streamed-chunk rendering

Current handback verified2026-11-08: normalSaveGame/log07:34, then MainMenu
and cold navigation to the default URL without perfReact retain Continue18:09.
No Return and disabled Chronicle establish cold unloaded state; no root3Dscene
or profiling remains. Positive release17194/17195 gives Travel the next native
window, separately from protected human5194. Primary2348/exec63240 stays
available. Later FPS reviews must label this paused/menu state and coordinate
before resuming; no clean overhead comparison was completed.

Verified: 2026-11-08. Existing optional perfReact=1 now measures five fixed child
scopes inside the actual R3F tree: interiors, chunks, vegetation, agents and
props. Each uses the existing ReactRenderBoundary; default-off returns the same
children. No prop, geometry, material, simulation cadence, scene quality or
accounting calculation changes. An exact pre-edit Scene comparison contains only
the boundary insertions and explanatory comment; all prior peer changes and LF
are retained. The collector keeps its256-observation cap and nonadditive rules.
New overlapping-parent/child evidence joins43passing cases across two affected
suites. Three scoped paths have zero errors and zero suppressed diagnostics.
One scoped advisory wave reports0updated/2unchanged/testnotgraph; eight
dependents were intentionally not written. No later source change invalidates
those checks.

Only owned5192/PID17424 was replaced after normalSave/log07:29, MainMenu and a
cold reload preserving Continue17:59. New PID2348/start18:01:01.853860+01:00,
exec63240 and isolated optimizer cache are registered. Normal Continue returns
Perrin/Bers without actor movement. Actual new child rows are readable in the
tracker and full selectable report. Native screenshot
react-finer-scopes-visible.png shows chunks981.3ms/10updates, mean98.1/max133.0,
versus interiors39.4/10, vegetation19.7/10, agents74.7/10 andprops22.8/10.
The parent world scope is1157.3ms/20commits; HUD172.9ms/35commits. These are
bounded up-to10s committed React totals, not per-frame costs or disjoint shares.

The frozen full UI report react-finer-full-report.txt preserves another actual
window: chunks1459.4ms/10updates (mean145.9,max187.9) inside world1691.5/20.
Its frame timeline68.6ms=42.4render+24.4page+0.1browser+1.7gap is a DIFFERENT
window and must not be recombined with scope totals. An earlier native read has
chunks957.9/10 (mean95.8,max120.6), versus agents70.0/10 andinteriors42.6/10.
Repeated chunk rendering is the largest measured child in these observations;
this narrows the scheduler bottleneck beyond the former world-root label.
It does not establish a specific child function, CPU saturation or memoization
safety. ChunkPieces is currently a plain React component containing terrain,
water, roads/verges, walls/gates, deck/sites, bushes and grass. Next separate its
expensive children and audit input identity/mutation before qualifying a
stable-prop/memoization or reconstruction-cache experiment. Context-driven
interior state, streamed chunk replacement and source/geometry updates must
remain correct; no production optimization has been applied.

Tracker sampling also warrants a separate measured investigation: a frozen
window records394.0ms/32poll observations, with other live windows about400ms
and one1551.7ms outlier. Probe and React-render clocks overlap; neither these
totals nor a single slow poll proves causal FPS overhead. Preserve the outlier,
measure snapshot phases first, then use a controlled tools comparison. Residual
attribution and matched profiler overhead remain OPEN. Shared-host CPU probes
overlapped earlier samples (Town reported16:50:00–09 and16:53:40–56UTC); do not
call these clean benchmarks. Native startup/stopped states remain separate.

#### Actual React scene updates measured; two-minute triage requested

Verified: 2026-11-08. The user requests a two-minute FPS check, troubleshooting
and fix suggestions on Agora. Supported scheduling tools were searched; no
Automation create/update action is exposed in this session, so no unattended
schedule is claimed. Official scheduled-task documentation supports minute-based
in-chat tasks, but availability here is separate. During the active session,
observations were recorded at16:42UTC (20.8FPS/48.1ms),16:44 (20.5FPS/48.8ms),
16:47 (21.4FPS/46.7ms; delayed from16:46 by stalled browser calls) and16:48
(14.8FPS/67.4ms). This is a target cadence, not a reliable background timer.
Only sub-40 readings need triage; paused, unavailable, hidden and startup
intervals must stay distinct. Update existing findings rather than creating a
duplicate every cycle. Agora suggestions agora-fb8c and agora-2f53 are OPEN;
no worker was dispatched and no optimization is accepted.

After normal SaveGame/log07:15, the existing Enable React subtree profiling
link reloads to cold MainMenu with perfReact=1 and Continue17:42. Normal Continue
loads the same Perrin/Bers scene. This is the FIRST actual native R3F/HUD
qualification, superseding earlier source/DOM-only limitations. A saved/viewed
react-native-scopes.png records one bounded10s window: app-root238.3ms/11commits
(mean21.7,max40.4), world3d-scene1604.8ms/22commits (mean72.9,max185.6), and
performance-panel87.1ms/27commits (mean3.2,max13.7). Mount0/update-only in all
three. The same screenshot has a separate22-frame45.9ms timeline:32.7render,
11.2page,0browser and1.9uncovered. These scopes are page-wide committed React
work, can overlap and exclude commit/effects/discarded work/waiting; they are
NOT an additive decomposition or a stable percentage of that frame window.

Other native reads confirm substantial scene update variation, including
3121.8ms/20commits/max1835.9 and1586.0ms/23commits/max191.3. Keep outliers and
shared-host concurrency visible. Current evidence narrows investigation toward
repeated 3D-scene updates rather than assuming the tracker is the whole React
cost. It does not identify the expensive child or justify reducing simulation
cadence. Next instrument/reuse finer existing scene scopes, qualify stable
props/expensive reconstruction only where measured, and compare profiler-off/on
with the same source/view/viewport and controlled concurrency. Actual native
scope insertion now works; causal profiler overhead and residual attribution
remain open. Multi-second15–18s stalls are retained separately; no raw CDP
profiling was used, no stall cause is invented, and no renderer/game behavior
changed. Browser screenshot coordinate input recovered controls that repeatedly
timed out through DOM preparation; that correlation is not an app defect proof.

#### Explicit collapse overrides automatic alerts

Verified: 2026-11-08. The user reported that automatic reopening was still
annoying. The previous recovery fix retained an open card, but collapsing it
after recovery allowed the next slow sample to reopen it. Explicit collapse now
persists through subsequent slow/fast samples and page reloads. The FPS pill
still opens the current full evidence, and a surface badge or Alt+P can explicitly
reopen the tracker. Initial below-40 alerts remain automatic until the person
chooses collapse. This user-directed exception supersedes earlier statements
that minimize must keep the diagnosis forced open. Measurement and reports
continue while collapsed; no quality, scene or accounting behavior changes.

All50 affected tests pass, including repeated threshold oscillation, remount with
stored collapse, explicit reopening, placement preservation and keyboard toggle.
Three scoped TypeScript files report zero errors and zero suppressed diagnostics.
New source served on own5192/PID17424 (exec61050) after normal SaveGame/log07:10,
MainMenu and cold reload preserved Continue17:31. No peer server was restarted.
Native new-source collapse then remained a pill during later13–16FPS readings
and frame-held258–295ms observations. Explicit pill activation reopened the
current diagnosis. Screenshots live-collapse-stays-closed.png and
live-collapse-fix-reopened.png preserve the rendered proof in the ignored
session visualization directory. Stored-collapse reload behavior is covered by
the regression test; no second native reload was performed for that assertion.

Actual in-app Bers compact layout was rendered and viewed in the game. The live
equation, contributors, uncertainty, next action and copy control fit beside the
scene. One observed23-frame window45.0ms=34.1render+8.6page+0browser+2.3gap;
render parts output16.1/half6.9/shadow5.9ms per separate present sample,
site-building8.8ms/578 submissions, GPU21.9ms separate window. Human5194 may be
running concurrently, so this demonstrates live interpretation, not a controlled
baseline or optimization gain. New reload startup includes multi-second retained
slow intervals; those are excluded from current rolling FPS. Optional React
subtree comparison, instrumentation overhead and residual causality remain open.

#### Compact core explanation fits; complete evidence stays available

Verified: 2026-11-08. The fresh native Bers screenshot showed that the minified
card still consumed almost the whole viewport. Compact mode now keeps the cause,
matched equation, all named contributor costs, GPU overlap, uncertainty and next
action in the visible core. Contributor labels use two columns; full names stay
in accessible text and hover titles. Units remain explicit. Verbose supporting
samples and detailed uncovered-interval bounds expand within the same tracker.
Copy full evidence exports the unabridged report from compact mode. The full
panel retains the original expanded text, and the graph remains in that view.
Shared copy handling preserves the explicit recovered/not-current report label.
No diagnosis arithmetic, instrumentation, cadence, renderer or game behavior
changed; the earlier stable threshold-recovery presentation is preserved.

All50 affected cases pass (12 minified/presentation plus38 diagnosis cases).
The new dense fixture checks visible accounting/cause/uncertainty/action,
disclosure state retained through polling, all interval evidence in export and
full-mode access. A test-only ambiguous query after copy was scoped to the card.
Both changed TypeScript paths finish with0 scoped and0 suppressed errors. No
production import or exported signature changed, so no advisory sync is needed.

Rendered qualification used a CPU-only labeled replay in a fixed1280x720 iframe
on temporary5262. The first layout still hid the next action; the revised cost
columns and full-view-only graph resolved that observed fit failure. The final
340px-wide panel spans y105.208 to710.000 (height604.792); the next-action block
ends at631.438 and Copy full evidence ends at697.438. Both are visible without
scrolling. Panel scrollHeight620/clientHeight603 leaves supplementary controls
scrollable; this is not a promise that every expanded detail fits at once.
The complete5230character fixture report contains both uncovered holes, source
names and the unchanged1.5ms gap. Expanded bounds and full-mode access were read
in the rendered browser. compact-reader-layout.json, compact-reader-verified.png
and compact-reader-full-report.txt retain proof in the disposable visualization
directory. Synthetic timing is a layout check, not a performance benchmark.

After all checks, only root's frozen primary server25596 was replaced by
PID24604/session44078. Its served module contains the new disclosure, columns
and full-copy action. Normal reload remains at cold Main Menu/Continue Nov8,
04:46PM with Chronicle disabled; no native3D scene was resumed. The temporary
proof declaration50772e30 was released and its owned25940 process stopped.
Primary environment4bbd8db7 records the new PID/start/source revision and released
native handoff. No peer server, save, profile or source file was altered.

The native Bers screenshot below this receipt predates this presentation change.
New compact-under-native-load qualification, optional React/R3F attribution and
a matched profiler-off comparison remain open. Recollect an off reading with
this layout before comparing profiler overhead. The1.5–2.3ms native residual is
still causally unresolved; no FPS improvement or full-goal completion is claimed.

#### Fresh Bers native baseline measured; React comparison remains open

Verified: 2026-11-08. The user explicitly permits new games; continuing one old
playthrough is not a prerequisite. Existing saves and unrelated work remain
protected. After rechecking refused endpoints and missing old process handles,
root rejoined the externally restored Agora daemon (23616) without restarting it.
Only the previously owned, unavailable primary game server was restored:
5192/PID25596/session30877, verification-no-watch with its isolated optimizer.
The current server/use is registered as environment4bbd8db7; stale declarations
are not process proof. No peer server or browser was refreshed.

Normal UI created Perrin Wright, an Abyssal Tiefling Cleric, through Auto-Fill
and selected Bers. Ollama was unavailable; the existing Continue to World button
entered normal mechanical play. No provider credentials, cloud calls, forced
state, save import, character rewrite or raw CDP profiling was used. This fresh
Perrin is not evidence about any older peer campaign with the same first name.

The startup produced individual15–28second intervals, excluded from rolling FPS
and explicitly presented as RECENT SLOW FRAME/current FPS unavailable. One
observed17.669second interval captured17.652seconds inside the render callback,
including11.905seconds drawing634objects to output and5.628seconds to the half
target. These are nested elapsed spans, not proof of CPU saturation, shader
compilation or a driver cause. Do not use startup as steady-state FPS evidence.

After settling, the frozen copied native report records23.9FPS/41.9ms across24
matched intervals: render30.2ms + other page10.2ms + browser0.0ms + uncovered1.5ms.
Separately rolling render parts were output15.8ms, half target6.9ms and2048-square
target4.9ms; the matched React scheduler callback was7.5ms/frame. The634-object
main perspective context contained14,341,390visible triangles. Callback details
also exposed App hooks/derived-state0.3ms/call and the current-NPC selector0.1ms/
call in another window. Do not add nested, per-call or separate-window samples.

Full and compact native screenshots were inspected. A later compact window
showed28.0FPS/35.7ms: render28.0 + page5.4 + browser0.0 + uncovered2.3ms across28
matched intervals. Screenshot sizes differ (1280x720 and1413x1244); exact viewport
and steady workload equivalence were not qualified. These are distinct observed
windows, not an optimization gain or a controlled profiling-overhead comparison.
The compact screenshot remains very tall: this is rendered evidence for further
layout work, not proof that the compactness goal is complete.

The native selectable report is preserved as bers-default-off-report.txt,
extracted from its actual read-only AX field after DOM evaluation timed out.
bers-native-report-full-ax.txt, bers-callback-details.txt and bers-timing-details.txt
retain the source context; bers-default-off.png and bers-default-off-compact.png
retain rendered proof in the disposable visualization directory. No clipboard
success is substituted for readable report evidence.

Normal Save Game was confirmed in Adventure log (Game Saved!,07:06AM game time),
then normal Main Menu and a full reload showed Continue Journey/Nov8,04:46PM,
no Return button and Chronicle disabled. bers-normal-save-log.txt and
bers-saved-main-menu.txt/png preserve that proof. Root explicitly released the
native window at Agora17065/17066 for Travel; the saved fresh game is parked.

Next qualify perfReact=1 in this actual R3F scene after a coordinated native
window, with a matched default-off comparison before attributing scheduler cost.
The residual1.5–2.3ms still lacks causal separation. Pointer/keyboard UI actions
also need reproduction: both root and Travel saw ineffective pointer clicks;
native AX keyboard activation worked. GG683 must not be called an app input bug
or fixed solely from these observations. No production source behavior changed
in this native evidence pass, so earlier focused tests/types were not rerun.
The full FPS goal remains incomplete.

#### Stable tracker visibility across the 40 FPS threshold

Verified: 2026-11-08. The user reported a flickering tracker when FPS crossed40. The cause was presentation policy: a live slow explanation overrode pill/hidden mode, then the preference resumed immediately above40; minified width also depended on that explanation. This alternated a large panel and a small pill/hidden state during threshold oscillation.

The tracker now retains its last slow explanation for the selected surface after recovery. The live counter keeps updating; the retained card explicitly says FPS RECOVERED / last slow reading and has a separate historical region label. It remains mounted at the same width until the user collapses it. A genuinely new slow reading replaces the history and remains mandatory below40. Reset, stopped/removed surfaces and bypass clear the history. The existing surface-selection order is shared by polling and rendering, and the diagnosis is computed with the snapshot in the same poll, avoiding an added state-effect/render loop. Copy appends recovered evidence under PREVIOUS BELOW-40 DIAGNOSIS / not current timing, separately from the live report. No game, renderer, sampling cadence or measured accounting is changed.

There are49 distinct passing affected cases:11 minified/presentation tests plus38 existing explanation/panel cases. New cases cover repeated39.8/40.2/healthy crossings from both pill and hidden preferences, the same panel node/width, explicit collapse, renewed mandatory alert and reset clearing. The recovered report assertion passes. Final two scoped TypeScript paths have zero errors/suppressed errors; one test-only unsupported exact query option was caught by typecheck and corrected, then the11-case suite and both scoped types passed again. No exported signature or dependency changed; no advisory sync is needed.

Rendered verification used isolated CPU-only5196 with synthetic frame inputs. Across five above/below/healthy transitions it kept exactly one panel at x930/y105.208,width340,height604.792; states alternated recovered/incomplete without panel motion. Manual collapse returned the63 FPS pill. Proof: threshold-stability-proof.json, threshold-recovered.txt and threshold-recovered.jpg. The disposable server was stopped by its verified owned PID49992 and the fixture tab closed. Its initial broad Vite scan found unrelated vendor dependencies; discovery was narrowed to the fixture packages, then an observed ReactDOM createPortal prebundle omission was corrected. No package/config changes or game workload were introduced.

Activation completed on2026-11-08 after the explicit user answer Apply now and reload. The original tab was unloaded to Planmap, the exact verified repository Vite process3204 serving5192 was stopped, and only the primary server was relaunched with an isolated optimizer cache (current PID6128/session51443). Primary JavaScript now contains the FPS RECOVERED marker. The same tab normally loaded phase=startselect. Its unfinished character/start draft reset: the chooser now says Where will your journey begin and defaults to Pacha instead of the previously named Caelia/Fischtaldin draft. No Begin action, character invention, save import, chronicle deletion, actor input or peer-server refresh occurred. A natural page-only dip supplied a33.7 FPS/29.7 ms prior window; the actual current counter recovered to58–59 FPS while the same panel showed FPS RECOVERED / last slow reading. Manual collapse then returned a57 FPS page pill. Proof threshold-primary-live.txt/jpg and threshold-primary-collapsed.jpg records actual primary UI, not the synthetic fixture. This completes activation of the flicker repair; no new game3D cost, FPS gain, residual cause or full-goal completion is claimed.

#### Optional React subtree attribution served; native scheduler qualification pending

Verified: 2026-11-07. The measured React scheduler15.6 ms callback was finer than existing App hook/selector intervals, which explicitly exclude descendant rendering. The tracker now offers development-only perfReact=1 startup profiling through a reload link in its existing optional-investigation disclosure. ReactRenderBoundary returns the same children by default; with the explicit startup opt-in it inserts a React Profiler around the app root and inside the separate R3F Canvas root. The existing performance-panel Profiler also records its scope. No game logic, renderer, collision, geometry, effects, quality or scheduling is changed. The startup choice is fixed so measurement bypass cannot remount components.

reactRenderProbe retains at most256 fixed-scope observations from up to10 seconds, excludes future/expired/invalid samples and obeys measurement bypass. It distinguishes mount, update and nested-update render durations, counts, means/maxima and last start/commit timestamps. Scopes can overlap; committed render work excludes commit/effects, discarded work and waiting. Start-to-commit is never treated as CPU duration. Collection bypass leaves profiling boundaries mounted; an overhead comparison needs a reload without perfReact. Page-wide subtree evidence appears in the mandatory slow-frame card and its selectable/copied report without changing matched accounting or reducing unknown time. A measured performWorkUntilDeadline callback with profiling off has a specific next-investigation instruction.

All42 affected cases pass (collector4, explanation/panel38). All eight changed scoped TypeScript files pass with zero errors/suppressed errors. One scoped advisory wave updated five owned source headers, skipped root index and two tests absent from the graph and left12 unowned dependents unwritten. Integration edits were reverse-checked against their exact pre-edit bytes; index/World3DScene remain LF and PerfSession/PerfOverlay remain CRLF. Final string clarifications were followed by the42-case rerun; no second header wave was needed.

Actual React callback/display qualification uses a clearly labelled DOM fixture, not the native R3F world. In a retained compact read, app-root79.7 ms/41 commits overlaps performance-panel77.3 ms/40 commits; a deliberately requested fake-scene DOM update produced world3d-scene2.4 ms/one update commit. Those are bounded page-wide observations, not per-frame game costs. The synthetic50 ms timeline remains10 ms render+40 ms unknown. The disable-profiling reload link was observed. A separate no-flag document accepted the same state update with no optional scope rows and unchanged40 ms unknown. Proof is real-react-duration-ax.txt (AX diff), real-react-duration-compact.jpg and real-react-default-off.txt. Both fixture tabs closed and their prior preferences restored; root original tab remains Main Menu/Continue22:59 after normal activation. Source is served on5192/session45731; no root game GPU scene, profiler fixture or sampled game result is asserted running. No campaign action occurred in this continuation.

Next obtain a coordinated native window after Building16220 and Town's queued continuity check to read actual app/R3F/HUD render durations with perfReact=1, then normal Save/Menu and return to the default URL. Qualify profiler overhead before assigning a stable share of scheduler15.6 ms, and keep independent9.6 ms residual evidence open. The DOM fixture does not qualify the actual R3F insertion, scene costs, commit/effect costs or a performance remedy. React's authoritative semantics are documented at https://react.dev/reference/react/Profiler and its profiler RFC; no raw CDP profiling is used.

Current native qualification blocker: three consecutive goal turns rechecked the same missing external handoff after optional React implementation/display progress. Building16220 remains the last actual native GPU claim; direct actual-state/handoff request16235 has no answer through inbox16236. Town16236 confirms it is parked and queued ahead of root. Presence, leases and silence do not prove that Building has stopped or handed back. No live process handle is asserted for that operator. Source/default-off/DOM callback qualification is complete within its recorded scope; more synthetic edits or repeated tests cannot establish actual R3F duration, profiler overhead or residual causes. Resume after an actual saved Main Menu/GPU handback, honor Town continuity, then run the bounded perfReact=1 native read and off-reload comparison. Root remains Main Menu/Continue22:59, default URL, no root game GPU scene/profiler and no native claim. Full goal is not achieved; it requires this external state change.

#### Actual enclosing contexts and timer holes verified; matched headline repaired

Verified: 2026-11-07. The actual Olma/Briarlinvil native report now distinguishes the two owned input-composite submissions: within SMAANode.edges2.730 ms/one call and within SMAANode.blend0.055 ms/one call, across20 rolling frames. These are observed synchronous render contexts, not proof of redundant work or a safe frequency change. The asymmetric costs disprove treating two calls as two equally expensive composite rebuilds. Installed RTT update/renderId behavior still needs lifecycle evidence before any optimization.

The frozen native report is19.4 FPS/20 matched intervals:51.5 ms =18.9 render+22.8 other page work+0.2 browser+9.6 unknown (rounded). Exclusive React scheduler MessagePort/performWorkUntilDeadline15.6 ms, timer callback3.6 ms and river import continuation2.1 ms are named. GPU14.5 ms is a separate overlapping window. Buildings1.020 ms/111 submissions plus shadow0.950 ms/122 are nested render context, not the dominant measured page-work cause. All five retained holes are exported, with nearest timer bounds, actual inside points and explicit missing-after observations. Responsive instants do not explain9.6 ms away. Proof native-context-report.txt is29691characters extracted from the visible selectable report in native-context-ax.txt, not an empty clipboard result.

This native report exposed a misleading headline: a474.9 ms conditional pass sample from startup was selected over the current matched timeline. The repaired diagnosis now compares matched render/page/browser/unknown buckets first. Separate rolling GPU/pass/span evidence remains available, and is a headline fallback only when no matched timeline exists. A regression reproduces the actual18.9/22.8/0.2/9.6 mismatch with stale474.9 pass and600 ms span samples, plus browser-dominant/fallback coverage. All37 affected cases and two scoped TypeScript paths pass with zero errors/suppressed errors. No exported signature changed; no advisory sync required. The fix is served on5192/session74801. A clearly labelled display replay verifies the corrected page-work22.8 headline while retaining the old pass sample and9.6 unknown. matched-headline-replay.jpg is the rendered full panel; its companion text records the compact transition. Neither is a new game measurement. No new native visual screenshot of the context rows is claimed.

Root announced a short native window in16215 after Town actual handback16211 and no intervening GPU claim, reordering Building's pending intent to make the already-authorized measurement. Normal Save Game success was observed, then actual Main Menu/Continue22:59 and no3D drawing; native-context-save-receipt.txt and native-context-final-park.txt/jpg retain that proof. The envelope21:57:06UTC to22:00:11UTC includes cold loading, control stales/timeouts, report read, save, exit and receipt; it ran about five seconds over the three-minute target. No actor input, save import, quality, rendering or scheduling change occurred. Building explicitly took its next native window in16220 after root's16218 positive handback; Town queued a later window in16221. Root remains parked with latest22:59 checkpoint after normal activation; replay closed, no root game GPU scene/profiler.

Next investigate the named React scheduler/scene update cost and qualify matched tracker-overhead contribution; retain independent residual-gap evidence. Rendering/driver waiting is not separated by CPU elapsed measurements, and the9.6 ms report residual remains causally unresolved. Input RTT frequency, building batching and visual changes are unqualified remedies. Full causal attribution/GG-682 remain open.

#### Timer observations around uncovered holes: served and rendered, native replay pending

Verified: 2026-11-07. The five retained largest uncovered holes now carry nearest observed timer points before and after each hole, plus distinct points inside it. The visible explanation and copied diagnosis show the two largest holes with those bounds, missing-side markers and the probe interval. Future samples are excluded; reset removes them; late browser work recomputes the hole bounds. These are timer instants, never idle duration or causal work: unknown elapsed time and overlap accounting remain unchanged.

All49 affected attribution/explanation tests pass, and all four changed scoped TypeScript paths have zero errors or suppressed errors. Focused diff checks pass. The scoped advisory process ended but its final output was lost; no new advisory result is claimed. On5192, a labelled synthetic fixture fed timer points through the real attribution producer. Full and compact rendered views show two observed points inside each40 ms hole, with before/after distances, while retaining40 ms unknown. This proves display and producer integration only, not native game cadence or residual causation. Proof: synthetic-timer-gap-card.txt, synthetic-timer-gap-compact.jpg and synthetic-timer-gap-detail.jpg in the session visualization directory.

The fixture was closed and original tab1 remains Main Menu/Continue21:58, with no campaign action or game GPU scene. Only the verified owned5192 process was replaced after unloading the app to Planmap; current server session59219 serves the new source. Town's actual native window remains awaiting handback; Building's queued review remains ahead of root's short native context/timer read. No rendering, scheduling, geometry or quality remedy is qualified. The earlier enclosing-context and native owner evidence below retains its recorded scope. Full attribution/GG-682 remain open.

Report completeness and access: the compact card shows the two largest holes and states the retained count; the full report now includes every retained hole exactly once, using the same formatter and unchanged accounting. Copy keeps the exact requested report selectable until dismissed, including after the browser reports a successful clipboard write. This addresses an observed embedded-browser case where copied was displayed but the clipboard reader returned empty text; it does not establish whether the native clipboard itself was empty. All36 affected tests pass and all three changed scoped paths have zero errors/suppressed errors. The live5192 synthetic fixture was directly verified: its selectable5152-character report contains all four retained holes, including the final missing-after observation, while the compact card remains two holes. Proof: synthetic-all-hole-report.txt and synthetic-selectable-report.jpg. The earlier empty clipboard artifact was replaced only after reading the actual visible textarea; no empty report is claimed as proof. Report dismissal and fixture closure were verified; original tab1 remains Main Menu/Continue21:58 without a campaign action or root game GPU scene. Current owned server session47560 supersedes59219/53768. Town supplied actual handback in Agora16211: normal Save Game success, rendered Main Menu/Continue22:51 and no game GPU context. Building was queued first; root requested its bounded review or an explicit temporary handoff in16212. Root remains Main Menu/Continue21:58 with no game GPU scene. Native context/timer replay is still unverified; no causal remedy is qualified.

#### Enclosing render contexts: source and display qualified, native replay pending

Verified: 2026-11-07. Owned world-post submissions can now include an observed `[within …]` label from the existing renderer call stack. The probe reads the nearest enclosing render's captured pass name, excluding the helper's own render and skipping intervening compute calls. It performs this lookup only for owned world-post helpers. The label means synchronous nesting, not a proven dependency, redundant work or a safe frequency change. Missing/failed context retains the owner-only measurement. Existing exclusive timing, receiver/arguments/results, native errors, row bounds, bypass and render-stack cleanup are preserved. This adds one optional callback to installRenderWorkProbe; existing three-argument callers keep their behavior.

There are 72 distinct passing cases across the three affected suites: object work9, renderer29, explanation/panel34. The renderer integration test verifies separate enclosing contexts, exclusive total6 ms rather than duplicated parent time, and cleanup after a native render failure. All six changed scoped TypeScript paths have zero errors. One scoped advisory pass found both source headers current, skipped the two tests absent from its graph and left nine unowned dependents untouched. A rendered synthetic check exposed duplicate helper rows in supporting evidence; the compact list now displays each helper once with explicit nested CPU/per-frame scope, while the report continues exporting every submission group. An old fallback test's expected duplicate-row format was updated to assert the retained CPU/per-frame scope; all34 affected cases then passed.

The source is served on 5192 and was directly inspected in compact and full modes using a labelled synthetic fixture: two simulated contexts at2 and3 ms, one call each, under a20 FPS/50 ms synthetic frame. This verifies readable labels and consolidation only. It does not establish that the actual game requests the input from the named synthetic edge/blend contexts, or measure their necessity or native costs. Proof is synthetic-context-compact.png and synthetic-context-card.txt in the disposable visualization directory. Both fixture tabs were closed, the compact preference restored, and the actual original tab returned to Main Menu with the same Continue21:58 checkpoint. No game scene or campaign action was loaded in this continuation. The current owned server is PID48628/session21396; earlier48900/session36529 and11068/session87170 were deliberately replaced after unloading the app.

Next obtain a coordinated native window after the town operator's current slot and the building operator's queued review, then read the actual enclosing contexts and their exclusive timing together. Do not promote the synthetic context names into native findings. The verified owner and prior native4.36 ms/two-submission result below remain valid within their recorded scope; necessity, variable residual gaps and independent browser/host causes remain open. No rendering, effect, scheduling, target or update-frequency change is qualified.

#### SMAA input RTT ownership identified in the native tracker

Verified: 2026-11-07. The previously generic RTT submission now has a source-backed owner label: `world3d:post:SMAA input composite`. In installed Three r172, `smaa(node)` converts its input to a texture and exposes it as `SMAANode.textureNode`; a non-texture composite becomes RTTNode, whose quad is used to prepare that input. `worldGpuPost.applyOutput` now attaches only diagnostic `userData.perfGroup` to that actual owned quad, guarded by the installed RTT/QuadMesh shape and preserving any existing group. Every composite rebuild receives the label. Shader nodes, render targets, effect parameters, update frequency, pass order and disposal are unchanged. Unknown future shapes remain unlabelled instead of blocking rendering. The compact full-screen summary includes explicitly owned world-post helpers even when outside its three largest groups.

The actual installed node graph passes a no-GPU test through `buildWorldGpuPost`: the input is RTTNode; the renderer probe consumes its owner tag; composite replacement creates a new labelled input while preserving the output-transform setting and disposal/publication lifecycle. Together with the affected explanation/panel suite, all 34 tests pass. All four changed TypeScript paths have zero scoped errors. No exported signature changed.

Native label verification was then performed on Olma/Briarlinvil after announcing use of the latest explicit peer park receipts (Building16171, Town16172), with no intervening GPU claim. The saved visible-card text at 28.5 FPS has 31 matched intervals: 35.1 ms = 22.7 render + 10.5 other page work + 0.0 browser + 1.9 unmatched. It names SMAA input composite 4.36 ms across two object submissions/frame; terrain 2.5 ms/52 submissions and buildings 1.6 ms/199 are nested context. Separate GPU mean is 11.3 ms. Scheduler 6.7, HUD polling 2.0 and river worker delivery 1.7 ms/frame are named exclusive page work in that same card. Covered elapsed work alone exceeds 25 ms; the remaining 1.9 ms is not causally resolved. This proves the owner label and measured scope, not a speedup or stable share.

Other native reads varied, including a compact screenshot at 16.8 FPS/59.4 ms with 26.4 render + 22.3 page + 0.3 browser + 10.5 unmatched (rounding), and the owner label at 5.87 ms/two calls. UI stalls, startup, shared CPU work, viewport and submission-count differences prevent a matched comparison with earlier windows. The saved `native-rtt-owner-card.txt` is the 28.5 FPS reading; `native-rtt-owner-compact.png` is the separate 16.8 FPS screenshot. `native-rtt-owner-ax.txt` captured a recent excluded stall before the screenshot and is not proof of the named steady interval. All are disposable session-visualization artifacts. No raw CDP profiling, actor movement, save import or quality change was used.

Two submissions do not prove two objects or two different effects. The source label identifies preparation of the composite before SMAA, not the edge/weights/blend stages themselves; its composite may include upstream lighting, tone mapping and the active water composite. Do not attribute its entire cost to the SMAA algorithm or remove antialiasing from this evidence. Installed RTTNode uses per-render updates; SMAANode renders edges, weights and blend separately, and NodeFrame keys per-render updates by renderId. That is a source-backed reason to investigate render contexts, not proof of an unnecessary duplicate or a safe update-frequency change. Next correlate the two named submissions with their consuming render contexts and retain independent residual-gap evidence; visible HUD polling cost also remains a candidate for a matched tracker-overhead check. No remedy is qualified from the label alone.

Normal Save Game reported success, followed by Main Menu and a full reload showing Continue21:58. The original tab remains there with no game GPU scene; native window was roughly 2.5 minutes including loading/save/exit. The isolated 5192 server is PID11068/session87170. `native-rtt-final-park.txt` retains the actual checkpoint boundary. Full causal attribution/GG-682 remains open.

#### Current native qualification and next named target

Verified: 2026-11-07. Current positive peer park receipts (Town16162, Building16165) preceded a bounded passive 5192 native read of Olma Crane in Briarlinvil. This uses the user's fresh-game authorization, not Mira's historical scene. No actor movement, teleport, imported save, quality change or geometry optimization was applied. Startup and ordinary UI operations produced stalls and varying readings; shared CPU qualification continued. These are current measured intervals, not a steady-state benchmark or FPS improvement.

| Observed native window | Matched frame time | Render callbacks/submission | Other page work | Browser | Unmatched |
| --- | ---: | ---: | ---: | ---: | ---: |
| 19.8 FPS, 20 intervals | 50.6 ms | 26.4 ms | 19.8 ms | 0.0 ms | 4.3 ms |
| 30.8 FPS, 31 intervals | 32.4 ms | 22.6 ms | 5.0 ms | 0.0 ms | 4.8 ms |
| 35.3 FPS, 36 intervals, retained full AX artifact | 28.3 ms | 22.1 ms | 4.4 ms | 0.0 ms | 1.9 ms |
| 32.5 FPS, 33 intervals | 30.8 ms | 25.1 ms | 3.8 ms | 0.0 ms | 1.9 ms |

Rounded components can differ from the displayed total by 0.1 ms. Covered elapsed work alone exceeded the 25 ms budget in these windows; this explains a measured budget overrun without proving CPU saturation or resolving the remaining gap. GPU readings around 8.5–11.0 ms are separate rolling context and overlap this accounting. Main output draws around 11–12 ms/present sample, half-size target around 4.9 ms and 2048-square target around 2.7–3.0 ms are conditional render-part means, not matched additive frame buckets.

Named nested object-submission evidence changes the next investigation: the generic full-screen RTT bucket measured approximately 4.2–4.8 ms for two submissions/frame, terrain 2.7–3.1 ms for 62 submissions/frame, and site buildings 1.7–1.9 ms for 231 submissions/frame in nearby reads. Two submissions do not establish two distinct RTT objects. Identify the exact RTT source/pass and repeat its matched measurement before proposing a remedy; do not promote building batching from the historical Mira mesh count to the primary current Olma bottleneck. Installed Three source gives every RTTNode quad material the same name `RTT`; the shared label alone cannot identify the effect. React scheduler messages, river worker delivery and explicit microtasks are separately visible outside rendering: one 31-interval read named scheduler 2.1, riverLiveClient 1.7 and queueMicrotask 0.7 ms/frame exclusive. These observations strengthen native hook integration beyond the earlier two-interval exit read; they do not establish a stable share or explain every unmatched millisecond.

The mandatory card now links directly to this canonical investigation record in full and compact modes. Its link is also present in the native AX evidence, with the canonical URL returning HTTP200. All 33 affected explanation/panel tests pass with the compact link assertions; PerfOverlay and its affected test have zero scoped type errors. The native compact screenshot was captured and visually inspected. No CSS, polling or scheduling remedy was made.

Activation encountered a mixed React optimizer-cache startup failure before any scene. The current served App module used the isolated cache, while the failed browser document retained default-cache React. An ordinary reload/hard-reload attempt did not recover that document; a fresh document did. Normal navigation of the original tab to Planmap and back restored it without clearing browser storage or editing App/peer source. This is a local activation observation, not an identified game FPS cause. Ordinary UI calls also failed or delayed; no raw CDP profiling was used. A copy action displayed success, but reading its clipboard returned empty: native-current-world-report.txt is empty and is not report evidence. Actual retained proof is native-current-world-ax.txt (35.3 FPS window), native-current-compact.png, and native-current-final-park.txt in the disposable visualization directory. Other table windows are observed tool receipts, not claimed present in that AX file.

Normal Save Game completed with a visible Game Saved!07:46 receipt, followed by normal Main Menu and a full reload showing Continue21:43. The original tab independently showed the same latest checkpoint after navigation; temporary native tab59 was closed and no game GPU scene remained. The native document was open for roughly four minutes including loading, UI delays and exit; do not call this a two-second or quiet run. Root's replacement primary server is PID39744/session27182. Full attribution/GG-682 remains open. Next identify RTT's exact source without changing behavior, while preserving unmatched timestamp and heartbeat evidence.

Headline priority qualification, verified 2026-11-07: when unmatched elapsed time exceeds each measured matched-timeline bucket, the mandatory sub-40 card now headlines that gap and explicitly says the main cause remains unresolved. A small named render part remains visible as supporting measured work instead of becoming the headline. Comparisons use matched render, other-page and browser buckets only; separate rolling GPU/pass samples do not fill the gap. This changes explanation priority, not rendering or scheduling. All 33 focused explanation/panel tests pass, including two new priority cases; both changed paths have zero scoped type errors. A deterministic 20 FPS / 10 ms render / 40 ms unmatched fixture was directly inspected in full and compact modes on 5192. Its screenshot is disposable evidence, not a native game performance result. The owned server was replaced and the actual main menu reloaded with the same Continue20:21 checkpoint. Full causal attribution and the control-matrix limits below remain open.

#### Current control-matrix limits

Follow-up controls, verified 2026-11-07: the exact-content comparison is now performed. One full DIV was captured with its mandatory slow card, full HTML and SHA-256 cf17a927f52ccb7562026a67a556fe5dce68d1485cff74f70959adef890a8eef. Within the same document, eight two-second phases used original/none/none/original/none/original/original/none root shadow, with all other captured content fixed. Every phase delivered 121 animation and 80 timer callbacks; actual duration was 2000.3–2001.9 ms, maximum animation gap 16.8–16.9 ms. The static clone has no React updates and does not copy the graph canvas bitmap; that condition is constant across its phases. All phases retained the mandatory card and visible/focused lifecycle observations. This result supplies no shadow remedy and does not reproduce the earlier held delivery.

A second same-document eight-phase control alternated updating tracker and frozen captured display in live/frozen/frozen/live/frozen/live/live/frozen order. It delivered respectively 122/121/121/121/120/121/121/121 animation callbacks and 80 timer callbacks in every phase; actual duration 2000.3–2002.0 ms, maximum animation gap 16.8–17.0 ms. End-of-phase HTML and card presence are retained. Updating content, canvas drawing, React remounts and synthetic-reading refresh are the intervention here, not controlled identical bytes. It does not isolate their individual shares or reproduce the earlier stall. No production scheduling, polling or styling was changed. Both controls use synthetic frame data and ordinary browser compositing, without a native game scene or renderer auto-probe installation. They are not game FPS results. Raw HTML, lifecycle and bounded timestamp arrays are retained in the session visualization directory as matched-panel-shadow.json and matched-panel-updating.json.

These follow-ups complete the earlier requested identical-content/card-state check for this captured panel, with a negative reproduction result. Do not repeat blind CSS variants or treat absence in this synthetic state as a global exclusion. Next seek a bounded current native-scene sample after an actual shared GPU handoff, retaining callback/submission, nested group, outside-work and unmatched delivery evidence together. Independent browser/host causes and GG-682 remain unresolved.

Verified: 2026-11-07. The cached-microtask repair is implemented, served and tested (57 affected cases; seven scoped paths clean). Its first native nonzero row is only the preliminary exit observation described below. The following disposable controls investigate delayed animation delivery, not game performance gains. They load no game scene or WebGPU/WebGL canvas workload; normal browser compositing remains active.

Each control requested two seconds, bounded its callback arrays, and retained actual elapsed time. The delayed variants started five seconds after setup and were not inspected during measurement. Their visibility/focus event and timer samples stayed visible/focused. Results are sequential documents on a shared host, not a randomized benchmark.

| Control | Animation callbacks | Timer callbacks | Important scope |
| --- | ---: | ---: | --- |
| Static HTTP document | 121 | 80 | 2000.6 ms; no React or tracker |
| Primary-origin document and early hook | 121 | 80 | 2009.4 ms; Vite client and earlyPageWork only |
| Full tracker, early inspected window | 44 | 80 | 2000.8 ms; animation gaps included 1000.1 and 299.9 ms |
| Full tracker, delayed unobserved window | 2 | 80 | 2006.7 ms; 1000.1 ms animation gap |
| Probe and page meter, no display | 121 | 79 | 2004.4 ms; page reading about 60 FPS |
| Measurement bypass | 120 | 80 | 2000.2 ms; bypass removes the display, so this is not a static-display comparison |
| Display without renderer-probe installation | 2 | 80 | 2002.9 ms; page reading 1 FPS |
| Static copied display | 2 | 80 | 2012.0 ms; original copied shape/content was not recorded |
| Minimal static React paragraph | 120 | 80 | 2002.6 ms; not a generic React-root failure |
| Display removed after mounting | 44 | 80 | 2001.0 ms; longest animation gap 683.3 ms; not complete immediate recovery |
| Unstyled copied display | 120 | 80 | 2001.9 ms; copied shape/content was not recorded |
| Repeated styled badge | 120 | 80 | 2001.3 ms; copied BUTTON, not full panel |
| Badge without shadow | 120 | 80 | 2000.2 ms; same BUTTON shell before mutation |
| Explicit full-panel copy | 119 | 80 | 2001.1 ms; copied DIV and original root style recorded |
| Full-panel copy without shadow | 120 | 80 | 2000.7 ms; same original DIV shell style |

Interpretation: tracker-only documents can exhibit held animation delivery while timers continue, but these observations do not establish a CSS root cause. The apparent unstyled improvement was confounded by unrecorded display shape/content. The matched full-panel shadow comparison did not reproduce the severe delay and does not support removing the shadow. No production styling or polling behavior was changed from this matrix. Whole panel contents, mandatory-card presence, startup recovery and shared compositor/host conditions were not held identical. Do not label the display, React, GPU saturation, CSS shadow, browser or OS as the confirmed cause of the held intervals. This corrects the earlier provisional styling suspicion.

The fixture preserves its prior HUD mode on pagehide/cleanup and removes its diagnostic root after a bounded deadline. The primary page was returned to normal Main Menu with the same Continue20:21 checkpoint after each final control group. JSON evidence lives in this session's visualization directory under tracker-cadence-*.json and tracker-style-*.json. The tracker-only screenshot attempt failed; do not claim it was saved. No source CSS remedy is qualified. Next make any further property comparison use identical captured panel contents, record mandatory-card presence and keep responsive timer observations visible; independent native/browser causes and GG-682 remain open. Do not keep shared map leases while running these independent controls.

Native hook and delivery isolation continuation, verified 2026-11-07: after actual town GPU handoff16068, root used normal latest Continue without actor input. The new queue hook is now visibly nonzero in a native exit-transition read: queueMicrotask anonymous in chunk-VM327NSI.js:13259:9 at1.5ms/frame exclusive, within two preliminary intervals averaging approximately725ms (render43.9/page225.1/browser0/unknown456). Fewer than3intervals and exit-action context make this integration evidence only, not a steady-state time share or a fraction of the historical2.8ms residual. The earlier full world selectable report was captured at page135040.600 with origin1794079062148.300 and lastframe134947.900; it had0rolling samples and severe cold intervals including17136.1ms with7464.4ms callback context. Do not turn excluded cold intervals, native delays or the125ms long-task envelope in the exit window into named causes. Native-microtask-world-report.txt retains the actual full report; the positive1.5ms row is an observed native AX read during exit, not claimed present in that earlier report.

Normal exit overran the requested roughly2minute window: preflight19:18:37UTC to post-park19:22:37UTC is4minutes including receipt work. The tracker intercepted menu input; stale-target/shadow-root and input failures were observed. Moving the tracker left with its existing dock control cleared the menu, and normal MainMenu/Continue20:21 with noGPU was actually viewed. Direct handoffs16074/16075 returned the lane to the building operator. Town independently disclosed its own Vite startup16072 during this period, another reason this is not a controlled CPU/FPS comparison. Root changed no actor position, geometry, quality, peer source or peer process.

Two bounded delivery controls narrow the unexplained cadence. A static no-game/no-React/no-GPU page delivered121rAF callbacks and80timer callbacks in2000.6ms, visible/focused. The same simple control, using a classic script on the primary5192origin, delivered121rAF and80timer callbacks in2009.4ms, also visible/focused. Its observed module sources were exactly Vite's client and earlyPageWork. These sequential different documents do not prove a cause, but neither reproduces the full application's roughly1s cadence; the origin/bootstrap/early hook alone did not reproduce it in these observations. The app document's focus was not captured: the CUA read-only document proxy does not expose hasFocus, which is not evidence that the real DOM API is absent. JSON controls and the static control screenshot are in the session visualization directory. The first disposable Vite attempt mistakenly ran automatic dependency discovery; after disabling discovery, its scratch-junction inline-module proxy still failed. No result was taken from either failed setup. A minimal exact-path static server and a classic-script primary document supplied the actual controls; all disposable server processes were stopped and the20:21MainMenu checkpoint restored. Next isolate the full tracker/renderer probe without the game application before attributing delayed delivery to game code or browser/OS behavior. Full attribution remains open.

Cached microtask coverage, verified 2026-11-07: the source candidate is confirmed in a real React fixture. Installed react-dom-client.development.js lines27498–27500 cache queueMicrotask during module evaluation; the old explicit microtask probe installed later. With the late hook, three synchronous updates reach rendered count3 but no microtask work is reported. Installing before ReactDOM imports captures8callbacks/22.5ms in the initial bounded fixture. The final lazy bridge reproduces8callbacks/21.5ms with a readable react-dom_client.js:13525:9 registration label; the late version still reports nothing. Each fixture allows at most four6ms renders, uses no game or GPU and is not a game timing share or FPS-gain comparison. Disposable tabs48/49 and the owned5196fixture server are closed/stopped. cached-microtask-before.json and cached-microtask-final.json/png in the session visualization directory retain direct proof.

earlyPageWork now starts the existing microtask wrapper before imports as well as the message hook. pageMessageBridge reuses its tested single-install/lazy-owner factory for a second callback type, forwarding diagnostic overhead through the current sink. rendererProbe connects to that early hook rather than wrapping queueMicrotask again. Promise/await scheduling is unchanged. Preconnection/bypass registration and delivery use no diagnostic clocks; name getters never execute, and callback arguments, receiver, ordering and application exceptions remain native. A new regression failed before repair because the old wrapper invoked a function-name getter; it now passes with zero disabled clocks/reports/overhead. A cached-queue bridge test verifies no duplicate wrapping, late connection, measured execution and disconnect bypass. All49affected tests pass across timerWorkProbe/pageMessageBridge/rendererProbe, and all six changed paths have zero scoped errors/zero suppressed diagnostics. One advisory pass updated the two affected production headers, left early-entry/renderer headers current, skipped tests outside its graph and left eight unowned dependent headers untouched. Owned diffs and source EOL checks pass.

The final bridge is served on5192: HTTP verifies both early startPageMicrotaskWork and renderer connectPageMicrotaskWork. Root's exact old server49032 was replaced by session46552/PID45852 using the unchanged normal verification configuration and its isolated cache. Before activation, native inspection unexpectedly found5192back in Adventure despite the earlier actual19:42park and no rootContinue since; its origin remains unestablished. Root used normal Save Game, directly read GameSaved07:12 in Adventurelog and normally parked MainMenu/Continue19:57, then reloaded and viewed the same Continue19:57. No actor/position setters, old imports or chronicle deletion occurred. UI Input/Runtime timeouts and17.1s menu processing were observed; do not label these as a source regression or controlled performance result. Agora16045/16047 disclose the unexpected mount and actual repark; building/town windows remain protected.

Current native menu evidence is limited: a selectable report was actually read at page75019.700ms with origin1794077896740.300 and lastframe74944.700. It contains one999.0ms interval,31.1ms measured pagework and967.9ms unknown; document.visibilityState was directly read as visible/hidden=false. It does not establish a background-throttling, browser, OS or React cause. No nonzero microtask cost was present in that captured menu report, so do not claim native microtask timing qualification or apply the fixture's21.5ms to the game. native-microtask-report.txt preserves this awkward evidence. The root page remains MainMenu19:57/noGPU after final inspection. Next obtain a coordinated below40microtask readout when the other operators' current native windows finish; first qualify the current page-delivery conditions, and keep independent native/browser residual causes open. This is routine authorized verification, not a user-permission or Mira-save hold.

Follow-up verification, 2026-11-07: the existing optional page-only sampler's diagnostic reload reached MainMenu/Continue19:57 with perfSampling=1, but semantic/native activation of SampleJSfor1s could not be confirmed during the delayed page cadence (selector deadline and stale target/shadow-root failures). No new sample result or stack attribution was captured. Default MainMenu was then loaded and viewed with the same19:57save; HTTP explicitly confirms Document-Policy absent. A new panel regression tests a native open disclosure through live250ms polls while the mandatory below40card appears and disappears. Its DOM identity/open state both persist, so the native control failure is not established as a polling/remount defect. All8panel tests pass, and the additional test path has zero scoped errors/zero suppressed diagnostics; together with the49bridge/probe cases this wave has57passing affected tests and7scoped paths checked. No production UI behavior was changed for this unconfirmed issue. Root rendered the confirmed-microtask Planmap card and Back, then released the cache in16061/16062 for the queued town projection. Full causal attribution and actual native microtask share remain open.

Post-repair native compact qualification, 2026-11-07: normal latest Continue loaded Olma/Briarlinvil with no movement or gameplay inputs. The actual compact rendered capture has19summary/matched intervals at54.2ms: rendering34.0, otherpage17.4, browser0.1, uncovered2.8ms (rounding applies). Named exclusive page work includes performWorkUntilDeadline10.8, riverLiveClient4.1 and tracker tick2.1ms/frame. GPU12.35ms is overlapping rolling context. A separate preceding DOM read had18intervals/61.1ms, rendering29.9/page27.4/browser0.1/gap3.8, including scheduler16.2, GroundAgents4.9 and river4.3; do not combine those changing windows or imply a speedup. The screenshot and adjacent DOM text are separate observations, not an atomic capture. Covered elapsed work alone exceeds25ms in each window, establishing the measured work is already sufficient to exceed the40FPS budget; unknown native/browser causes remain unresolved. Main output is the largest rolling render part; RTT/terrain/crowd/group timings remain nested context. Compact explanation, contributors, heartbeat/gap timestamps and uncertainty are visibly readable. Source-backed controlled membership proof plus these native equal sample totals verify the accounting repair. Cold loading included excluded multi-second intervals and one UI read timeout; no steady-state startup attribution is claimed. A stale minify-button locator was resolved from fresh AX state; no repeated hidden inputs or source setters were used. No new full world report was captured; ignored session visualization post-repair-compact.png/txt are the direct evidence.

The root scene was normally parked and actually viewed Main Menu/Continue19:42 with page60FPS/noGPU context. The preflight18:40:26UTC to post-park18:43:03UTC envelope is2min37s, including preflight/receipt and17.7s menu processing; do not claim an exact two-minute run. Direct building handoff16037 and town16038 were followed by16039 correcting the estimated timestamp envelope and wrong handoff-sequence citation. Other servers, campaigns, positions and unrelated work remain untouched. Full attribution remains open because the validated small OS recorder was denied and the Chromium tracing URL is security-policy blocked; next requires an approved accessible independent trace/equivalent evidence, not fabricated attribution or renewed routine user permission.

Independent trace capability qualification, 2026-11-07: the installed CPU.Light profile requests1,634 buffers of1MB plus its event collector. A disposable custom scheduler-only profile was therefore validated with64buffers of256KB (16MB requested), ProcessThread/CSwitch/ReadyThread and no stacks/GPU providers, following Microsoft's SystemProvider/custom-profile documentation. A unique-instance, one-second harness with start/stop timeouts and owned-instance cleanup attempted recording at18:39:19UTC. Windows rejected start with0x80070005 Access is denied in102ms; started=false, no ETL or reader qualification resulted. Subsequent wpr-status reports not recording. Chromium's tracing URL was then denied by the browser protocol security policy; no alternate surface, raw CDP call or workaround was attempted. These are concrete OS/browser access limits, not missing user authorization. GG-682 cannot gain independent native/driver causal evidence through those two routes under the current access. Keep current measured costs and unknown intervals visible; an approved accessible tracing surface or administrator-supplied bounded trace is needed for that path. Disposable profile/harness/receipt remain outside tracked source in this session's visualization directory.

Page-clock continuation, verified 2026-11-07: Measurement details and the selectable report now expose performance.timeOrigin in epoch milliseconds, snapshot page milliseconds and the last completed frame's page milliseconds. Epoch = origin + page time supplies a correlation reference for independent traces; clock precision and cross-tool alignment still require verification. This metadata never assigns a native, GC, driver or presentation cause. The native Main Menu report directly read origin1794076484130.700, snapshot41436.600 and lastframe41433.500, with61summary/matched intervals at16.7ms. Fifty affected tests pass; three scoped paths have zero errors/zero suppressed diagnostics. A scoped advisory pass found both production headers current and left eight dependent headers untouched; owned diffs and preserved CRLF checks pass. Root rendered the previous milestone in Planmap and verified Back to Planmap. Windows recorder profile discovery confirms CPU, GPU and DesktopComposition are available, but no recording or independent causal correlation has been performed. Next qualify a bounded independent recording and its reader before another slow-world capture. Full residual attribution remains open. Current owned primary server uses the isolated cache and session52882; game remains normal Main Menu/Continue18:33. The earlier server3044 was exactly identified before its replacement; no peer process changed.

Verified: 2026-11-07. The new early message hook is now verified below 40 FPS in Olma/Briarlinvil. The native monitor readout showed 20 matched intervals averaging 48.3 ms: rendering/submission 23.2, other page work 21.8, browser rendering 0.1 and uncovered 3.1 ms/frame (rounded parts). Exclusive named page work included the previously missed MessagePort callback at 11.7 ms/frame, GroundAgents.tsx timer step at 4.5 and riverLiveClient worker-reply handling at 2.8. The monitor reported covered elapsed work alone at 45.2 ms/frame, above the 25 ms/40 FPS budget. GPU 11.73 ms remains overlapping rolling context. These observations establish timed callback contexts, not CPU-core saturation or an FPS gain.

The native run used normal latest Continue and no actor movement, source setters or profiler. Root announced the passive non-comparison readout in Agora15998/15999 while handoff confirmation was still unread. Later-recovered16000 explicitly reports the building operator parked at18:30 with canvas count0 before15998; it corroborates that parked boundary but does not turn this into a matched benchmark. The preflight clock was17:31:31UTC and the post-park receipt clock17:34:16UTC, a2min45s envelope including preflight and receipt work; do not claim an exact two-minute capture. Root actually observed normal Main Menu with Continue18:33 afterward and reported that boundary in16001/16002 and16017. Other operators' inputs, servers and saves were untouched. Copy was requested in the world, but no selectable textbox matched, so the new full report was not captured. The actual monitor text is retained in ignored slow-world-bridge.json.

That readout exposed a separate logical defect: its frame summary included21 intervals/53.8 ms while the matched account included20/48.3 ms. FrameStats anchors its one-second membership at the last completed frame; attribution was instead aging membership against the later snapshot poll time. Between draws, an older interval could leave only the account. A regression reproduced9 FPS-window samples versus8 accounting samples before repair. PerfSession now uses the same completed-frame anchor for live accounting while preserving stopped/hidden wall-clock expiry. It does not subtract or relabel unknown time. The rendered controlled-clock fixture verifies9 intervals and111.1 ms in both summaries, with20.0 ms rendering and91.1 ms still explicitly uncovered. This is synthetic accounting proof without a game, GPU scene or CPU burn.

The opaque native chunk was also inspected at its served registration line: its actual callback is performWorkUntilDeadline. MessagePort labels now include an observed function-name data property and the existing source location. Metadata getters are never invoked; unavailable names keep the source-only fallback. The real-React browser fixture directly displayed performWorkUntilDeadline in its measured message label. Worker labels, listener identity, native delivery and application errors are preserved.

All128 focused tests pass across perfSession, pageWorkProbe, pageMessageBridge, rendererProbe, frameAttribution and slowFrameDiagnosis; all four changed paths have zero scoped errors and zero suppressed diagnostics. The standard advisory pass found the session header current but twice failed to open the owned message header with Windows UNKNOWN. The target was repaired using the sync tool's own public graph/summary/placement functions and writeFileWithRetry; it succeeded on its first asynchronous write, verified the header current and asserted all bytes outside the header unchanged. Unowned dependent headers were not written. Source EOLs and owned diff checks pass.

Final source is live on5192 through the normal verification configuration. This session's primary server and disposable fixtures now use separate ignored optimizer cache directories rather than sharing the mutable default cache. No global launcher or peer-server configuration was changed. After normal reload, the native selectable report was read:60 frame-summary samples and60 matched intervals both average16.7 ms, with the readable performWorkUntilDeadline label at0.4 ms/frame exclusive. The game remains Main Menu/Continue18:33, no3D context or profiler; the previous slow-world figures are not claimed as a new post-repair performance benchmark. Ignored aligned-native-report.txt, matched-window-proof.png/txt and named-message-proof.json retain the relevant proof. Temporary fixture tabs/server were closed/stopped.

GG-682 remains open for the residual JS/native/browser intervals. The current JS Self-Profiling proposal defines sample timestamps and optional stack ids, not a normative native-phase/GC cause field (https://wicg.github.io/js-self-profiling/); missing stacks must not become invented GC or driver attribution. Windows recorder status was read and reported not recording; no OS trace was started. Next provide a page-clock/epoch reference for independent trace correlation, then obtain bounded native evidence where needed. Workflow follow-ups WF-G385 and WF-G386 cover acknowledged inbox cursors and concurrent optimizer-cache ownership. Routine verification remains authorized; no Mira-save or new user-permission hold is active.

### Cached React scheduler callbacks are now hooked before registration

Verified: 2026-11-07. The sampled React candidate led to a specific coverage defect. index.tsx imports ReactDOM before App; App installs the full renderer probe through a dynamic import. The installed scheduler assigns MessageChannel.port1.onmessage during module evaluation. pageWorkProbe intercepts later registration but cannot retroactively wrap that already assigned native slot. A focused native-style port regression proves the old callback still delivers with its original receiver/event/identity yet produces no timing; a later registration is timed. This is a measurement gap, not a claim that React is the dominant runtime cost.

A controlled real-React browser fixture confirms the actual consequence. With the hook installed after ReactDOM imports, three transitions reach rendered count 3 but no message work is reported. Installing the hook before those imports produces eight callbacks and 27.2 ms total elapsed message work in that first controlled run. The final thin bridge reproduces the result: the late variant reports nothing, while the early variant reports eight callbacks and 27.8 ms after the same three transitions. Each fixture renders at most four controlled 6 ms component executions, loads no campaign or GPU scene, and is not an FPS-gain comparison. Temporary tabs and port5196 fixture server were closed/stopped; ignored react-message-bridge.json and react-message-bridge.png retain the result.

Vite now injects earlyPageWork.ts before the main module graph in development HTML. That entry imports only pageMessageBridge and the existing small pageWorkProbe; it imports no React, Three.js, game registry or overlay. Before the full tracker connects, the hook preserves native delivery and performs no execution clocks or reports. rendererProbe then connects its existing exclusive-timeline reporter to the same hook rather than installing a duplicate wrapper. Existing native handlers are neither replayed nor reordered. The bridge installs once, preserves bypass and current-owner disconnect behavior, suppresses reports if measurement is disabled during a callback, and contains diagnostic failures. Production builds do not receive the injected entry; the renderer/overlay lazy boundary is preserved.

All 42 focused tests pass across pageMessageBridge, pageWorkProbe and rendererProbe. Six scoped paths report zero errors and zero suppressed diagnostics. Tests cover early registration with late reporting, duplicate installation, listener removal/once, bypass without clocks, stale disconnect ownership including reuse of the exact same sink object, callbacks disabling measurement and thrown application/diagnostic errors. One scoped advisory pass updated the two new production headers, left the renderer header unchanged, skipped tests/Vite outside its graph and left eight unowned dependent headers unwritten. HTTP checks prove the corrected single-/Aralia/ early-module URL precedes both the game entry and Design Preview entry, returns JavaScript with HTTP200, and does not enable JS sampling by default. Loading the production configuration through Vite's own loader confirms both the early-hook and optional-sampling plugins are absent; no full build was run.

The primary game was actually Main Menu with Continue Journey 17:45 before its owned server restart and after its normal reload. The native selectable full report was read successfully in this main-menu-only verification: 60 matched intervals at 16.7 ms/frame, 1.0 ms outside-page work, including MessagePort message: chunk-GUQHL3N7.js:150:33 at 0.4 ms/frame exclusive. That above-40 page window proves live bridge/report integration; it is not a below-40 World3D measurement, an established React share in the game scene, or a performance gain. Ignored native-early-message-report.txt retains the native report. The final reused-sink ownership guard was then activated and the Main Menu was viewed again at 60 page FPS with the same 17:45 Continue row. No 3D scene, profiler, actor movement or save replacement was used. Primary5192 remains available; other operators' servers and source work were preserved.

Next obtain a bounded passive below-40 World3D readout of the newly timed message callbacks after the building operator's current native window ends, then pursue whatever residual intervals remain. The user already authorized routine activation and verification; this is shared-GPU coordination, not a user-permission or Mira-save hold. GG-682 and full causal attribution remain open. Do not convert missing samples, callback elapsed clocks or uncaught browser/driver work into invented causes.

### Optional non-CDP stack sampling now supplies native uncovered-interval evidence

Verified: 2026-11-07. GG-682 now has a working independent evidence path rather than only a browser/driver evidence request. The browser's JS Self-Profiling API was verified in a disposable origin: a 200 ms request stopped after 206.3 ms and returned 11 actual samples, with the browser reporting a 16 ms interval. This does not use raw CDP profiling. The primary sources are https://github.com/WICG/js-self-profiling and https://wicg.github.io/js-self-profiling/; the installed browser accepts the legacy Document-Policy: js-profiling header. Do not assume newer proposed policy modes are available.

The tracker now offers an explicit diagnostic reload and a one-second JS sample under Investigate uncovered JS. Vite grants the document policy only when perfSampling=1 is requested; HTTP checks prove the default document has no profiling policy. The document retains its opt-in if normal client-side game navigation changes the query. Normal sessions never construct the sampler. A run requests at most 512 samples, stops on its deadline, buffer-full event or document hiding, and bounds the stop-result wait to 250 ms. Delayed main-thread delivery can delay the deadline; actual start/end and the browser's real sampling interval are reported. No sampling data is uploaded.

jsSelfProfile.ts correlates sample timestamps with up to 128 observed uncovered intervals collected from the timeline's top-five holes per poll. It lists bounded stack groups, excludes URL queries, guards cyclic stack links, rejects out-of-window timestamps, expires results after 30 seconds and prevents a late timed-out result from overwriting a newer capture. Late browser reports can revise the gap classification. Stack samples are instants, never CPU milliseconds or an excuse to subtract unknown time. Browser-served locations are not translated through source maps. Missing stacks and unsampled intervals remain unresolved. The compact diagnosis shows the leading sampled stacks outside disclosures; the selectable report and optional details expose the longer list, including after rolling FPS recovers. Optional controls follow the mandatory diagnosis so expanding them cannot precede it.

A controlled source-backed fixture with bounded Promise work caught the previously unwrapped uncoveredPromiseContinuation function. The final rendered readout reported 113 samples during 11207.6–12215.9 ms, 29 samples inside 9 observed gaps and 9 missing-stack samples. It also exposed the profiler/tracker's own sampled work, rather than hiding diagnostic overhead. This is fixture evidence, not an Aralia performance gain. The DOM-only fixture used no GPU or campaign, stopped its controlled work after 2.5 seconds, and its tab and disposable 5196 server were closed/stopped.

Root then used the normal latest Continue on primary 5192, with the other operator confirming their 5194 scene parked. Olma Crane/Briarlinvil mounted normally. Cold scene startup included excluded multi-second intervals; the retained alert now has direct native proof, including a 3960.6 ms interval with 3167.0 ms callback context. These startup values are not steady-state costs, and their shader, native and geometry shares are not established. After warm-up, one explicit native sample ran at page-time 142515.1–143580.2 ms: 68 samples, actual 16 ms interval, 10 samples inside 9 observed uncovered intervals, one missing stack. Observed stack paths include React commitBeforeMutationEffects/commitRoot, World3DScene ChunkPieces, GroundProps/composeTiltedRotationV1/setFromAxisAngle, React diffProps and PerfOverlay/DetailSection work. These are concrete candidates for the remaining JS coverage investigation, not measured time shares or established dominance. The prior render/submission bottleneck remains supported independently by matched elapsed timing.

The native selectable report textbox became visible after copy, but its value read timed out; do not claim that new report text was captured. Native monitor text and exact sampler output are retained in ignored .agent/scratch/fps-01a1b2ef/native-js-sampling.json. The native game was then normally parked: Main Menu with Continue Journey 17:45 was actually observed; perfSampling was removed, restoring the default document policy. GPU handoff15961 returned the lane to the town operator. No actor movement, chronicle deletion, other-server restart or unrelated source edit occurred. Primary verification server86280 remains available.

Final focused checks: 88 tests pass across jsSelfProfile, slowFrameDiagnosis, PerfOverlayMinified and perfSession; seven scoped paths report zero errors and zero suppressed diagnostics. Tests cover overlapping gaps, malformed/cyclic traces, bounds, constructor/policy failure, single-run ownership, buffer-full cleanup, unresolved/late stop results, expiry, no double subtraction, report retention after FPS recovery and mandatory-card ordering. One advisory sync updated four owned production headers, skipped two tests and Vite outside its graph, and left seven unowned dependents unwritten. Next investigate the sampled React/cached scheduling, chunk/prop and tracker paths with matched evidence. GG-682 stays open: this sample does not identify every missing interval, scheduler delay, driver wait or presentation cause, and no same-view speedup is claimed.

### Native costs verified; final tracker and retained-stall evidence live

Verified: 2026-11-07. This checkpoint supersedes the activation and Mira handoff holds below. The user authorized a fresh game; root created Olma Crane through ordinary new-game controls and entered Briarlinvil. No chronicles were deleted. The dedicated tracker handle cleared the actual atlas Begin button, verifying native control reachability. Other operators' campaigns, servers and source work were preserved.

With the other 3D scenes confirmed parked, the native tracker showed 32.5 FPS and 31 matched intervals: 31.0 ms/frame = 22.7 rendering/submission + 5.0 other page work + 0.0 browser rendering + 3.3 uncovered. The measured 27.7 ms alone exceeds the 25 ms/40 FPS budget. Rendering/submission is the largest measured cost. GPU 11.74 ms is separate rolling context, not an additional frame share or proof that rendering callbacks represent CPU-core saturation.

The individual effects are now readable natively: render-to-texture 4.58 ms/2 submissions, PostProcessing 0.31, SMAA edges/blend about 0.12 each, GTAO 0.12, mirror copy 0.07 and SMAA weights 0.06. Terrain measured 2.4 ms/52 submissions and crowd 1.7/216. These are nested conditional rolling means, not additive matched-frame shares. An initial startup GTAO spike of 76.7 ms did not persist; it is not the steady-state bottleneck. Different campaign, camera, viewport and host conditions prevent an FPS-gain comparison with the original Mira observation.

The normal copy action exposed a selectable full report while browser clipboard writing remained pending. Its later window read 21.4 FPS: 47.5 ms = 26.7 rendering + 14.1 other page work + 0.1 browser + 6.6 uncovered. Every submission group was accessible, including RTT 5.445 ms/2 calls, buildings 1.864/199 and building shadows 0.800/122, as separate nested context. The native report proves access to individual effects and complete group detail; it does not establish a batching benefit. Unknown browser/driver/presentation time remains explicitly unknown, with interval timestamps, observed pending-rAF state, coverage limits and next investigation visible. Pending rAF is not a cause or an idle-time measurement.

Native long stalls exposed a real diagnostic gap: excluding a greater-than-one-second interval reset rolling FPS and hid its explanation. PerfSession now retains the completed slow interval for at most 10 seconds when current FPS is unavailable, including its timestamp and captured callback context. The alert clearly distinguishes recent evidence from live FPS and clears on recovery, reset, suspension or bypass. Root viewed the actual overlay render this branch in a DOM-only fixture with synthetic 1500 ms timestamps and an 80 ms callback; no CPU burn, GPU scene or campaign was loaded. The fixture tab and server5196 were closed/stopped. Proof capture: ignored .agent/scratch/fps-01a1b2ef/retained-proof.png. This is rendered branch proof, not a native performance measurement.

The final wording labels conditional render parts as ms/present sample and scene spans as ms/recorded span, both separate rolling windows. Legacy pacing text no longer asserts a monitor measurement, display wait, or spare frame capacity. All 110 focused tests pass across perfSession, diagnose, slowFrameDiagnosis and PerfOverlayMinified; all seven changed paths have zero scoped type errors and zero suppressed diagnostics. The prior advisory sync wave left production headers unchanged and unowned dependents unwritten; later wording edits change no exported signature. Owned diff checks pass.

Only the exact owned primary Vite process was restarted. Verification-no-watch server5192 now compiles the final retained alert and timing labels; root reloaded the original tab and observed Main Menu with Continue Journey at 17:17. The game remains parked and the native GPU lane was handed back to the town operator in Agora15919/15933. No raw CDP profiling, geometry batching, quality reduction or gameplay optimization was performed. The compact diagnostic capability is qualified; complete causal attribution of the uncovered browser/driver intervals remains an explicit evidence limit, not a completed optimization or a claim of zero unknown time. Global gap GG-682 owns that remaining causal-attribution work; use timestamp-correlated browser/OS evidence through a bounded non-raw-CDP method before claiming a specific driver, scheduler or presentation cause.

### Fresh-game verification authorization and initial activation receipt

Verified: 2026-11-07. The user explicitly directs coordination, live activation and remaining-cost verification, then releases the Mira-preservation constraint and authorizes a fresh game, including clearing chronicles if needed. Unrelated code and operator work must still be preserved. Earlier Mira hold instructions in the receipts below are historical and must not block this current objective. No chronicle deletion is needed merely to begin a new legend.

Root rejoined Agora as codex-fps-01a1b2ef/session 01a1b2ef-cb75-7f02-8e8a-12f380ce8e52. Final tracker source hashes remain exactly the qualified d54d7388 overlay, 8cbe36ed render-work probe and 745e2b29 diagnosis. Both current 5192 and the other operator's fresh 5194 route compile the free-position handle and material-name split. Direct native inspection of this chat's original 5192 Main Menu confirms the actual final handle is already mounted; activation is no longer pending and no server restart was used.

Root dismissed the ordinary Ollama information pane, selected Begin a new legend, used the ordinary Auto-Fill control and finalized Olma Crane, a level-1 centaur wizard. Briarlinvil (4.1k inhabitants) is selected in the newly generated atlas; the old Gusenbergen name is not present in that atlas, so no comparison to the old scene is claimed. The final tracker physically covered the atlas Begin button. Moving its dedicated handle left with 16 focused arrow-key presses clears the actual control; the subsequent ordinary Begin advances to the opening. This verifies native free-position control reachability, not just the earlier fixture. No old save, actor setter or imported campaign was used, and no chronicles were deleted.

Opening reports the configured Ollama model unavailable and offers the game's normal Continue to World action; root selected it. Other operator separately prepares Tamsin on 5194, while building5193 is parked. Root has informed the operator of a bounded own-5192 native readout. A single active 3D lane is preferable for comparison, not another permission gate: if concurrent GPU residency is unconfirmed, explicitly retain that context and do not claim an isolated benchmark or FPS gain. Their server/input/source work remains untouched. Next inspect the actually mounted fresh world, read individual effect/submission/operation costs and retain browser-delivery gaps as evidence questions, never invented idle/GPU causes. Full goal remains open.

### Every measured full-screen effect stays accessible below 40 FPS

Verified: 2026-11-07. Source audit found that both compact supporting context and its report exposed only the three largest submission groups. Splitting the native QuadMesh bucket could therefore hide smaller effects behind buildings and shadows. slowFrameDiagnosis now adds a compact line with every observed unnamed QuadMesh helper, its existing material name where available, elapsed ms/frame and fractional calls/frame. Positive values below 0.01 ms are labeled below that limit, not rounded to zero. This is nested render context, never extra additive frame time. The copied slow-frame report also includes every measured submission group with the rolling frame count and precise costs, including non-full-screen groups omitted by the compact top list.

The new regression puts GTAO and SMAA weights below three larger scene groups, verifies both remain visible, and confirms all six supplied groups reach the report. All 27 diagnosis tests pass; both scoped paths have zero errors and zero suppressed diagnostics. Root viewed the final full-screen cost line in the actual compact fixture while it was running below 40 FPS. Its synthetic BoxGeometry object with a SMAA-named material stays a normal submission: a material name alone does not classify an object as full-screen. Tab32 and disposable server5194 were closed after this final bounded run. Together with the earlier three-suite wave this is 41 distinct focused tests, not 40+27 independent cases; five distinct source/test type paths are clean. Native costs for the new material-name split and actual merchant free-position replay remain pending the owner's normal adoption. No game, effect, save or primary-server change occurred.

### Free-position tracker and named effect metadata verified in isolation

Verified: 2026-11-07. The tracker now has a dedicated PERFORMANCE handle for pointer dragging and focused arrow-key movement in 32 px steps. Only the diagnostic portal moves: the game viewport, scene, saves and gameplay state are untouched. Its existing dock button clears free placement and resumes preset cycling. Bounds keep the handle reachable; moving downward shortens the scrollable tracker above the playing command strip. Window resize rechecks placement. Movement is bound to this handle, leaving diagnosis text selectable and preserving the tools, minimize/maximize, mandatory slow explanation and single-primary-pointer ownership. This does not assert a universally unobstructed position on every screen.

Root reproduced a blocked Sell button in the actual compact source-backed fixture. After free positioning, left resident, center and right Sell fixture buttons all incremented normally while the diagnosis remained visible at 27.8 FPS. A separate first read happened after synthetic work stopped and therefore did not prove the slow-state requirement; the second bounded eight-second run explicitly verifies it. Pointer drag subsequently moved the header downward, and keyboard movement/dock reset are covered by focused tests. This is a save-free control-reachability proof, not native merchant replay or an FPS gain. Both bounded runs stopped, tab31 and the disposable 5194 server closed; native 5192 received no input, save, refresh or server action. The operator's newer 10:26 save and eleven exact whole-group reload record supersede all older checkpoint references.

RenderWorkProbe also reads existing material.name for otherwise unnamed draws, retaining observed class/type identity. Installed Three names its GTAO, SMAA edge/weight/blend and PostProcessing materials; no effect setting, geometry or shader changes are needed to distinguish them. Each name is bounded to 80 characters and read defensively; explicit perfGroup/object names retain priority. The fixture visibly separates NodeMaterial (GTAO) and NodeMaterial (SMAANode.weights), without treating synthetic costs as native costs. Actual effect shares inside the native seven-QuadMesh group still require adoption/readout.

Validation: 40 focused tests pass across slow diagnosis (26), render-work probe (7) and existing compact-panel behavior (7). Four scoped type paths report zero errors and zero suppressed diagnostics. Overlay CRLF endings are preserved and its diff check is clean. No exported signature or import changed, so no dependency-header wave is required. Native owner message 15634 has the source-ready notice. Next adopt these two diagnostic changes through the owner's current normal saved workflow, replay actual control reachability and read the individual effect names/costs; continue investigating residual browser-delivery intervals. Full goal remains open.

### Native identity adoption and panel obstruction verified

Verified: 2026-11-07. Operator messages 15482 and 15514 supersede the earlier pending-adoption state below. Controlled normal Save/Main Menu/full reload/newest Continue adopted the identity fallback without changing accepted Mira feet, keeper/family/memory, stock, purse or earned payments. The formerly anonymous group is now observed as unnamed QuadMesh / BufferGeometry / NodeMaterial: seven submissions in those windows, about 5.0–5.8 ms elapsed CPU/frame. This establishes the observed full-screen helper class, not the individual postprocessing effect identities or GPU causation. It must not be treated as the earlier nine-submission sample or a matched performance gain.

One paused-shop native window has 28 matched frames averaging 35.3 ms = 32.3 render + 0.9 other page work + 0 browser + 2.1 uncovered; GPU 11.2 ms is concurrent rolling context. Site-building is 9.5 ms / 539 submissions and its shadow group 2.7 ms / 420. A later window has 37.6 ms = 32.3 + 1.1 + 0 + 4.2; camera, host load and rolling scopes prevent a matched comparison. Expanded operation details actually show App hooks/derived state 0.4 ms/call, p95 0.7, six calls/2 s; NPC selector 0.2 ms/call, p95 0.3; location selector rounds to 0, p95 0.1. These per-call values are not additive per-frame shares. Draw 646 objects to output is 24.8 ms/rendered frame in that readout. A separate later 18-frame window is 57.6 ms = 45.3 render + 10.8 other + 0.1 browser + 1.3 uncovered, GPU 15.5 ms context. Submission/render elapsed remains the principal measured budget overrun; React selectors do not account for it in these observations.

Operator 15561 confirms a tracker usability defect: the right dock covers merchant Sell/Leave, so an attempted sale does nothing; moving left exposes it and permits the ordinary transaction. Left covers resident name chips, while center can obscure windows. No fixed dock is universally clear. A tracker-only free-position control should retain the mandatory diagnosis, text selection and existing tools while allowing the operator to place it in an actually clear area. It must not move/remount/resize the game or alter saves, goods or input outside the dedicated handle. This is the next UI repair, with rendered controls-behind-panel verification required. Individual full-screen effect identity and uncovered browser-delivery causes remain investigation work.

Latest coordination is newer than the old 03:58 checkpoint: the native owner reports completed market travel and a new normal save after 16:45 campaign time, plus a source-backed Cora conversation, on adopted server 8162. Preserve that owner's current state; never restore earlier counter feet or ledgers from these historical FPS receipts. Root revalidated the compiled isQuadMesh marker on the current 5192 route and sent message 15625; it has taken no game input, save, reload or server action. Extra peer review canvases were closed/reopened between historical samples; no FPS gain is inferred from that changed residency. Full goal remains open.

### Unnamed draw identity exposed in source; native adoption pending (historical)

Verified: 2026-11-07. The render-work probe now keeps explicit ancestor perfGroup and object-name labels unchanged, and gives unnamed submissions their observed object / geometry / material types. Each metadata field is bounded to 80 characters; material arrays are labeled as arrays without enumerating them. This distinguishes otherwise anonymous draw classes without assigning an unmeasured game role. Optional metadata getter failures retain the available identity and cost; native receiver, arguments, return values, exceptions, nested timing, shadow labels and the existing group cap remain unchanged. No geometry batching, quality reduction, movement, save or scene behavior change was made.

Validation: 34 tests passed across the render-work and renderer-probe suites. Scoped typecheck for the two changed files reports zero errors and zero suppressed diagnostics. The initial sandboxed typecheck could not write its ignored scratch-junction config; the same ordinary scoped command succeeded with filesystem access. This is source-level proof only: cached native server 80685 has not yet adopted these fallback labels. Its nine anonymous submissions cannot be named from synthetic test objects.

Operator message 15437 supplies a later actual native sample after the 03:58 normal reload: 26 matched frames average 37.2 ms = 28.5 render + 5.0 other page work + 0 browser + 3.7 uncovered, at 26.9 FPS. Site-building is 8.4 ms / 539 submissions; unnamed remains 4.7 ms / 9; shadow is 2.2 ms / 420. GPU 11.0 ms is concurrent context. The below-40 top list now actually shows React sync: App hooks and derived state at 0.1 ms/frame of exclusive page work; current-location/current-NPC selectors are not individually top-visible. Pending RAF intervals of 10.6 and 9.4 ms describe observed state, not causes and not additional additive work. These are rolling native observations, not a matched before/after gain.

Rendered identity proof: an isolated eight-second fixture uses the actual render-work probe, session and compact overlay with synthetic object draws. Root viewed both long labels wrapped without truncation: unnamed QuadMesh / BufferGeometry / NodeMaterial, and unnamed Mesh / BoxGeometry / MeshStandardMaterial. Installed Three retains type Mesh on QuadMesh, so the explicit isQuadMesh flag supplies that observed distinction. These synthetic objects do not identify Mira's actual anonymous submissions.

The first render exposed a logical contradiction: the headline said No named cost yet while group timings were visible below. A new regression failed before repair. slowFrameDiagnosis now uses the largest measured object-submission group as nested headline context when pass samples are absent, and shows matched render time as a contributor rather than discarding it when the rolling CPU clock is empty. All 24 diagnosis tests pass after repair; the two changed files have zero scoped type errors or suppressed diagnostics. Root viewed the repaired compact card at 29 FPS: measured QuadMesh 20.0 ms, matched render 33.1 ms and a still-explicit 1.4 ms coverage gap. Timings are deliberately synthetic, not a native performance gain or proof of GPU work. Both fixture tabs and their disposable 5194 server were closed; primary 5192, Mira and campaign storage were untouched. No exported signature or imports changed in this diagnosis repair.

Next: coordinate normal positive-save/reload adoption with Mira's owner, then read the formerly unnamed groups and full operation detail. Continue investigating uncovered intervals without claiming that pending RAF proves idle time or GPU/driver waiting. The full explanation goal remains open.

### Native rendering exceeds the 40 FPS budget; unnamed submission identity remains open

Verified: 2026-11-07. Operator15427reported an idle modal window after the80685adoption at31.4FPS, with31matched intervals averaging32.0ms:28.5render callback/submission +1.1other page work +0browser +2.4uncovered. Render submission alone exceeds the25ms/40FPSbudget. Its context rows show main21.4ms, shadow6.8ms, before-draw1.9ms and GPU11.0ms. Pass/group/GPU rows are nested or separate rolling samples, not an additive reconstruction of that matched timeline; do not sum those context means into32.0ms or infer CPU-core saturation from elapsed callbacks.

The largest named object-submission group in that native readout is site-building8.3ms/539submissions, with its shadow group2.3ms/420submissions. These are measured draw-method elapsed costs nested inside rendering, not a triangle-share guess or proof that every building surface can be batched safely. Another unnamed group costs4.8ms/9submissions. Source inspection confirms renderWorkProbe.groupName currently resolves only ancestor perfGroup/name and otherwise returns unnamed object. Object type/geometry/material identity is not yet exposed there. Investigate that metadata next without guessing whether the nine submissions are trees, terrain, postprocessing or another object class. No geometry batching, quality reduction or movement behavior change was made by FPS.

The same operator reported15.8ms of observed pendingRAF in a gap, so queued-state data is present natively. Named App/query costs were not visible in the top list; absence there is not zero cost or proof of their native operation values. A later WorldCell camera window reported23.7FPS,46.1matched ms =32.1render +8.9other +5.0gap, GPU15.7context. Different cameras, rolling/matched windows and shared host load prevent treating these as a matched performance gain. Actual walking/component attribution, full operation detail and remaining browser/driver cause stay open. The initial user's21FPS/48.4ms is not the same benchmark state.

Operator15427/15433also verified initial-overhead counterMeet/Browse withoutToPlayer, then a camera roundtrip, at exact accepted feet426.3548289579954/482.4410332514482/Y3.446070742531749 on tile1378/0. A positive normal03:58Save/MainMenu and one fullreload/newestContinue followed; ledger1CPeach,29stock/1torch/purse2399 and family memory remain operator-owned. Root's strictly read-only originaltab1 observation in this thread instead saw phase=main_menu and a60FPSpage pill, with no full performance panel. No clicks, keys, navigation, viewport or save change occurred, and root did not assume that surface was the operator's active view. Prefer the scoped operator report over combining those distinct observations.

Root has verified the Planmap FPS source-milestone snapshot through its focused project-progress route, normal rendered prose, queued-state canonical link returning200with the actual heading, and Back returning the roadmap; its temporarytab25 is closed. That02:52UTCsnapshot predates the second compiled-adoption/readout above and never overrides current canonical/Agora evidence. Disposable native-cost-summary.json retains the bounded figures. Next expose the unnamed submission's observed object identity, read actual App/query operation samples during the owner's normal route, and obtain further delivery/browser evidence rather than declaring residual time idle. Full goal OPEN.

### Queued page-frame state and standalone bypass baseline verified

Verified: 2026-11-07. pageFrameProbe now records when its captured nativeRAF is requested and when its callback actually arrives. The bounded request/delivery interval is shared with page and active renderer timelines as existing animation-wait state. It does not fill coverage gaps, become CPU work, prove idle time, or identify why delivery was delayed. The meter cancels/clears pending state when its final user releases it, ignores hidden/invalid/bypassed observations, and records its own tick bookkeeping in existing probe clocks, excluding clock-call cost like the other counters.

The new bypass test exposed a genuine standalone-meter bug: bypass100→300 then resume350 produced125ms/frame by joining an unmeasured interval, instead of a fresh50ms interval. A reference-counted measurement subscription now suspends the page session and clears local frame/heartbeat/pending baselines on bypass; the first resumed frame starts fresh. The subscription is removed with the last meter user. This changes diagnostics only. Native frame scheduling/cancellation, game clock, movement, saved state and scene rendering remain unchanged.

Fifteen page,11timeline and23diagnosis tests pass after repairing that failure. Four host-lifecycle and one measurement-control checks also pass:54distinct cases in this slice,125distinct across this and the named-App wave. The final ordinary two-file scoped typecheck reports0errors/0suppressed in25.8s. One advisory wave updated the page source header, identified the test as outside its graph and left3unowned dependents untouched. Owned diff checks pass and source EOLs are retained.

A bounded automatic actual-source fixture records21matched frames at46.6333ms:44.5429known page work,0.0476browser rendering and2.0429uncovered. Its three largest gaps are3.8/3.8/3.7ms and each now contains the same observed pendingRAF duration. Unknown time is retained. A separate six-second visual run allows normal panel scrolling while below40; direct rendered inspection of Missing evidence shows queued intervals (including a7.6ms hole with7.0ms pending and a3.4ms hole with3.4ms pending) plus the explicit pending-is-state-not-cause footer. Its completed22frame reading is44.4182ms with1.4227uncovered;4.6/4.3ms gaps have matching queued state. These different fixture windows are not a causal before/after speed comparison; the earlier noisy53.7ms residual is not retroactively explained. Tabs23/24 and server80018 are closed/stopped. Disposable page-raf-summary.json preserves the proof.

Native first-wave proof is now current at15374: all three dock positions can clear selected controls, center is not universal clearance, honest minimize was clicked while already compact, and probe/HUD/React elapsed clocks were visible. Actual named-App and queued-state source still require later primary adoption before claiming Mira measurements. At15407root sent finalCURRENTREADY/FREEZEACK: all six served FPS/App paths are green, released and frozen for the owner's next controlled restart. The native owner15405/15408held a positive normalSave/MainMenu03:44 preserving the ledger/campaign. At15415/15416it qualified the normal-game building dependency cut, stopped only its exact47716process and started80685no-watch5192, then performed one normal main-entry reload/newestContinue and released the bounded source freeze. Root's correct-module HTTP audit before source maps found App named scope, renderer named sink, page queued state and page bypass lifecycle markers alltrue. This proves compiled adoption; native cost proof below remains bounded to the owner's actual observations. Root made no game input, save, reload or server action. Full goal OPEN.

### Named App work integrated; primary controls adopted with limits

Verified: 2026-11-07. The first source wave reached the primary server after the native owner15361/15362performed a positive normalSave/MainMenu03:23, controlled restart into its new81283no-watch session, fullreload and newestContinue. Root's read-only module audit at the correct /src/devtools/perf paths, excluding source maps, found center data-dock, honest minimize, explicit microtask and parallel task markers alltrue. This proves compiled adoption, not every native behavior. Owner15370then directly verified right→left→center→right docking. Center visibly covers shop buy controls; right clears buy, left clears sell/menus. The desktop dummy-edge fixture did not guarantee arbitrary native windows, and center is not claimed universally unobstructed. Owner15374later clicked the actual honest minimize control once below40 after fullreload. The panel was already compact, so no shrink delta is claimed; the full diagnosis remained and extra full controls were absent. Probe/HUD/React tool clocks were visibly present as elapsed context, not causal overhead. Native first-wave control proof is qualified by these limits.

The source freeze was explicitly released15361; root acknowledged15363and informed the owner before the next source-only wave. Four named-work files are now integrated under Agora11d3ffe4: App.tsx, rendererProbe, new namedSyncWork.ts and its tests. All original App/rendererSHA guards matched and both new paths were absent before any write; each write succeeded on its first attempt. App directly begins/ends its synchronous hooks/derived-state body and measures current-location/current-NPC queries, preserving hook call order, return/error behavior, JSX and gameplay. The no-import bridge remains inert without the lazy tracker, preserving GG611 intent. rendererProbe connects it to existing exclusive operation accounting and records bookkeeping costs. Descendant component rendering, commits/effects and interrupted bodies remain separate evidence, not invented App scope time.

Actual source checks pass105cases across five suites (named8, renderer28, timeline11, session35, diagnosis23). The final ordinary four-file scoped typecheck reports0errors/0suppressed in51.8s. One four-path advisory wave updated3source headers, left the test outside its dependency graph and did not write7unowned dependents. Original AppCRLF/rendererLF were preserved and owned diff checks pass. This ordinary actual-file result supersedes the historical scratch candidate's two unchanged imported diagnostics; no whole-repository check is claimed.

A direct-source real React fixture imports the actual helper and relies on automatic rendererProbe registration, with no manual fixture sink. It renders the two named scopes and reports16samples over the separate two-second operation window:15.0ms/NPC call and21.00625ms/inclusive body call. This run is noisy: ten matched intervals average108.3ms, with54.5known page work,0.1browser rendering and53.7uncovered. Named exclusive frame shares are NPC13.5ms and parent residual5.41ms; these frame shares are not additive with inclusive per-call means. The document was visible/nonhidden. Direct rendered inspection confirms names and the retained large gap; it proves automatic instrumentation, not actual Mira cost, a speed regression/gain, CPU saturation or a driver explanation. Completed tab22/server12701 are closed/stopped and all four source leases are released. Disposable named-source-summary.json preserves the receipt.

The noisy run exposes another observation omission: pageFrameProbe schedules its own captured nativeRAF without recording request-to-delivery state, while rendererProbe records waits only for callbacks that draw measured scenes. Thus page-only gaps can display0pending RAF despite the meter awaiting its own callback. Next add the page meter's exact request/delivery interval as observed state and test cancellation/hidden/bypass/lifecycle; never claim it is CPU work or the delay's underlying cause. The53.7ms residual remains unresolved. Native walking React consumer cost still needs the named-source wave's coordinated adoption and actual observations.

Latest state is owner15370/15371's normal03:29save/fullreload/newestContinue after an ordinary Torchsale and buy: stock29→30→29, player1→0→1, purse23.99→24.00→23.99, with new paid1CP/received1CP receipts and keeper/family memory retained. An overhead/unmounted-body readiness refusal resolved through normal ToPlayer/settling before physical Browse; no override. Root made no primary browser, movement, transaction, save, reload or server action. Green named-source packet15373asks for next owner-controlled normalSave/pause adoption after its current continuity checkpoint; source is ready, native named-work data is not yet claimed. Full goal OPEN.

### Thin named synchronous-work bridge qualified in scratch

Verified: 2026-11-07. Browser React updates and scheduling remains a scheduler/file-level label, not component attribution. The next independent experiment uses a thin no-import producer bridge; the lazy renderer probe would connect it to existing PerfSession.recordOperation, not a second timeline. It is unconnected and uses no measurement clock before the tracker loads, and bypass skips clocks while preserving one application call. Fixed call-site labels are capped at160characters; the helper owns no sample buffer, timer or React state. Standalone strict typing reports0diagnostics, with0static imports. The transformed module is766bytes minified/388gzip; this is a module observation, not a full production bundle qualification. It preserves the intent of App's GG611 lazy tracker boundary.

Eight bounded semantic/accounting checks pass: exact return/error identity, execution intervals/idempotent end, bypass with no clock calls, synchronous-only Promise return handling, failing diagnostics, owner-aware release and stale-token rejection, enabled/clock/overhead failures, and narrow-child/aggregate overlap removal through the actual existing timeline. A deterministic50ms interval containing30ms named synchronous work reports child NPC15/location5/parent residual10; a broad50ms React browser report contributes only the remaining20. Numerical coverage is not a named root-cause proof. Application hooks remain direct calls; a begin/end pair surrounds the synchronous App hooks/derived-state body, while ordinary location/NPC queries can use the measure helper. Descendant component rendering, commits/effects and interrupted bodies are explicitly outside that scope.

Guarded candidates for App.tsx, rendererProbe and new namedSyncWork.ts are saved in ignored named-integration-candidates.json; no served App or new helper source was written. Repository-config compiler-host typing reports0in-scope diagnostics and2imported-file diagnostics. Exact path/start/code/message comparison against unchanged sources found0new imported diagnostics; the existing imported results are retained in named-work-types-summary.json. Do not describe this as zero-suppressed whole-app typing or actual integration.

A bounded real React fixture deliberately spends6ms in its synchronous body plus15ms in an NPC-query function while a35ms animation workload holds the page below40. The22matched intervals average44.4545ms;42.9773ms is known page work,0.0864browser rendering and1.3909uncovered. Named exclusive frame means are NPC5.4591ms and parent residual2.1909ms, while the separate two-second operation window contains17samples averaging15.0059ms/NPC call and21.0353ms/inclusive body call. These clocks/windows are distinct and not additive. Direct rendered inspection shows the named selector and parent residual in the compact mandatory diagnosis. This proves measurement capability with synthetic work, not which Mira consumer is expensive. Fixture tab21/server2618 are closed/stopped; named-work-summary.json preserves proof. No raw CDP profiler.

Native coordination is newer than earlier entrance checkpoints: operator15343/15346reports the actual Aldric counter interaction, one1CPtorch purchase and newest03:03fullreload retaining29shop stock,1player torch,23GP9SP9CP, keeper/room/openleaf and memory. Current merchant UI pauses the clock. Root acknowledged this exact current state and proposed owner-retained controlledSave/pause/restart/adoption at15344. Parent15350then explicitly requested current source-ready/freeze confirmation while its new actual-trade-account source96tests passed and types ran. Root immediately acknowledged15351: served145-case perfwave remains green/unchanged and frozen; new named-work/App research stays only ignoredscratch. Parent keeps all native/server/latestcampaign control; no transfer is claimed. Controlled adoption depends on its normalSave/MainMenu plus current building source readiness; restart/Continue/rendering are not yet proven. Hold served App/perf additions throughout the acknowledged window until owner release. Then guarded named-work integration/ordinary checks/native walking measurement remains next. Do not restore oldfeet or alter movement cadence on a source inference. Full goal OPEN.

### Explicit microtask coverage and reachable compact controls integrated in source

Verified: 2026-11-07. The six guarded application/test candidates are now applied under real Agora lease4b488236. Every original SHA matched before the first write and every write succeeded on its first attempt, preserving prior contents/EOL. Source-only work was separated from native adoption after inspecting actual primary process22836: its exact command uses verification-no-watch and the owning selectMainAppWatchOptions implementation returnsnull, disabling the filesystem watcher. This permits the user's authorized reversible unowned perf-source edits without a live hot reload. FPS notified town-life before applying and retained zero Mira/browser/reload/server control. Earlier source-only clarification is superseded by this verified isolation decision; native adoption still belongs to town-life. No save/feet/gameplay cadence/quality change.

timerWorkProbe now also observes execution of explicit queueMicrotask callbacks and rendererProbe installs it on the existing exclusive page timeline. Native deferred order, callback receiver/values, validation/errors, bypass and pending-after-uninstall behavior are preserved by focused checks. No Promise prototype changes. Registration and reporting bookkeeping use existing probe clocks. Callback names explicitly retain source unavailable where unmeasured; anonymous callbacks, cached native references and Promise/await continuations remain limitations. slowFrameDiagnosis names the new coverage and its limits, formats a raw near40 reading as<40 rather than contradictory40.0, and preserves positive overruns below0.1ms. The headline uses the same threshold distinction.

At Agora15334 the native owner confirmed the mandatory alert can cover a counter card on the left and trade/menu controls on the right; Collapse/AltP left the diagnosis visibly present. The panel now cycles right→left→center→right, with a narrow move button. Center placement can clear both desktop edge windows. Minimize andAltP actually remove the extra controls and restore compact size while keeping the user-required diagnosis visible; the control explicitly says the diagnosis stays. Fast-state collapse keeps its prior pill behavior. Source behavior is panel-only; no game input or scene layout is changed.

Actual-file verification:136focused tests passed after applying, followed by23diagnosis and7existing compact cases after the placement change—145distinct cases across seven suites in the wave. The final ordinary six-file scoped typecheck reports0errors/0suppressed in26.7s. One four-module advisory wave reported0updated/4unchanged;10unowned dependents were not written. Owned diff checks pass, existing EOLs retained. Direct-source5194verification disables the candidate loader overrides: a real27frame short-microtask fixture measures36.3000ms/frame,35.1407known,1.1593uncovered and named15.0037ms microtask work. The visible report retains the residual gap and callback/source/browser limits. This is attribution proof, not a game FPS improvement or primary adoption. Existing probe clocks read0.7ms/113observations at available precision, not causal frame overhead.

A direct-source1280x720deterministic placement fixture renders the near40 wording, centers and minimizes the panel, then successfully clicks both350pxwide dummy edge actions while the diagnosis remains visible. This is desktop fixture reachability, not native counter/trade acceptance or all viewport guarantees. Completed fixture tabs18/19 and server26341 are closed/stopped. Source leases are released and town-life15341received the green source/adoption packet; they retain the newest counter/save state and primary server control. Disposable source-integration-summary.json preserves the receipt. Next coordinate primary adoption/native center/minimize/tool-clock proof, isolate the walking React consumer cost with named evidence, and investigate remaining browser/Promise/driver gaps. Full goal OPEN; no old interior/feet restoration or raw CDP profile.

### Guarded integration candidate verified without changing the shared application

Verified: 2026-11-07. The queued-callback and near40 wording changes are prepared as six current-source-SHA-guarded candidates: timerWorkProbe, rendererProbe, slowFrameDiagnosis, PerfOverlay, plus the existing timer and diagnosis tests. They extend the existing scheduled-work/timeline system; no parallel tracker or Promise prototype modification. Vite load overrides exercise these exact candidate texts at their original module identities while leaving shared application/test files unchanged. The original save-free task fixture imports the automatic rendererProbe installation, without installing a separate fixture probe. It produced27matched frames at36.3852ms,35.1852ms known page work,1.2000ms uncovered and a named15.0074ms shortFrameMicrotask callback, with no LongTask/LoAF reports. Direct rendered inspection confirmed the named row and revised coverage limits in the compact panel. This is isolated integration proof, not primary5192 adoption, game FPS gain or complete remaining-gap explanation.

All136distinct focused cases pass: timer10, diagnosis21, renderer28, timeline11, session35, legacy diagnosis31. The six candidate paths pass repository-config scoped compiler-host typing with0reported/0suppressed diagnostics. Thirteen cases are new (seven microtask semantics, six threshold boundaries). A generated negative regex assertion had overescaped decimals; it was corrected to literal character classes and all21diagnosis cases passed again. The isolated test config initially failed loading the base config's dirname; Vite's own config loader repaired it before tests ran. No shared test/config changes or suppressed failures. A separate deterministic rendered threshold fixture confirms raw39.984FPS shows<40 in both header and explanation with<0.1ms-over; exact40 and62.5FPS hide the sub40 explanation. This proves candidate layout/visibility, not real game pacing. Browser fixture tabs15/16 and servers87319/13539 are closed/stopped. Disposable integration-candidates.json preserves guarded texts; isolated-integration-summary.json preserves bounded receipts. Helper scripts are disposable outside application source.

Native operator evidence at Agora15321 reports7–14FPS while walking versus23–32stationary, with29–42ms/frame in the browser's React updates and scheduling scope plus unresolved task envelopes. This is operator-reported evidence, not a matched causal benchmark or a named component measurement. Source frameAttribution maps performWorkUntilDeadline/react-dom/scheduler reports to that broad label; it does not measure individual React components. Source inspection finds actual avatar feet publish SET_PLAYER_GROUND_POS at ten hertz when changed, with multiple feet-dependent selectors/memos, but this alone does not establish which consumer is expensive. Do not reduce update frequency or change gameplay on this inference. Parent15320/15322 confirms exact entrance save/reload and retained native control; direct source-only clarification15323 asks whether its hold also covers unowned perf source edits. Until answered, no shared source, Mira tab, reload or primary server changes by FPS. Next apply the guarded candidate under real file locks once that source window is clear, run ordinary focused checks, then coordinate primary adoption/native proof and investigate walking React consumers. Full goal OPEN.

### Explicit microtask prototype closes a reproduced coverage gap

Verified: 2026-11-07. A scratch-only probe now measures execution of explicitly submitted queueMicrotask callbacks through the existing page-work timeline. No served application source, Mira tab, save, movement or primary server was changed. Seven bounded semantic checks pass: deferred submission/native return and callback receiver/arguments; native invalid-input validation; callback exceptions despite failing diagnostics; disabled and pending-after-uninstall callbacks; preserving another installer and cached-native limitations; missing/read-only hosts; chain ordering and bookkeeping reporting. The isolated TypeScript candidate also passes a strict DOM/ES2022 typecheck with0diagnostics; the same seven checks pass against its compiled output. An initial callback-argument typing error was repaired with Reflect.apply, preserving native invocation values. This is research code, not integrated production acceptance.

The same two-second20ms animation +15ms explicit microtask fixture was run once without and once with the prototype. Each reading contains27matched frames and no LongTask/LoAF entries. Baseline36.4074ms/frame includes20.0963ms known and16.3111ms uncovered. With the probe36.3630ms includes35.1741ms known and1.1889ms uncovered; the report names shortFrameMicrotask at15.0ms/frame. Direct rendered inspection confirmed this named row and the visible statement that covered elapsed work exceeds25ms. This is improved attribution, not a measured game FPS improvement. The single pair is not a causal overhead comparison. Existing page-wide probe clocks read1.0ms/111observations for the enabled run; overlapping scopes and clock precision prevent summing/subtracting that as frame overhead.

Disposable microtaskProbe.mjs, microtaskTasks.ts/html, microtask-prototype-summary.json and the bounded check/server helpers retain the experiment. The completed fixture tab and5194server are closed/stopped. No raw CDP profiling. Explicit callback names currently say source unavailable; Promise/await continuations, pre-cached native references and the remaining1.19ms are still unresolved. Generic production coverage wording is unchanged because this prototype is not installed in the application. Next integrate narrowly into the existing scheduled-callback scaffold after town-life releases its native replay/source freeze, add focused typed tests/lifecycle coverage and update coverage wording, then obtain coordinated source adoption and native rendered proof. The full goal remains OPEN; never substitute this fixture's cause for Mira's actual missing intervals.

### Parallel task reports and the remaining short-microtask gap

Verified: 2026-11-07. rendererProbe now observes Long Tasks alongside Long Animation Frames when both APIs are available, instead of choosing only one. Browser task envelopes reach page and renderer sessions through the same bounded timeline. Existing callback/event/animation/detailed browser scopes keep priority; a coarse task envelope fills only otherwise unclaimed intervals. It does not identify a function, prove CPU saturation, or separate script/microtask/native/browser work. If LoAF observation is rejected but tasks work, the available fallback remains usable; measurement bypass disconnects both. The new observer records its own cost separately as long-task observer in existing tool clocks. The browser APIs and reporting limits are documented by [Long Tasks](https://www.w3.org/TR/longtasks-1/) and [Long Animation Frames](https://www.w3.org/TR/long-animation-frames/).

The primary and legacy display/report now say other page work rather than other scripts. The structured outsideScriptMs field remains for compatibility; coarse elapsed task coverage is broader than identified script execution. A task envelope can reduce numerical uncovered time without explaining its responsible code. The mandatory explanation therefore keeps that cause explicitly unresolved, even if the coverage gap reaches zero. A deterministic layout fixture rendered50ms =30render +20other work +0gap while retaining investigation open and the task-source warning; it is synthetic layout proof, not game performance. The warning remains accessible by normal panel scrolling on a720px-high view.

Two real bounded browser cases each produced a120ms task report. LoAF already described the microtask burst as a120.6ms timer scope and the native timer as120.1ms named unwrappedHeavyTimer. The extra task envelope contributed zero duplicate time. Their matched readings were41.60ms/40.18known page work/1.41uncovered and41.45/40.13/1.32 respectively. These cases verify coexistence and overlap removal, not newly explained native time. The added observer recorded0.0ms for one delivery in each case at the available clock precision; that is not proof of zero overhead.

The decisive remaining case is shorter: a disposable two-second loop runs20ms in each animation callback, then15ms in queueMicrotask. It produces27matched frames averaging36.5074ms, of which20.1370ms is named page work and16.3704ms remains uncovered. Neither Long Task nor LoAF reports occur. This falsifies completion of the always-explain goal: known explicit microtask execution is still missing below the browser threshold. Next investigate a behavior-preserving explicit microtask callback probe through the existing scheduled-work scaffold, including exceptions, bypass, lifecycle, cached native references and bookkeeping cost. Promise continuations and browser/driver/presentation intervals remain separate limitations; do not rename them idle or assume they share this fixture's cause. Near40FPS rounding remains an application defect, now reproduced by executing the current explanation function:25.01ms/frame (39.984FPS) says40.0FPS/0.0ms-over. A scratch-only candidate instead says<40FPS/<0.1ms-over. Six boundary cases pass, including exact25ms/noexplanation,25.00001/25.01/25.04/25.1ms and50ms. The served source is unchanged while town-life retains its native replay/source freeze; direct source-edit handoff was requested at Agora15315. Its later15316checkpoint reports normal Save/MainMenu02:43 and a full reload being observed; that does not release source ownership. Disposable boundary-summary.json and slowFrameDiagnosis.boundary.candidate.ts preserve the proof. Integration plus rendered boundary qualification remain open.

Validation:120distinct affected cases pass across renderer28, diagnosis15, timeline11, session35 and legacy diagnosis31. Final seven-file scoped types plus the two legacy label paths report0errors/0suppressed. One four-module header wave updated1/left3unchanged and did not write14unowned dependents. All application source is frozen and its locks released for adoption. Disposable task-coverage-summary.json and tasks.ts/html retain the bounded browser proof; the generated fixture newline error was repaired and syntax-checked before running. Its heavy work stops automatically and completed tabs are closed. No raw CDP profiler was used.

Coordination changed during these checks. The town-life operator withdrew an earlier window before any FPS input or restart. Their newest reload contradicted counter-location retention and returned outside The Crimson Anvil; that returned/current normal save supersedes old interior/bench assumptions. Specific compiled source markers proved the old5192cache stale, so reload alone was insufficient. FPS handed control of the verified Vite process PID15652/session66045 to town-life under their requested server-control alternative. They own normal save/pause, source-ready coordination with the active terrain-mask owner, controlled restart and newest Continue. Root will not touch5192/browser until a new mutual handoff. At Agora15284 the operator reports the exact old PID was reverified/stopped and replacement session52574 started with the same arguments. Four compiled modules returned200 before source maps, with counterKeeperReader/residentReaders, bounded StateViewer playerGroundPos, observeParallelLongTasks and toolOverhead markers present. This establishes operator-reported source adoption, not native rendered tracker or continuity acceptance. Parent retains all5192/browser control and will report the clock line after rendering; root acknowledged immediately and keeps application source frozen. The latest paused entry was02:22 or later. No old interior/feet restoration.

### Controlled tracker overhead and visible tool clocks

Verified: 2026-11-07. A save-free real WebGL fixture holds1280object draws,20ms CPU work,640x360 drawing size and1280x720 viewport fixed. A native rAF sampler captured before probe installation runs in both configurations. Eight2s windows alternate ON/OFF/OFF/ON twice, with2s initial warming and0.5s settling per window. All sampled measurement-state, visibility, viewport and draw-count checks pass; the original measurement flag is restored. Bypass retains installed cheap wrappers and page-meter scheduling/heartbeat, so this is not a zero-instrumentation control. Tools remain fully on during ON windows; no game save or application scene is loaded.

The first default-layout run uses the browser-supplied rAF timestamp clock: ON24.9319ms versus bypass22.4886ms, difference2.4433ms/frame; render-call means3.1380/2.0721ms. The following compact run records both supplied timestamps and actual callback execution via performance.now. Execution means are24.4718/21.9492ms, difference2.5226ms; render-call difference1.5650ms. Its first ABBA cycle differs by1.7748ms and second by3.2704ms. Window8 includes70.1ms execution/48.9ms render spikes and remains in the results. Different clocks/runs and this drift do not establish that compact is better or worse than default. These are short shared-host WebGL fixture observations, not a native Mira/WebGPU overhead estimate or game FPS gain. Fixed20ms work does not force every ON window below40FPS; explanation visibility can vary with the measured rate.

The tool's own elapsed clocks show meaningful probe, HUD sampling and React rendering costs. Counter windows include settling, can overlap, and exclude clock-call/browser layout/paint costs; they cannot be summed into causal overhead or subtracted from frame accounting. The candidate now includes those existing page-wide counters in PerfSnapshot, shows the three largest in the mandatory slow-frame explanation, and includes all counter rows in the copied report. Up-to10s clock totals are explicitly distinct from matched per-frame timing. Empty clocks do not establish zero overhead.49affected diagnosis/session tests and a three-file scoped typecheck pass with0errors/0suppressed. One two-module header wave updated1/left1unchanged and preserved6unowned dependents. The compact input fixture renders the clock totals and exclusions alongside unchanged matched accounting.

Disposable evidence lives in .agent/scratch/fps-01a1b2ef/: overhead-first-summary.json and overhead-compact-summary.json preserve the window distributions; overhead-first-raf-clock.ts and overhead-dual-clock.ts preserve sampler versions. The current overhead fixture stops its heavy render/CPU loop when its bounded comparison ends. Completed fixture tabs are closed. No raw CDP profile was used. Native tool-clock visibility adoption remains pending current operator handoff: the town-life owner has since walked through the opened Bright Market31 door to the counter and is integrating service. That newer body/door/campaign state supersedes old bench checkpoints. No Mira input or5192restart occurred in this wave.

Next independently qualify a fixed-slow workload with both clocks and explicit panel/explanation validity if another fixture comparison is needed. Obtain a fresh finish-action/normal-save/pause/source-ready handoff before native overhead or candidate adoption. Browser/driver/presentation gaps remain unseparated; the controlled fixture does not close the full attribution goal or GF-G92.

### Passive input coverage and reachable reports

Verified: 2026-11-07. inputWorkProbe.ts passively observes browser Event Timing with a16ms total-latency threshold and no buffered historical entries. Only processingStart-to-processingEnd joins existing exclusive page accounting; input queue delay and approximate presentation tail stay separate context. The browser selects eligible discrete events; short/continuous events and microtasks remain incomplete coverage. Unsupported/rejected observation and measurement bypass remain explicit. No input listener, native delivery, saved state or renderer behavior changes. See the [Event Timing specification](https://www.w3.org/TR/event-timing/). The bounded five-second context retains the largest useful dispatches so zero-work pointer entries cannot hide a costly click.

The explanation now distinguishes measured scopes already exceeding25ms from cases where missing evidence is still needed to explain the overrun. This establishes a covered elapsed budget overrun, never CPU saturation or an invented GPU wait. Page-only readings no longer ask for unavailable object/pass timing as though they had a renderer.

The actual browser exposed a clipboard-access defect: Copy previously claimed success before the optional write finished. A selectable full report now opens immediately, remains available during a pending/rejected/missing clipboard write, and the copied label requires a resolved write. The pending native report was directly readable in the DOM, including the complete sub40 diagnosis. A separate fixture's clipboard report included input coverage, measured click processing, independent queue/tail context and covered-budget evidence. Native clipboard-bridge readback did not establish delivery and is not claimed as proof.

The operator also reproduced the forced lowFPS panel covering Adventure Log Close. The new explicit left/right dock control moves only the tracker and leaves the mandatory explanation visible. Before adoption the same old panel physically covered Menu Save Game; two pointer attempts had no receipt. Normal keyboard menu activation produced a positive save receipt, followed by Main Menu/newest01:28 checkpoint. After the coordinated server restart, normal Continue selected the newest01:29 slot. Source-loaded Mira/new tracker rendered; left docking then allowed native Log Close and pointer Save Game, with another positive save receipt. No walking, rest, saved-height edit, older slot or direct storage mutation was used. Mini mode was restored and the browser explicitly returned to town-life.

An isolated page fixture with real35ms animation work and a20ms click measured20.4ms processing separately from36.2ms input queue/~47.4ms presentation tail; only dispatch contributed0.8ms/frame in the26-frame matched window. That window was37.2ms =35.9scripts +1.3uncovered. A later native read was27.6ms =21.9render +4.1scripts +1.6uncovered; different camera/live activity prevents a performance-gain claim. Another interaction window had7.5ms uncovered and correctly said covered23.3ms did not yet explain the full overrun. Existing severe history exposes startup draw stalls over10seconds separately from rolling FPS. No raw CDP profiler was used.

Validation across this wave:91distinct affected cases passed across six suites (input6, diagnosis13, renderer26, session35, compact7, host4), with focused reruns after repairs. Initial copy tests exceeded the session's500ms live threshold during test rendering; pinning the test clock fixed the fixture without changing production freshness. Testing Library exact-query options were corrected after the scoped typecheck caught them. Six input/source test paths and the final two UI/test paths have0errors/0suppressed. One four-module header wave updated3/left1unchanged and preserved12unowned dependents. Isolated and native rendered checks verified placement, active diagnosis, selectable report access and reachable controls. The isolated5194 tab/server are closed;5192 remains the shared server. Remaining native tools-on/off overhead, browser/driver/presentation attribution and GF-G92 same-feet qualification stay OPEN.

### Page coverage and responsiveness milestone

Verified: 2026-11-07. A real fixture exposed a coverage defect: short animation/message/timer callbacks were delivered to renderer sessions but not the whole-page session. rendererProbe.ts now shares those existing observations with the page session too, including when no renderer exists. The page view can name a sub50ms rendering callback instead of leaving it unknown until a browser long-frame report. Renderer attribution still excludes its own callback from outside work, so this does not double count. Two focused integration cases pin page-only callbacks and shared renderer/page coverage.

The existing page heartbeat now samples every25ms and shares actual execution instants with measured sessions. FrameAttribution exposes bounded responsiveness metadata and containing-frame heartbeat timestamps beside each uncovered interval. These are observations of responsive instants, not measured idle duration; callback work remains independently accounted and unknown time is not subtracted. Absence of beats does not prove CPU blockage. The older held/freeze cause wording and tooltip now avoid claiming that timer responsiveness rules out page work or proves browser throttling. The legacy work/held classification values and freeze history remain compatible.

Validation:140tests across10affected suites pass; the later held-cause wording assertions are included in the affected page/UI rerun. Ten-file scoped TypeScript reports0errors/0suppressed. A real warmed180object WebGPU fixture gives both sessions the same24matched intervals and41.25ms/frame: the page view names36.37ms/frame of animation callbacks including rendering, with4.55ms/frame still uncovered; the renderer view accounts36.37ms as its callback and retains the same4.55ms uncovered. Heartbeat execution also appears as measured page work (~0.0125ms/frame in that bounded observation). This is coverage proof, not a matched performance gain or Mira benchmark. An initial warm-up sample had different windows and is not used for comparison; a wait condition incorrectly asking for30samples in a rolling25FPS window timed out and was corrected by inspecting the same running fixture, without a server restart.

The390x844 compact fixture renders all evidence at width340 with667px client/scroll height and no horizontal overflow. Default1280x900 also fits all content without internal scrolling; above40FPS still has no threshold explanation. Screenshot:.agent/scratch/fps-01a1b2ef/responsiveness-compact.png. One scoped six-module header wave updated2/left4unchanged and did not touch12unowned dependents. No mining is claimed because the CLI is unavailable.

### Native adoption and current findings

Verified: 2026-11-07. Remy authorized progress and the town-life operator acknowledged the normal-save/main-menu handoff. The latest normal Save Game showed success; Main Menu showed the newest checkpoint. Only the verified Vite process was restarted on5192 in the same verification-no-watch mode. Normal Continue Journey selected the latest01:00slot and showed Game loaded successfully. No older slot, save import, feet injection, walking, rest or save-format change was used. To Player changed the camera only. The source-loaded scene displays the new compact BELOW40FPS explanation, named object timings and uncovered intervals. The normal Menu opens with the tracker expanded; its top dock leaves bottom controls accessible.

A native20matched-frame read reports49.0ms =32.1render +9.8other scripts +0browser +7.1coverage gap. Rolling render details name output18.1ms and2048shadow target5.0ms; these rolling scopes are not added to the matched timeline. Nested object context names groundAgentsCrowd11.1ms/91submissions and site-building7.0ms/528submissions. Exclusive page work names React6.2ms, GroundAgents step timer3.1ms and tracker tick0.5ms. Later views vary substantially, including loading/camera stalls and different crowd activity; this is specific bottleneck evidence, not a matched before/after gain. Crowd submission now deserves investigation alongside building submission, rather than ranking buildings solely by mesh count. GPU remains separately sampled and concurrent.

Full causal attribution remains OPEN:7.1ms/frame in that read is uncovered. The panel visibly supplies the largest gap timestamps, pending-rAF overlap, containing-frame heartbeat instants, browser coverage limits and next investigation. It does not call these intervals idle or assign them to GPU waits without evidence. Browser inspection occasionally times out or returns blank snapshots; screenshots and later successful snapshots establish normal load and tracker adoption. No raw CDP profiler was started.

The user also reported Mira submerged in paving. Fresh source-loaded To Player inspection confirms her lower body and several small residents are obscured by the surface, while larger residents show legs nearby. Cause remains unconfirmed; model-space standing bounds, accepted feet and rendered road/terrain height need comparison. Existing character/town-life owners were notified. No saved-height offset or geometry change was applied to disguise this. Preserve their current work and latest save while investigating existing GF-G92 in docs/projects/gameplay-flow/GAPS.md. World3DScene selects canonical footing by default only for WebGL; the actual WebGPU URL has no groundDetail=canonical. This is a source-supported hypothesis for visible paving/support disagreement, not a measured same-feet diagnosis. The overland-travel canonical-footing section owns the architecture. Building-comfort confirms no fresh Mira measurement or active footing experiment. The bounded browser window was explicitly returned to town-life after sampling.

### Initial implementation milestone and remaining acceptance

Verified: 2026-11-07. The candidate now adds renderWorkProbe.ts (elapsed named object submissions for WebGPU renderObject/WebGL renderBufferDirect), timerWorkProbe.ts (short timeout/interval callback execution), and slowFrameDiagnosis.ts (the shared visible/copy explanation). FrameAttribution retains the five largest uncovered intervals with page-clock timestamps and measured pending-animation-request overlap. Pending rAF is an observed scheduling state, not an attributed CPU/GPU cause. Group timing is nested within passes; GPU is concurrent, never an additive wall-time bucket. A bounded per-frame group aggregate includes zero-work frames and reports its bookkeeping through existing probe overhead. No renderer, scene, quality or game rule is changed.

The panel offers a40FPS/25ms budget chip, a shorter graph, a wider dense default layout, selectable text and one disclosure for older timing details. A live sub40FPS explanation stays outside disclosures in default/compact mode and overrides hidden/pill presentation without changing that saved preference. Above40FPS the threshold explanation disappears. An explicit measurement bypass remains respected; disabled measurement cannot produce a diagnosis. Known contributors, nested group timings, coverage limits, uncovered timestamps and next investigation are all readable in the DOM and copied report. A coverage gap remains labeled investigation open; this is not universal causal attribution.

Validation:120tests pass across8affected suites, including nested submission accounting/native exceptions, WebGL argument mapping, timer arguments/cancellation/intervals/bypass, late browser gap filling, pending-request overlap, exact40FPS boundary, GPU/named-span explanations and hidden/compact visibility. Scoped TypeScript over12source/test files has0errors/0suppressed. One parent-owned8module header wave updated7, left1unchanged, and did not write12unowned dependents. Diff whitespace checks pass. MemPalace CLI is unavailable; no mining is claimed.

Rendered proof uses an isolated save-free fixture at5194, not Mira's campaign: desktop1280x900 default and390x844 compact were inspected; compact width340 has no horizontal overflow and keeps the explanation visible. A63FPS fixture has no sub40 explanation. A real WebGPU180object fixture reports90building/90prop submissions separately, plus a named short HUD timer; the deliberate35ms workload appears in pre-draw CPU. This proves instrumentation execution, not a game FPS improvement. Screenshot:.agent/scratch/fps-01a1b2ef/compact-final.png. Planmap perf-diagnosis-focus renders through the existing project-progress view, its canonical link returns200, the narrow section fits, and Back to Planmap returns to the roadmap. After the queued milestone refresh, the final FPS projection was also rendered on the existing5192Planmap route; it records isolated proof and keeps native adoption/full attribution open. This domain and Agora remain authoritative.

Native adoption is now verified above. The full goal remains OPEN until remaining coverage gaps have causal evidence. Next inspect crowd/object submission and unmatched short work at the exposed timestamps, qualify instrumentation overhead in a matched native sample, and investigate the reported footing mismatch with its existing owners. Preserve visuals, interactions, collision, doors, schedules and latest actual save. Geometry batching and quality reductions are not part of this diagnostic adoption.


Verified: 2026-11-01 for the page meter (pageFrameProbe.ts, 21 focused tests). Verified: 2026-10-21. Fixed-grid projection cache is wired into production; three focused tests and three-file scoped types pass. Current-view 30 FPS acceptance FAILED: candidates remain below target or have frequent slow frames, and dependency-header HMR accidentally reset the live simulation epoch. No render-cache candidate is promoted.

## Town meshlet experiment

### Current town comparison

Verified: 2026-11-04. The measured comparison is complete and the current candidate is rejected for production. Actual street ABBA means are 49.95 FPS for Standard and 45.24 for Meshlet. Revisited hall means are 43.65 and 32.12 FPS, respectively. All eight repaired windows keep identical feet/camera within each view, real Meshlet counters, no captured errors and no visibility changes. Separate physically matched r172/r187 Standard controls exist for both street (36.20/43.37) and stationary hall (50.19/47.39), one window per version in different views from the ABBA samples. These shared-host observations and visible material/shadow differences do not qualify an upgrade or a GPU-only gain.

The final source-qualified full reload preserves 137 of 139 groups exactly; only game clock and live banter diagnostics differ. Manual payload, all meaningful journey groups, source identity and feet remain exact. Production stays on r172; original save and immutable source are preserved. Experiment error/frame/receipt guards are bounded and the existing camera spatial query is reused, but host input deadline overruns are still unresolved in WF-G373. Resolve that root behavior and qualify material/shadow/camera parity before any future promotion. The complete town goal remains paused and unaccepted. The dated stages below retain their original next actions as history, not current instructions.

### Recovered hall milestone (November 4)

Verified: 2026-11-04. The actual r187 hall comparison now executes both pipelines. Street comparison and complete full-reload continuity remain in progress. No production renderer or dependency change is promoted.

The public native helper initialized with a 30-second startup allowance after two short inventory timeouts. Warm native inventory returned in 845 ms and CUA inventory in 6.33 seconds. A disposable page then verified a click in 330 ms, a deliberately missing selector's 1-second deadline in 1.35 seconds, an immediate recovery click in 273 ms, and individual right press/move/release in 83/51/62 ms. No desktop setting was changed and no alternate browser was used. This is observed recovery, not a patch to the installed controller or a proven cold-start cause. A later 25-scroll batch reached its 15-second outer limit; the same town was recovered without reload in 10.8 seconds. Smaller input operations remain mandatory, and an action that times out must be inspected before retrying because its click may have taken effect.

The isolated diagnostic overlay had two concrete unbounded failure paths: retaining every error forever and waiting forever for animation frames. It now retains 64 deduplicated error examples with total/sequence counts, limits recording arrays, cancels frame/timer handles at a 30-second recording deadline, and bounds receipt requests. Recordings with errors, hidden views, stopped frames, or no actual meshlet cluster coverage are invalid. Seven focused probes pass, including 100,000 repeated errors, distinct-error eviction, post-marker error detection, normal completion, missing frames and a main-thread stall crossing the deadline. These guards do not establish the original crash cause.

Before resuming, all seven current isolated slots were exported through a read-only visible control. The latest native Auto-Save at 16:25:09 was resumed normally; the earlier background run had advanced its clock. No morning rollback, original-origin input or save replacement occurred. All 11,088 files in the accepted application snapshot match their manifest. Original native export, fixture and source-manifest hashes remain exact. The primary Three dependency remains r172; unrelated shared Playwright changes are preserved.

The official MeshletDrawingPipeline is now actually selected and GPU readback first reports 414 clusters/26,496 triangles in the actual town. A short ordinary W step stops at real bedding. At the reached feet, native To Player obtains an interior camera. The rendered hall contains beds, a barrel, furniture, Nell and nearby residents. The subsequent four matched 20-second samples retain identical camera and feet at x470.49786039588196, z490.1028048186424, y4.722837280319517. Standard records 8.41 and 8.84 FPS; Meshlet records 8.04 and 7.26 FPS with 129-130 clusters and 8,256-8,320 padded triangles. All four windows have no captured errors or visibility transitions; p95 frame intervals are about 216.6 ms. The order is Standard, Meshlet, Meshlet, Standard, with five seconds of warm-up each. The hall is slow in both, with no observed meshlet benefit. These are shared-host page frame intervals; they are not a general GPU performance claim. Live schedules and lighting remain active, so NPC pose/count changes and elapsed clock time are recorded rather than suppressed.

Both displayed hall results and retained raw canvas captures were inspected. The canvas export appears brighter than the composited in-app view, so raw-image color equality is not a claim about displayed color parity. Existing grain, room lighting and navigation friction remain visible and unqualified.

Next: walk through the existing door to a real street, run the same reverse-order comparison, revisit the furnished hall and verify normal save/full document reload against meaningful saved groups. Preserve source, occupancy, privacy, doors, collision, lighting and quality. The earlier incomplete attempt below remains historical evidence.

Receipts: ignored meshlet-town-ab/receipts/controller-recovery-nov04.json, bounded-diagnostics-checks-nov04.json, source-tree-verification-nov04.json, preserved-native-slots-1793817671476.json, and 187-standard/meshlet-nov04-hall recordings ending 7466 through 7469. Agora agora-da70 remains in progress; GF-G118 and WF-G373 are not closed by this milestone.

### Camera CPU diagnosis and reused repair

An actual 40.393-second JavaScript profile contains 23,192 samples. Building camera-clearance queries account for 28,257.935 ms of 40,392.562 ms sampled time (69.96%). The hot stack runs from getVertexPosition/checkGeometryIntersection through native recursive building raycasts, playerCameraVisibility and cameraBeforeBuilding into the real FreeRoamCameraController frame callback. This identifies an application CPU bottleneck; it does not establish the cause of the historical multi-hour controller timeout.

Current production already uses nearestGroundCameraHit for building and deck surfaces. The isolated experiment now stages that existing helper and replaces only source08's structural query branch. Source08 body samples, camera acceptance policy, rendered geometry, door transforms, schedules and saved identity remain unchanged. The helper retains native custom/animated-raycast fallbacks. Both pipelines receive the same change. The current focused camera query/visibility suites pass 28 tests. This is supporting evidence; actual input, rendered replay, comparison and full-reload continuity still require qualification.

Seven current isolated native slots were exported again before the owned 3046 server restarted. Normal Save Game completed first; no fixture was reimported and no original game origin was operated. Receipts: camera-query-staging-nov04.json and preserved-native-slots-1793820004167.json under ignored meshlet-town-ab/receipts. The earlier hall is house 1, Cottage #0; The Gilded Homestead label describes a nearby workshop, not the occupied room.

### Repaired street replay

After the staged existing camera query is adopted through a full document reload, an actual 19.777-second profile records 11,487 samples. Camera visibility accounts for 3,249.958 ms of 19,776.504 ms sampled time (16.43%). Native buttons and keyboard movement respond. The profiler includes walking at a different doorway position, so this is supporting CPU evidence rather than a matched FPS gain. One later orbit-release command still times out within its bounded call although the rotation applies; explicit release and current-view inspection recover it. The historical host-controller defect is not closed.

The normal rotated cottage route is physically traversable. Beds, the door frame and the inward leaf initially block incorrect approaches. The door guard refuses opening from its swing corridor. Moving inside, following the frontage, standing clear and awaiting the actual Close door acknowledgement permits the outward crossing. Nell then walks onto the real street. No feet, camera pose, scene or saved outcome is injected.

At identical reached street feet and camera in all four windows, repaired r187 Standard records 51.40 and 48.51 FPS; Meshlet records 45.03 and 45.45 FPS, with 163 clusters and 10,432 padded triangles. All four 20-second windows are valid, have stable camera/feet, no captured errors, no visibility transitions and p95 intervals about 33.4 ms. Order is Standard, Meshlet, Meshlet, Standard, each with five seconds of warm-up. The arithmetic means are 49.95 versus 45.24 FPS, about 9.4% lower with Meshlet in this view. These remain shared-host observations with live schedules and lighting. They do not support enabling Meshlet in production. Both displayed pipelines retain the dark road and existing architectural/lighting defects; those defects are not repaired by pipeline selection.

The first full loaded-state audit compares all 139 saved groups after ordinary Save, full document reload and Continue. 135 groups match exactly, including party, temporary party, inventory, gold, NPC memories, townSim, companions, quests, discoveries, source identity, feet and worldforgeDeltas. Differences are gameTime (+36 seconds), saveTimestamp, live banter diagnostics and one post-save Game Saved! message appended after serialization. No group is missing. This does not yet replace the final end-of-comparison save/reload check.

Receipts: camera-query-native-replay-nov04.json; continuity-audit-187-nov04-door-diagnosis-1793820626842.json; and repaired-street recordings ending 6844 through 6847. Next: check the installed r172 renderer separately at a normally restored street camera, revisit the hall for repaired matched pipeline windows, then verify the final native save/full reload. Keep the production dependency and unrelated source unchanged.

### Installed-version street control and remaining timeout

A separate normal Save/full reload/Continue runs the preserved street with the installed r172 WebGPURenderer. Native To Player restores the same physical camera as r187's separate version-control view. Saved feet match exactly; subtracting each rendered player's floating-origin position gives identical eye and target offsets, with zero maximum difference. The single 20-second r172 window records 36.20 FPS/p95 50 ms versus r187 Standard 43.37 FPS/p95 33.4 ms in that separate view. Both windows have no captured errors or visibility changes. This is one shared-host window per version, not the street ABBA view or an upgrade performance qualification.

Displayed inspection and retained canvas images reveal a material regression: the r172 street has readable stone paving, while the same r187 view has a nearly black road and stronger speckled building shading. Both r187 pipelines share this failure. The dependency upgrade is therefore not visually qualified, regardless of the one-window timing difference. Production remains on r172.

The r172 return walk then produces delayed input/inspection: a 1,200 ms held key plus AX read takes 22.885 seconds despite a 10-second outer timeout; screenshot capture fails once; To Player takes 14.510 seconds/10-second outer; later short-key calls take 18.814 and 23.694 seconds despite 15-second bounds. The tab remains inventoried and recovers rendering without a reload, with no captured console errors. A 35.396-second profile includes 5.391 seconds idle and no recurrence of the original 70% native-triangle hot stack. The root host-controller timeout remains unproved and open. These intervals supply no FPS or successful interior-baseline claim. The current seven native slots are preserved, and normal Save/full reload returns the same reached journey to r187 for the remaining hall comparison.

Receipts: version-control-street-summary.json; 172-standard-nov04-version-control-street-1793821368428.json/png; 187-standard-nov04-version-control-street-1793820626848.json/png; preserved-native-slots-1793821863813.json. No fixture reimport, original-origin operation, production renderer upgrade or unrelated source edit occurred.

### Final measured comparison and source-qualified reload

The actual return reaches the same cottage hall through its open entrance, with beds, barrel, walls, partition and door leaf still mounted. Repaired r187 hall ABBA records Standard 43.99/43.30 FPS (mean 43.65) and Meshlet 30.26/33.97 FPS (mean 32.12, 26.4% lower). All four windows have identical camera and feet before/after and across runs, real 158 clusters/10,112 padded triangles under Meshlet, no captured errors and no visibility transitions. P95 intervals are 33.4 ms for Standard and 66.8/50.1 ms for Meshlet. One Standard window includes a 1,000 ms frame and one Meshlet window an 1,800 ms frame; both remain in the results. Together with the four repaired street windows, these eight valid shared-host samples show no reason to enable Meshlet. They do not isolate GPU-only cost.

Displayed and raw-canvas inspection also shows the door's inset panels change appearance when switching pipelines, independently of the r187-versus-r172 black-road regression. No material, shadow or camera parity claim is made. The walking camera still obscures the player from some interior angles; its old source08 body-sampling policy is preserved rather than silently replaced with newer peer work. Actual Meshlet examination of a reached hall bed opens the normal card: sleeping requires the owner's permission and private beds are not spare lodging. No rest, item taking, NPC conversation or forced outcome occurs. Standard is restored before the final save.

Normal Save and full document reload are followed by an export of all seven native slots at the title, after storage recovery and before Continue. This pins the actual recovered autosave, SHA-256 d1468d9f5d3953caf01fb2121ac3ef0e386bc22931d1807d7338241e24d78fe1, saved time 0351-01-01T17:37:36.000Z. It avoids misidentifying a pre-unload ordinary autosave as the loaded source: ordinary autosaving serializes counter+1 without dispatch, whereas beforeunload writes the live state into the newer emergency snapshot, which startup recovers. The earlier 135/139 checkpoint comparisons remain limited historical observations, not exact raw-load-source identities.

The source-qualified final runtime has all 139 groups, with 137 exact and none missing. Only gameTime and live banterDebugLog differ. Dice counter is exactly 28 on both sides. Party, temporary party, inventory, gold, NPC memory, townSim, companions, quests, discoveries, world identity, worldforgeDeltas, door state and exact feet x471.9516282513807/z489.4441995052988/y4.722837280319517 are unchanged. The manual native payload stays byte-exact, SHA-256 b9cfa18cb3946e63ffa68564c34ffff891ab071c26a53cc2f3721e3ee7563075. No fixture is imported and the original game origin remains unoperated.

Preservation recheck hashes all 11,088 immutable source files with zero differences. Original export, fixture and source manifest retain their recorded hashes. Production Three remains declared ^0.172.0 and installed 0.172.0. Shared package/lock hashes differ from the initial experiment because of retained peer Playwright work, not this renderer lane. Seven bounded-diagnostic probes and 28 existing camera checks pass. Temporary receipts, JSON, full native exports and the inspected comparison figure remain ignored. Source or renderer promotion is rejected; the historical host crash cause and reproduced deadline overruns remain open in WF-G373. The narrower comparison is measured; the full towns goal is not complete and unrelated paused gameplay is not resumed.

Receipts: final-comparison-summary.json; source-qualified-continuity-summary.json; preserved-native-slots-1793822971280.json (pre-unload) and preserved-native-slots-1793822987838.json (post-startup/pre-Continue); audit-187-nov04-source-qualified-reload-1793822976599.json; repaired-hall-return recordings ending 7830 through 7833; final-comparison.png. Front door remains Planmap Project progress, with canonical records retaining authority.

### Completed installed-version interior control

A final task-body check identifies the missing r172 interior window. The revised method uses the already physically reached and saved hall feet, without repeating the failed r172 return walk. Fresh normal Continue and To Player admit a stationary view of Nell beside the hall bed. The r187 Standard 20-second control records 47.39 FPS; after preserving native slots, switching only the isolated Three dependency and fully reloading, the r172 control records 50.19 FPS. Body-relative eye and target offsets and feet match exactly with zero maximum difference. Both windows are valid, stable before/after, have p95 33.4 ms, no captured errors and no visibility changes. Displayed r172 walls and body render without the r187 speckling. These are single shared-host version-control windows in a different camera view from the four r187 hall ABBA windows; no three-way same-camera timing table is claimed.

Both streets and interiors now have separate matched r172/r187 version controls plus the eight matched r187 Standard/Meshlet ABBA samples. The earlier unmeasured r172 interior return remains a failed historical interval; the stationary control supersedes its missing-baseline limit. The conclusion stays unchanged: retain production r172 and reject promotion of the current Meshlet/upgrade candidate.

The last r172 full-reload audit is pinned to the seven slots exported at the title after storage recovery and before Continue, preserved-native-slots-1793823778503.json. The recovered source autosave SHA-256 is 11218ed42cfe21662e49a3a30250a9437b1d19a9c9fd616f3e6c0dd2b51df7a8, saved time 0351-01-01T17:42:40.000Z. It again matches 137 of all 139 runtime groups; only clock and live banter diagnostics differ. No groups are missing; manual SHA-256 b9cfa18cb3946e63ffa68564c34ffff891ab071c26a53cc2f3721e3ee7563075 stays byte-exact. No movement, new conversation, rest, goods transfer, fixture import or original-origin operation occurs in these final controls. The owned game tab and experiment server are closed afterward to stop unattended clock advance. The r187 control's cold tab binding initially times out at ten seconds, then recovers with the same tab under documented 30-second initialization; it is another controller limitation, not timing evidence.

Parent rendered Planmap verification opens the explicit Project progress index and town-community-focus on the existing 3017 server. The final measured/no-promotion town heading and 137/139 receipt render inside the shared snapshot. Back to Planmap returns to the roadmap. The generic view retains all seven rendered project panels. The Tracker link opens the actual canonical record; five canonical URLs return HTTP 200 and match their local records, including North Star's byte-order mark normalization. All 133 static checkbox states and peer panels remain preserved. MemPalace is unavailable on the current command path, so no mining is claimed. Source-only diagnostic/harness repairs do not establish that host timeout propagation is fixed; WF-G373 remains open.

Receipts: version-control-hall-summary.json; 187-standard-nov04-version-control-hall-1793823581718.json/png; 172-standard-nov04-version-control-hall-1793823777599.json/png; r172-final-continuity-summary.json; audit-172-nov04-r172-final-continuity-1793823777600.json; canonical-link-checks-nov04.json. The proof figure contains retained raw canvas exports, not a replacement scene or a composited UI screenshot.

### Initial attempt (November 2)

Verified: 2026-11-02 against the isolated real-game renderer, retained r172 receipt, official r187 source and preservation hashes. Qualification is incomplete. No production renderer or dependency change is promoted.

The requested comparison uses the existing World3D WebGPURenderer, an immutable copy of the accepted town application, and separate local origins. It loads Nell Ashcombe's native Serganellori save through the normal load screen. Six game save slots were copied; no cookies or unrelated site storage were copied. The original game origin was not operated. The intended controls are r172 Standard, r187 Standard, and the same r187 application with MeshletDrawingPipeline. This separates a Three upgrade from a meshlet effect. The official npm three 0.187.0 archive was checked against its registry SHA-512 integrity; provenance is retained in ignored scratch.

The one completed timing sample is a **town overview**, not a street or interior comparison: r172 WebGPU, 556 frames over about 20 seconds after five seconds of warm-up, 27.79 FPS, 33.3 ms median, 66.7 ms p95 and 916.9 ms worst interval. No visibility transition or new captured issue occurred in that window. The rendered canvas is 960 by 540 at a 1280 by 720 viewport and DPR 1.5. Retained scene coverage contains 712 meshes, 31,365 instances and about 4.05 million triangles. These are page frame intervals under shared host load, not isolated GPU time or sustained acceptance. The overview's dark vegetation is present in the control.

The initial r187 Standard run rendered the town but reported inst.append is not a function in TreeTintNodeMaterial and GrassWindNodeMaterial. A scratch-only removal of the obsolete call exposed a second failure: an instance color buffer of 96 bytes was bound for a draw requiring 708 bytes, producing invalid WebGPU command buffers and a blank scene. Its apparent FPS is rejected. r187 now shares instance shaders and binds the rendered object's attributes by reference; r172's object-captured instance helpers are incompatible with that behavior.

A second isolated compatibility attempt uses r187 referenceAttribute for the matrix and color, retaining the existing local grass sway and foliage tint calculations. After a normal manual save, full document reload and manual-slot load, the actual town and saved hall furnishings returned. The saved feet remained at cell4079, x470.63971280330503, z490.4073382328218, y4.722837280319517. The next inspected error log was empty, and the town rendered through normal zoom input. This is bounded recovery evidence, not full save-group parity or visual/material parity. The adapter reports NVIDIA Turing; its exact device name is unavailable. The native To Player action refused a clear camera position inside the hall. Orbit/zoom reached the roof exterior, not a qualified interior view.

The candidate tab then crashed during a normal orbit input check. The browser-control call returned hours beyond its requested 30-second timeout. That elapsed time is not gameplay or benchmark evidence. No meshlet timing sample completed, and actual meshlet cluster coverage was not verified. There is no measured meshlet gain, matched street/interior pair, or complete save/full-reload continuity qualification. The crash cause remains undiagnosed; neither the input nor the meshlet pipeline is established as its cause. MeshletDrawingPipeline was never selected in the retained run.

Final preservation audit: the original save export, copied fixture and immutable source manifest match their initial hashes. Primary package and lock hashes matched before the prolonged browser call. They later changed in the shared checkout; the inspected diff contains a Playwright 1.57.0 to 1.64.1 update, not this experiment's Three dependency. These unrelated edits are preserved. This lane did not edit production game source or primary dependencies. A full source-tree hash comparison was not run.

Next action: restore reliable bounded browser control, retain the isolated save, and qualify the per-object instancing port before timing anything. Compare actual street and supported interior views under r187 Standard and Meshlet with the same camera, body, scene coverage, lights, shadows and quality. Require real cluster/triangle counters, rendered inspection, repeat windows and a normal save/full-reload check. Do not substitute a demo scene or count fallback-only rendering as meshlet execution. The town-community goal remains unaccepted.

Evidence and disposable tooling: .agent/scratch/meshlet-town-ab/ (ignored), including three-provenance.json, experiment.config.mjs, preservation-before.json, preservation-after.json, receipts/172-standard-town-overview-1.json and .png, and the pre-compatibility/manual-save audits. Agora task: agora-da70. The existing Planmap Project progress view remains the presentation entry point; these records remain authoritative.

## Page meter (pages with no 3D)

The page meter measures fps and freezes for the whole page. It works on pages that draw no 3D, such as the 2D town map. Remy asked for it on 2026-11-01, when a capital took a long time to build and the pill said only "no 3D".

How it works:

- `src/devtools/perf/pageFrameProbe.ts` runs one animation-frame callback per browser frame. The interval between callbacks is the page's own frame time, whatever draws it.
- The meter is a normal session in the registry, with id `page` and label "Page (all drawing)". The panel, the pill, the copied report and `window.__araliaPerf` read it like any other surface.
- `PerfOverlayHost.tsx` starts the meter when the display mounts and stops it when the display goes. So every page with the staple, and the game in dev mode, has it. No page needs a new line.
- A drawing 3D surface keeps the pill. The page meter takes the pill only when no 3D surface draws. The pill then reads "N fps · page".

A frame interval of 250 ms or more is a gap. A 25 ms timer (the heartbeat) distinguishes two observed callback patterns:

- **Freeze**: the heartbeat stopped too. CPU blockage is possible, but simultaneous callback delay alone does not prove the cause. The pill shows "froze N s" in red for 30 s after the freeze ends.
- **Held**: timer callbacks ran while frames were delayed. The page was responsive at those instants; short script scheduling, browser throttling and driver/presentation waits remain unseparated. The pill shows "frames held N s" in gray. A held gap never counts as a freeze.

Chrome's Long Animation Frame reports name the cause of a freeze: the scripts in it, by function and file. The report never decides the kind of gap. Chrome can deliver it more than 10 s late, while more long tasks follow. A first version that waited 10 s for a report called a 13.9 s world-generation freeze "held". The Claude app's browser pane holds frames to one every 2 s while it is out of view. Its live fps is therefore not a measurement; use headless Chrome for numbers.

The meter cannot show anything during a freeze, because the display runs on the same main thread. The length appears when the freeze ends. The meter has no GPU clock and no draw counts.

Proof: `.agent/scratch/town-look/capital-meter.mjs` (ignored) opens the town page in headless Chrome, picks a band and reads the page meter.

## Resident GPU device capacity failure

Verified: 2026-10-21 against the reported validation error, current Three r172 device creation, resident buffer layout and staged candidate checks. Repair is NOT applied and actual-device/live stepping verification is pending.

The user reports binding 3 at 190,868,272 bytes exceeding the device's default 134,217,728-byte storage binding limit, while the adapter advertises 2,147,483,644 bytes. The view creates its shared render/solver device without requesting a larger storage limit. The resident course is 4420 by 1339 cells; its exact source/summary buffer is (2 * cells + 32 + ceil(cells / 64)) * 16 = 190,868,272 bytes. This is a device-request mismatch, not proof of insufficient hardware capacity.

A separate full-grid dispatch issue is visible in source: 92,475 workgroups exceed WebGPU's 65,535 per-axis limit. The staged candidate requests only adapter-supported binding/buffer growth, rejects insufficient returned-device capacity before allocating or changing water, and maps large dispatches onto two rows with the original linear cell order and guarded reduction padding. Equations, grid, solver steps and shading are unchanged. Recovery also prepares limits before creating a replacement renderer device. The synchronized path's 284,082,240-byte readback allocation is included in maxBufferSize negotiation.

Six focused staged tests pass. Four-file helper/resident/step/test scoped types and a separate staged view check against unchanged real dependencies each report zero errors and zero suppressed diagnostics. These are structural/capacity checks, not executed WGSL or live repair acceptance. Staged source, preimages, review.patch and a guarded, UNEXECUTED apply script are under ignored .agent/scratch/water-limits. Production source files remain unchanged in this lane.

Browser inventory lists the current river tab, but repeated binding/control attempts time out, including browser selection without page inspection. User was asked to reconnect control. Do not trigger HMR while unable to protect the live epoch. Device limits are immutable after creation; promoting source alone cannot enlarge the already-created live device. Reconnect, preserve accepted worker state and camera, explicitly replace/rebind the shared device, protect every source/header write, then qualify actual large binding, second dispatch row, rejection recovery and advancing healthy live water. No restart, camera replacement, quality reduction or 30 FPS claim is authorized by these structural receipts.
## Actual current interaction performance

Current user objective (2026-10-21): profile and repair the actual current camera/edit/flood view, preserving camera, interaction, source, water physics and visual quality. Sustain at least 30 FPS HERE. Historical 24.6/26.5 FPS windows do not describe this workload and are not acceptance. A quiet GPU window is not a prerequisite for profiling this view. Owner: codex-water-current-01a15aa5.

Actual-view recording: 110.2 seconds, 1,538 frames, 14.0 FPS mean, 71.6 ms mean, 207.1 ms p95 and 85% of frames over 33 ms, at 1576 by 968 and DPR 1. GPU mean 20.56 ms. The user continues moving the camera; no pose, source, flood, edits, resolution, physics settings or render holds are changed by the profiler. The active source is 120 cubic meters per second during the existing flood, with healthy advancing CPU physics and zero restore/top-up/edit correction counters. This is an interaction recording, not a fixed-pose paired comparison.

A 26.8-second actual-view CPU trace attributes about 5.04 seconds inclusive to waterfall updateSourceMap, 4.82 seconds inclusive to course projection beneath it and 4.49 seconds self samples to its nearest-sample tree visit. Recursive inclusive visit totals must not be added. The unchanged 128 by 128 source grid projects all 16,384 cells again at each transient-atlas update. A geometry-only Float64 projection cache is prepared in riverSourceMapProjection.ts, retaining s/n/tangent/crest-forward results while every hydraulic texel remains live. Its 655,360-byte fixed cache invalidates on course instance, grid or crest changes. The approach owns an immutable readonly course. Three focused tests pass, including every stored bit for the actual 128 by 128 grid; two-file scoped typechecking has zero errors and zero suppressed diagnostics. This helper is now wired into the production waterfall after complete source-map and half-texture parity checks; a candidate preimage remains ignored scratch.

The user reconnected a newly initialized tab. This is a new simulation epoch at the default overview, source 1.5 cubic meters per second, not recovery of the earlier flood/edit camera. The profiler never reloads, moves its camera, resets physics or changes quality. Its native baseline is 24.9 FPS over 46 seconds. The prepared source-map method is applied in place after complete Float32 and half-texture comparisons at discharge 0, 1.5 and 120 give zero differing channels. Three focused tests and two-file scoped types pass; the production waterfall now imports the helper.

A conservative opaque-refresh candidate retains unchanged main color/depth attachments and redraws every possibly animated caustic region plus previous/current floater footprints. Reflection and water run natively each frame. Camera, terrain, hydraulic fields, lighting and unsupported interactions invalidate reuse and use the complete native path. It preserves all geometry, shaders, resolution, MSAA and simulation. Correctly padded nonzero GPU copies compare opaque/reflection outputs with zero differences at two times; final-water differences stay within the native repeat control of two half-bit units. A positive animation control observes changing caustics, reflection and water. No render hold or pinned clock is used.

The one-rectangle CPU-bounds version reaches 28.3 FPS over 81.4 seconds, with 26.74 ms GPU mean, but introduces 60–80 ms metadata scans. A read-only GPU reduction replaces those scans; metadata applies only to the identical current field array, with full native fallback while unavailable or invalid. Its 144.3-second capture records 4,217 frames, 29.2 FPS, 34.2 ms mean, 56.3 ms p95, 46.8 percent over 33 ms and 26.30 ms GPU mean at 1576 by 968, DPR 1. This is progress, not 30 FPS acceptance. A fresh CPU trace still identifies native opaque submissions and waterfall display work. Exact undeformed cross-section reuse is the next bounded experiment; its initial 45-case section and current full-vertex comparisons have zero differences.

Index reordering, tighter instance/triangle culling, bump/shader sample sharing, guarded/branchless soil shading and two-rectangle refresh candidates fail to deliver sufficient sustained improvement and are removed. Current candidates remain reversible instance-only experiments. Evidence is ignored under .agent/scratch/water-current: source-map-parity.json, opaque-cache-v6-pixels.json, cache-v6-live.json and cache-v6-profile.json. Agora task agora-dfec retains the full current-view goal. No MemPalace mining has been performed for these unpromoted candidates.

Final integration boundary: the coordinate cache is promoted to riverWaterfallView.ts and three focused tests pass. Three-file scoped types report zero errors and zero suppressed diagnostics. The sandbox Vitest attempt executes no tests because of a temporary-file EPERM; the bounded unsandboxed retry passes all three. The dependency-header wave updates the two named owned source files and reports two stale dependents without writing them.

The header wave also triggers full reload for riverSourceMapProjection.ts, which the finite manual handoff guarded incorrectly: it covered only riverWaterfallView.ts. This is an agent error, not a user action or an external prerequisite. The reconnected page epoch 1792543740577.2 is lost and replaced by 1792547746427.7. The agent informed the user immediately, stopped live experiments and did not move the camera or run replacement acceptance. The original running state cannot be recovered from these receipts. No source code changes water physics or visual settings, but the required live-state continuity is violated.

The precise pixel-mask prototype averages a rounded 30.0 FPS over 52.9 seconds, with 55.4 ms p95 and 41.7 percent of intervals over 33 ms; this is NOT sustained 30 FPS acceptance. Direct hydraulic fragment rejection regresses to 26.6 FPS over 37.3 seconds. Its bounded variant reaches 29.3 FPS over 30.1 seconds (source handoff occurs during that window, so it is not clean acceptance). All render-cache variants remain scratch only and disappear with the reload. Exact canonical-ring caching also fails to improve sustained pacing and is removed. The source projection-cache fix remains; the target is unmet.

Next investigation, unexecuted: isolate why exact flow uploads still occupy roughly 18–31 ms of snapshot texture-queue handling. The upload helper passes a complete 47 MB ArrayBuffer plus a dirty-region offset; test whether restricting the supplied byte view to the exact required strided span reduces browser copying without changing any source bytes, row stride or dirty rectangle. This is a hypothesis, not a measured cause. Any subsequent live acceptance needs an explicitly acknowledged new epoch and a handoff guard covering every source/header write; do not claim it preserves the lost run.

## Historical reference-course transfer and terrain repair

Current user objective (2026-10-21): reach at least 30 FPS in the live reference-course scene without reducing water physics, geometry or visual quality. Owner: codex-water-fps30-01a15aa5. The prior 14.3 FPS result is inadequate. Fresh default-camera baseline: 9.7 FPS over 62.1 seconds at 1576 by 968, DPR 1, 856 draws and 27.3 million triangles. Profiles identify repeated whole-terrain validation, opaque submission and browser-thread full-field dirty scans. Exact comparisons now run in the existing mapper worker, with validated epoch/revision lineage and full-scan fallback; its fixed 142 MB cache is the memory cost. Immutable live snapshots support unchanged interpolation without the 24 MB level-array copy. Integrated snapshot handling measures roughly 3–6.5 ms instead of 70–90 ms. Source-owned terrain revisions avoid repeated validation between committed edits. Native opaque attribute/material buckets retain all triangles, vertex fields, original edit/shadow owners and moving/preparing-camera fallback, while reducing 655 terrain batches to 18.

Normal-HMR final-source verification records 24.6 FPS over 39.1 seconds at the default overview (219 draws, 27.3 million triangles). The exact historical 14.3 FPS camera records 26.5 FPS over 48.8 seconds, 37.8 ms mean, 65 ms p95 and 220 draws. Physics advances with healthy, unpaused CPU simulation, the 1.5 cubic meter per second source and zero restore/top-up/edit corrections. An earlier in-place native run reaches 28.3 FPS over 112.7 seconds; none of these sustained runs meets 30 FPS. GPU pass means vary from 16 ms baseline to 28–37 ms later, so elapsed FPS alone cannot attribute the entire change to code. With only this renderer held and CPU physics still advancing, NVIDIA reports 66% GPU utilization and the shared Codex GPU process retains 52–56% 3D activity. This establishes residual GPU work outside this render loop, but does not identify its owning tab or app. Peer quiet requests have no acknowledgment. Later shader, vertex interleaving, tighter frustum and instance-order experiments do not improve sustained FPS enough and are removed. Current live interaction subsequently changes the camera and starts a flood surge; it is a different workload. Next: obtain a controlled GPU window, repeat the matched source recording, and finish rendered terrain-edit/shadow verification. The 30 FPS requirement remains open.

Pixel-evidence correction: the initial Three r172 readRenderTargetPixelsAsync comparisons were INVALID. Its row-padded copy used an undersized destination buffer at these widths and returned only zeroes. Correctly allocated row-padded GPU copies, validation scopes and nonzero controls replace those receipts. They detect animation and reject the command-cache candidate:191 opaque pixels differ, even after an order correction. That candidate and its test were removed from production, retained only in ignored scratch. Native format packing instead differs at one opaque pixel (3 half channels,max162 stored-bit units) from the original small batches; reflection is bit-identical. Native final-water repeat controls already vary by1-2 stored-bit units across roughly1200channels. No geometric or optical quality reduction is made, but exact whole-target identity is not claimed. Fresh source and the matched camera are measured above. Rendered terrain-edit/shadow acceptance remains pending; focused revision and fallback tests pass. Proof lives in ignored .agent/scratch/water-fps30. Preserve the separate full-water acceptance requirements.

The CPU-backed reference-course preview had two measured bottlenecks. One 38,346-vertex native terrain tile exceeded the batcher's 32,000-vertex derived-buffer limit. This rejected batching for all 3,525 terrain tiles. The repair retains that singleton as its original mesh, in native depth order, and batches the supported tiles. Cleanup releases only derived geometry. Native editing ownership, original shadow casters, culling and camera-movement fallbacks remain.

Each flow snapshot also resent three complete 47,347,040-byte half-float textures: 142,041,120 bytes per snapshot. `riverFlowTextureUpload.ts` compares every stored channel bit and uploads the rectangle containing all changes. It keeps the complete source row stride and subarray byte offset, without another staging copy. Texture dimensions, filtering, precision, solver steps, source flow and snapshot cadence are unchanged. New textures, pending native uploads and unsupported texture states retain Three's full-upload path. The bridge is qualified against the installed Three r172 WebGPU backend; another renderer version needs its own qualification.

The same running scene at camera `[45,185,92]`, FOV76 and canvas1576×968 at renderer DPR1 measured4.5FPS over20.9s/93frames on the original path. The terrain repair alone reduced submissions from2,325 to686 but reached only4.6FPS over12.9s/60frames; reversing eligibility returned4.3FPS over27.6s/119frames. This was insufficient. A separate temporary upload hold, with physics still running, reached8.3FPS over32.2s/268frames. All updates were restored. The exact-upload source helper with repaired batching then reached9.3FPS over54.3s/503frames:108.0ms mean frame,194.5ms p95. Trees remained enabled, the CPU solver and1.5m³/s source kept running, and no visual or physics setting was reduced.

At fixed hydraulic snapshot3255.7571862338773, water clock, camera and exposure, actual GPU readbacks are bit-identical for both comparisons: exact partial versus full uploads, and repaired batching versus individual native terrain draws. Opaque6,102,272channels, reflection1,525,568channels and final6,102,272channels each have zero differences. A separate actual NVIDIA WebGPU control verifies140channels, signed zero, NaN payload bits and a10-byte subarray offset with zero differences and no validation error. Temporary pause, exposure, clock and render-hold settings were restored before continuing live execution.

All19focused tests pass, and scoped typechecking of all five changed code/test files has zero errors. One three-file dependency-header sync leaves seven dependent files untouched. Disposable profiles, paired recordings, GPU readback receipts and the rendered capture are under `.agent/scratch/water-fps-repair/`; `REPORT.md` indexes the evidence.

The matched9.3FPS result is about twice the original4.3–4.5FPS, not a30/60FPS result. GPU passes still averaged47.89ms in that capture. The remaining renderer and field-publication costs remain open. This repair does not promote the seven-waterfall physics or realism gates.

Normal Vite source reload at19:22:32UTC subsequently completed. The source helper is loaded without diagnostic overrides. Live movement takes the native fallback, including the original large tile and all terrain owners; the original camera is restored afterward. The source-loaded scene then records14.3FPS over50.4s/720frames,70.0ms mean and132.9ms p95, with686draws and19.26million triangles. Frames advance790→1510 and physical time1010.45→1061.03seconds, with healthy unpaused/unsuspended CPU physics,1.5m³/s inflow and zero restore/top-up/edit correction counters. The canvas remains1576×968 at DPR1. GPU passes average17.92ms in this new run, so changed state/host timing prevents attributing the entire later increase over4.3–4.5FPS to the repair. The matched9.3FPS comparison remains the causal performance evidence. `final-source-live.json`, `final-source-movement.json` and `final-live.jpg` retain the normal-source proof. Target30/60FPS remains unmet.

## Reading slow-frame evidence

The Causes tab keeps its slow-frame evidence in a fixed 320-pixel scrolling viewport. The evidence refreshes every three seconds rather than on every 250 ms HUD poll. Hovering or keyboard-focusing the list holds that evidence; Hold list keeps it frozen until Resume list. Resume immediately shows the latest retained frames. Other HUD readings, frame collection and the scene continue throughout. Held records copy contributor and note data, so delayed GPU attribution cannot rewrite a frame while it is being read.

Each entry names its frame number. Different frames can lead with different measured contributors, because the headline identifies the largest increase above that cost's usual value. The recurring-contributor summary counts appearances across the displayed retained frames and orders names alphabetically. A frame can contain several contributors; these counts are not additive timing shares or proof of causation. All retained entries remain available by scrolling, and the copied report keeps its original live evidence.

Rendered checks confirm a 320-pixel viewport at approximately 784-pixel expanded and 337-pixel compact widths, with no horizontal content overflow in the compact list. Held evidence stays unchanged as the newer-frame count reaches 12 and live FPS continues. Keyboard scrolling reaches older retained frames; Resume returns to the newest evidence and the top of the list. Hot reload restarts the preview during development; it is not a Hold/Resume effect.

Focused presentation and existing host checks pass (8 tests), and the affected scoped typecheck has zero errors. This presentation change does not alter water quality, physics, collection cadence or slow-frame classification. Agora task: agora-1192. Disposable source backups and rendered proof are under .agent/scratch/fps-log/.

## Resident readback CPU stalls

The resident river's GPU exchange resumes JavaScript after asynchronous readback. This continuation was outside the measured render callback and short worker-message handler, so the panel previously left much of it unexplained. A four-second CPU profile attributes about 1.34 seconds of self samples to resident.run; a separate three-second browser timeline records main-thread microtask blocks of 189 and 174 ms. These are local CPU/timeline observations, not raw GPU execution clocks or additive FPS shares.

The measured repair retains all original data and checks. Finite readback validation uses the same Number.isFinite predicate in a direct Float32 scan. Reach and transient masks use one direct pass over the same topology flags, retaining the original bit operations, byte values and separately owned output arrays. The previous two mapped Uint8Array.from conversions were expensive over 544,000 cells. Native WGSL construction, input preparation, maximum slots, adaptive time steps, source allocation, returned water/flow/history/ledger values and rejection cleanup are unchanged.

RiverGpuResident optionally reports synchronous preparation/upload and readback validation/publication intervals through RiverLiveClient to the existing surface session. GPU waits and error-scope waits are excluded from those CPU intervals. Callback failures cannot change water transaction acceptance, and the page bypasses recording when measurement is disabled. These actual timestamps now appear in Main measured costs and Work between rendered frames, so the post-readback continuation is no longer hidden behind the generic frame-time gap.

Actual-device paired qualification compares every output byte across 12 native epochs and 50 steps: lake, expanding wet front, source shutdown/reopening and a bed edit. State, reach, transient masks, topology, averages, journals, per-step states/masks, duration and volume ledgers match. Rejection at step 2 retains caller state and recovers identically; a throwing diagnostic callback leaves output unchanged. This is readback-path parity on those controls, not full waterfall acceptance.

The same running user scene was measured in an ABBA crossover with no scene reload, source pause, camera input or setting changes during that comparison. The two original windows measure 18.7 and 19.3 FPS; the two combined-repair windows measure 26.8 and 26.7 FPS, approximately 41 percent higher. Window p95 values change from 179.4/207.1 ms to 83.6/80.3 ms. Mean publication time changes from 154.7/145.2 ms per call to 17.2/16.9 ms. The rendering surface stays 1576 by 968 at DPR 1, with GPU draw means around 13.4–13.7 ms in all four windows. The earlier finite-only crossover gave 17.3/18.3 versus 19.4/19.3 FPS, which exposed mask conversion as the larger remaining publication cost.

These are bounded within-page measurements under normal host load. The water state keeps evolving; an exclusive global quiet-window acknowledgement was not obtained, although the water owner confirmed its own GPU trials were terminal and its candidate tabs closed. The local gain is supported by both crossover directions and exact-output controls; it is not a general hardware benchmark or a steady 60 FPS claim. Two initial developer crossover attempts rejected stale/duplicate module bindings and restored their methods without accepting a result. A clean preview reload and the same Vite aliases as the application resolved that binding issue.

After promotion the user page was reloaded to load the final source. It remains healthy, unpaused and unsuspended, with 12 m³/s inflow, the same URL/settings and zero restores, top-ups, edit-added or edit-lost water. This reload starts a new preview run; it does not preserve the previous run's elapsed time. Rendered inspection confirms the two named resident CPU phases; live FPS varies under load, and remaining frame costs include the render callback/original waterfall display plus a smaller explicitly unexplained remainder. No visual/simulation quality setting was reduced. Later rendered motion proof shows the same healthy source advancing from 27.52 to 118.96 simulation seconds with the same zero correction counters.

Verification: 39 focused checks pass across readback validation, native GPU acceptance and live-client contracts. Four-file scoped types pass, followed by a zero-error resident-only check after the fused-loop promotion. A single three-file dependency wave updates the scene header and leaves the two other headers current; four stale dependent headers are reported and deliberately not written. Disposable receipts, profiles and screenshots stay under .agent/scratch/fps-repair/. Agora task: agora-53c7. Full water-map acceptance remains 6/33; this repair does not close the full native waterfall runtime gate.

## Maximized monitor

The square button beside Collapse expands the performance monitor across the viewport. Restore or Escape returns it to the compact corner panel. Wide views put the live diagnosis and selected detail tab side by side; narrow views stack them. The graph follows the available width, and the header controls stay reachable while scrolling. Maximizing preserves the selected surface, tab and open disclosures. Minimizing to the FPS pill and reopening retains the expanded-size choice for that mounted monitor.

This is a change to the monitor's own portal. The measured scene stays mounted and visible beneath the translucent panel, with its canvas size and rendering/simulation settings unchanged by maximizing. No browser fullscreen request, scene pause or scene remount is used. Browser viewport changes for responsive testing are separate from the maximize control and naturally resize the scene.

Rendered checks on the original resident-river page cover the normal 1633 by 1244 viewport and a temporary 680 by 900 viewport. Both maximize and restore work; Escape returns the narrow panel to its corner, the restore button returns the wide panel to its corner, and minimizing/reopening keeps expanded mode. The selected Causes tab survives size changes, and live readings continue behind the expanded view. The wide scene canvas remains 1576 by 968 when the monitor expands. A shorthand-positioning restore bug was found in the rendered check and repaired using individual edges. Four existing host checks pass, and the final scoped typecheck has zero errors. Shared hot reload and one explicit reload restarted the preview during development; these checks do not establish an FPS gain. The viewport override is cleared, and the monitor is left expanded. Agora task: agora-f1d4. Ignored proof: .agent/scratch/fps-maximize/expanded.png, narrow.png and verification.json.

## Matched frame attribution

The shared panel now ranks main measured costs and shows where time went in the same completed frame intervals: render callback, other main-thread scripts, browser rendering phase and still-unexplained time. A colored bar uses those four exclusive portions. GPU samples overlap this timeline and are not added to it. Callback spans such as Original waterfall display remain labeled rolling detail inside callback time.

The renderer probe records actual callback windows, synchronous render submissions after an asynchronous continuation, other page animation callbacks and synchronous Worker/MessagePort message handling. Await gaps are not counted as CPU work. Message listeners retain their property getter identity, removal, capture, once and object-listener behavior. Measurement bypass skips this timing. Handler source comes from one registration stack; there is no per-message stack collection. These clocks measure main-thread handling, not worker execution or asynchronous work after a handler returns.

Browser Long Animation Frame reports add named scripts and rendering-phase intervals, including delayed reports. Script duration starts at the browser's startTime, with executionStart used only as a fallback. The rendering-phase tail includes related browser rendering work; it is not an isolated paint or GPU clock. When only Long Tasks are available, the panel shows their duration with source unavailable. A rejected observer is reported as unavailable. See the [Chrome API documentation](https://developer.chrome.com/docs/web-platform/long-animation-frames) for its 50 ms frame and 5 ms script attribution limits.

The bounded ledger retains at most 180 frame intervals, 360 callback windows and 512 work intervals. The displayed cohort uses recent completed frame intervals. All work is clipped to that cohort and unioned: nested operations, callbacks and browser reports cannot inflate the total by being added twice. Specific instrumentation takes priority over overlapping page reports. Hidden/resumed evidence and suspension-sized gaps are excluded; reset clears the matched cohort. Existing retained severe-frame history stays separate.

The normal user resident river page renders the ranked costs, callback detail and colored accounting bar. It identifies main-thread river message handlers and React updates/scheduling that were previously absent from the short diagnosis. Observed HUD sampling was about 2.2 ms per 250 ms poll in one live reading. This is not an isolated overhead benchmark or an FPS-gain claim. Source changes triggered hot refresh and a clean reload; no river simulation or rendering settings were changed for a timing comparison.

Remaining unobserved time is explicit. Unreported scripts, task scheduling, presentation, native/driver waiting, worker work and raw GPU work outside the available clocks cannot be assigned causal shares by subtraction. Page-wide scripts can affect more than one canvas; their overlap is evidence of main-thread occupation, not exclusive ownership by this surface. The copied report includes the matched window, exclusive source list and browser coverage. Agora task: agora-f48c. Disposable proof and focused-check receipts are under .agent/scratch/fps-attribution/. Final verification: 101 focused checks pass across five files; affected scoped typechecks have zero errors. The six-file dependency pass updates five headers and leaves one current; ten dependent headers are reported stale and are deliberately not written outside the task scope.

## River-map tree visibility

Camera and flow inspection includes a default-on Show trees checkbox. It reuses the native per-instance visibility masks for camera trees, near/far mirror copies, static shadows and the underwater air capture. Mixed canopy draws retain their shrub instances; grass and bank shrubs stay visible. Toggling does not reseed the forest, change terrain or change hydraulic state. It refreshes the shadow maps, air-capture revision, culling and performance heatmap so hidden trees do not leave stale reflections or red silhouettes. The preference also applies when the view is rebuilt inside the same component.

Actual user-page wide and narrow on/off interactions are verified. At the recorded wide camera, 1,241 pure-tree instances and 1,414 mixed-canopy instances draw with trees on. Switching off zeros the pure-tree camera and mirror counts and the all-tree conifer canopy; the mixed broad canopy retains 12 visible understory crowns and 11 in its mirror. Grass and shrubs remain. Actual screenshots show trees and their shadows disappearing, then restoring. The control stays accessible at 680 by 900; the existing open performance panel covers much of that narrow scene, so this is not a general narrow-layout acceptance. The normal viewport and prior camera are restored, trees are left off, and the user's heatmap is re-enabled.

Six existing vegetation construction checks pass. Four-file scoped types and the final view check have zero in-scope errors, with one pre-existing imported diagnostic suppressed. The first test launch executes no tests because a temporary Vite cache rename gets EPERM; an owned TEMP/TMP directory and one worker resolve that launch issue. One scoped dependency sync leaves all four headers unchanged. Proof is ignored under .agent/scratch/river-trees-review/.

Development hot refresh rebuilt the normal user river during implementation. This is therefore not an unchanged-state FPS comparison, and no general performance gain is claimed. Subsequent tree toggles keep that new run healthy and advancing with unchanged source history and zero restores/top-ups/edit-added/edit-lost water. The separately retained all-seven source document 1792248480905 is preserved and reaches 1139.095312501 seconds, healthy and unpaused. Full waterfall acceptance remains unchanged.

## River-map performance heatmap

The river drop menu now includes a default-off Performance heatmap under Camera and flow inspection. It measures full-versus-omitted offscreen native draws at the same frame state with WebGPU pass timestamps. One warm-up and four alternating-order pairs per group filter unsupported or noisy results. Transparent red follows reliable positive net GPU milliseconds saved; shared geometry is labeled and tinted as a whole. Clear areas can be unmeasured, outside the bounded18-group scan, or uncertain. This is a GPU drawing diagnostic, not a causal per-cell FPS or worker-simulation map. Readbacks reuse the renderer clock without polluting normal pass totals. An actual main-page failure found all four HUD slots busy; one dedicated diagnostic slot now prevents starvation while preserving the four native frame slots, bounding the total at five. Exclusive capture prevents overlap. Normal rendering, source, physics, batching and quality are preserved, and disabling disposes tint resources. Camera/size or bed changes invalidate the scan.

Actual isolated wide/narrow rendering and a complete10-group GPU scan pass. Initial view measured vegetation5.308416ms, shared large draws3.325952ms, water0.557056ms and one patch0.638976ms; remaining patches were uncertain. These are local, non-additive measurements under shared GPU load.12 focused tests and six-file scoped types pass, plus the repaired timer scoped check. The main page completed13groups beside its FPS monitor, and refreshed wide/narrow scans completed. Visible red disappears on disable; paused native state, source history, volume, camera and batching are preserved. Earlier off/on/off image crops retain small differences, so byte-exact restoration is not claimed. A three-frame paused drained draw comparison measured36.3mswithtintversus27.33mswithout; this bounds observed diagnostic overhead, not live FPS causality. Normal resident source flow was resumed and verified healthy. Source: riverPerformanceHeatmap.ts, RiverReachView, RiverDropMenu, RiverScene and the shared webGpuTimer/rendererProbe capture API. Proof stays ignored under .agent/scratch/waterfall-terrain/full-course/isolated/heatmap-*.

Renewed user-page verification on 2026-10-17 reuses the existing feature without production edits. At 1280 by 720, switching off removes the red overlay and a fresh 10/10 scan measures reliable omission savings of 6.160384 ms for vegetation, 2.981888 ms for shared large draws and 1.277952 ms for water; seven patches remain uncertain. These local measurements are non-additive and taken under concurrent load. At 680 by 900, the controls remain accessible and the new 12/12 scan finds no reliable positive difference, so it correctly draws no tint. No exact FPS attribution or narrow-pane reliable color is claimed. The original document 1792232823314.4 and source history are preserved, its unpaused healthy clock advances, and restores/top-ups/edit-added/edit-lost water remain zero. Normal viewport is restored and the heatmap stays enabled. New proof: ignored heatmap-renewed-wide-off.jpg, wide-on.jpg, narrow-on.jpg and verification.json in the existing isolated proof directory. Existing source tests were not rerun for this verification-only checkpoint.

## Earlier performance checkpoints

Severe FPS checkpoint: user-reported 3 FPS remains unresolved. The current Seven Sisters view initially measured23-32FPS, CPU21-22ms and GPU6-7ms, with18-20ms receiving geometry per snapshot. The FPS tracker now retains the five worst visible intervals100-1000ms (longer gaps retain the existing possible-suspension exclusion) independently of its relative-stall baseline, including sustained slow startup; each keeps same-frame CPU parts and overlapping named operations. Hidden/resumed gaps are excluded; retained evidence survives suspension and rolling-window expiry, is cleared by explicit reset, and appears in copied reports. Nested measurements are explicitly not additive, and interval GPU attribution stays unavailable. Thirty-four focused tests pass and three-file scoped types pass; dependency sync leaves two headers unchanged and the test outside the graph, with six dependents advisory-only. Rendered native inspection verifies the new panel. It captured443.5ms with29.4ms callback, and762.3ms during course reopening with399.7ms callback including352.4ms main render pass. These are observed stalls after an instrumentation reload, not reproduction of the original sustained3FPS episode or a proven cause. Seven Sisters source and running state were restored; final rendered view was32-33FPS, CPU21.3ms/GPU7.1ms, delivered physical pace0.047x. No water solver, geometry, optics or performance optimization was promoted. Full acceptance remains6/33,W06active,ENERGY_UNKNOWN. Evidence: cascade-contract/severe-fps-native.png and severe-fps-native-dom.txt; three changed perf files and focused tests.

Next action: prioritize the user-reported severe FPS failure. Use the retained worst-interval evidence to distinguish render submission spikes from inter-frame browser work; do not assume current averages explain the historical3FPS. Keep the existing receiving worker defaultOFF until its prepared matched OFF/ON geometry/pixel/runtime check qualifies. Fresh broadcast6468 and actual direct message6469 to registered orch.vega request a180-second quiet measurement window; no ACK or GPU hold exists. Earlier say bodies beginning @orch.vega were broadcasts, not direct delivery. No benchmark is running. Continue independent CPU diagnosis with exact-output proof while coordination is pending; preserve source/runtime/pixel quality. Saved shared-interface transport operand diagnosis remains a separate physical prerequisite, with no blind retry of failed repairs. Pro service error is not an active research wait.

Section sampling experiment rejected: preparing the common texture rows within each liquid cross-section retained 336 full-section/edge cases and 71904 scalar values exactly. Eighty warmed browser section batches improved from 1.6853 to 1.4881 ms (11.7 percent), but the complete display update improved only from 9.2167 to 9.0033 ms (2.3 percent), while p95 worsened from 12.1 to 12.3 ms. Forty-three states matched 28696824 geometry attribute values, including dry/normal/flood rates and source off/on. This marginal full-update evidence does not justify adding the helper; it remains scratch-only. Production SHA256 7acf5b4227ea03f585ff7010a6148f0bad6da421bd41749d6169d0ed07669444 matches the pre-experiment file exactly, retaining the accepted normal optimization. The first full-update observation timed out without a retained result; the page and cached module were verified responsive, then one receipt-bearing check completed. No running experiment remains. Native Seven Sisters continues source on/running, time67.7167s, no simulation/display errors, delivered pace0.0531x. The previous turn was progress; this turn supplies a rejected candidate and revised priority, not another live speedup. Full acceptance remains6/33,W06active,ENERGY_UNKNOWN; native drain timeout and physical/optical/runtime gates remain open. Evidence: cascade-contract/section-row-browser-result.json, section-row-whole-result.json and section-row-live.json.

Next action: prioritize the missing wet-impact/lip transition that prevents the tested analytical airborne transport from becoming a credible fast live flow. The current four-layer Film is a hydrostatic bed-attached model; its standalone junction explicitly excludes submerged impact and retained storage. Source inspection of Basilisk layered/nh.h confirms that vertical momentum and a coupled nonhydrostatic-pressure/free-surface solve are additional equations, not a metadata or admission fix. Audit an existing local two-phase/free-boundary candidate for one span-uniform wet ledge and real lip, with actual material geometry and pressure-free release; first reconcile its recorded rejection and resource limits rather than restarting a failed solver. Keep this limited experiment separate from qualification of all seven 3D courses. Do not spend the next turn on another marginal section/atlas micro-optimization. A new concise model-decision question was sent once in the existing Pro chat after primary-source inspection; it briefly showed responding, then returned Unknown error. It is not an active wait and must not be blindly resent. Continue useful primary-source and existing-code work. Receiving-worker native qualification still needs coordinated quiet ACK6428/6429/6439; no GPU hold. Preserve live water, all accounting, native optics and the full physical/runtime bar.

Waterfall normal rebuild checkpoint: live CPU sampling attributed substantial original-display work to Three.js normal rebuilding. The native original apron and strands now use an indexed-buffer path preserving the same face order, Float32 accumulation, normalization and every vertex/triangle. Unfamiliar, normalized, interleaved and nonindexed layouts retain the engine fallback. Across 64 deformed mesh states, 692832 normal values match exactly; both integrated native meshes also match fresh Three.js normals exactly. Fifty-six warmed alternating browser pairs reduce the two-mesh normal operation from 1.8726 to 0.2509 ms, an 86.6 percent operation saving, not a matched whole-scene FPS gain. Four focused tests and three-file scoped types pass; one imported type diagnostic is suppressed. Dependency sync completed once for the changed wave. An initial promotion anchor guard stopped before production writes and caused a missing-helper test failure; the exact original-apron anchor was corrected and all four tests rerun successfully. Hot reload temporarily reset selection and telemetry; refreshing the existing development handle recovered it without a duplicate renderer. Seven Sisters was restored with source on and running, advancing from 2.95 to 6.7917 seconds, no simulation/display/console errors. Rendered proof shows 37 FPS, CPU callback 19.54 ms, GPU passes 5.99 ms, original display 6.1 ms/frame, receiving geometry 14.5 ms/call, and only 0.054x delivered physical pace. This does not reproduce or explain the earlier 3 FPS episode. Full acceptance stays 6/33, W06 active, ENERGY_UNKNOWN; native drain timeout and wet-impact/lip model remain open. Evidence: cascade-contract/original-display-profile.json, water-normal-parity.json, water-normal-browser-proof.json, water-normal-integrated.json, water-normal-live.json and water-normal-native.png.

Next action: target the remaining measured receiving-geometry main-thread cost, about 14.5 ms per snapshot, by qualifying the existing default-off worker with matched native OFF/ON timing and pixels after fresh coordinated GPU quiet acknowledgement. Requests 6428/6429/6439 remain unanswered; no GPU hold or isolated GPU benchmark exists. While awaiting coordination, attribute and reduce original liquid-section/atlas CPU work only with exact output parity and measured savings; normals are already optimized, and rejected cell-index, footprint, cache and cadence experiments must not be repeated without new evidence. Preserve real physical ticks, all water accounting and visible geometry. Delivered physical pace remains roughly 0.05x, so keep the analytical-transport and wet-impact/lip research route; Pro remains at its last verified service error. Keep the native preview running and capture a recurrence of 3 FPS rather than inferring its cause from this different view/state.

Fixed rock identity checkpoint: the native flow now reuses the exact geometry identity only for rock surfaces copied and deeply frozen by its own fixed-terrain constructor. Mutable caller geometry still recomputes identity; release-local validation, contact equations and original face order remain. An alternating 64-state comparison including source shutdown/reopening and outer rollback/replay is exact. Fifty-six warmed samples reduce outer-checkpoint plus advancement mean from 74.2093 to 65.4736 ms (11.8 percent); this is an operation-level CPU result, not a matched FPS improvement. Twelve focused tests pass, including immutable/mutable geometry, restored identities, stale release guards, sub-ULP departure, subnormal rollback and public snapshot isolation. Two-file scoped types pass with zero errors and zero suppressed diagnostics. A preceding spatial-cell candidate reduced face visits from 4333554 to 494761 across 481506 movement queries, preserving 64 states, but slowed complete measured work from 73.8821 to 82.2452 ms; it remains scratch-only and rejected. Hot reload reset the scene; the existing Seven Sisters selection was restored and resumed with source on, advancing to 3.5583 seconds without simulation or display failure. Rendered proof observes 27 FPS, 24.27 ms CPU callback, 7.82 ms GPU passes and only 0.043x physical pace. These concurrent, growing-state readings do not explain the earlier 3 FPS episode or establish acceptable runtime. Full acceptance remains 6/33, W06 active, ENERGY_UNKNOWN; the prior drain-test timeout remains unresolved. Existing Pro still shows Unknown error, not active generation. Evidence: cascade-contract/geometry-identity-parity.json, terrain-index-parity.json and fixed-identity-native.png.

Next action: prioritize the remaining measured main-thread display cost for the user FPS issue: the original waterfall still takes about 9 ms per frame even in the Seven Sisters view, and receiving geometry about 18 ms per snapshot. Attribute which original presentation work remains necessary to the current camera and reflection pass before proposing any visibility-based suppression; preserve physics and water ownership independently of drawing. Qualify the existing receiving worker only after fresh coordinated GPU quiet acknowledgement; requests6428/6429/6439 remain unanswered and no GPU hold exists. Do not repeat the rejected cell index or cadence-budget increase. Physical movement remains far below real time; retain the analytical-transport and wet-impact/lip research route, with the existing Pro service failure visible. Preserve the running preview, capture any recurrence of 3 FPS, and keep joint physical, optical and practical runtime acceptance.

Waterfall cadence experiment rejected: an isolated 64 ms inspection allowance retained the same 1/120-second ticks and four-tick request cap. Forty actual native ticks, source shutdown/reopening, ten complete endpoint states and ten complete surface packets matched the unchanged 8 ms implementation exactly. Paused requests advanced no water. Whole CPU command work included physics, public snapshot, qualified surface construction and presentation packing, without a renderer/device. Baseline made 40 publications in 8595.18 ms; candidate made 32 in 7509.58 ms, only 12.6 percent saving. Candidate whole-command p95 was 284.48 ms (baseline 288.77 ms), failing the predeclared gate of at least 20 percent total saving and p95 at most 250 ms. These are CPU command durations, not measured native input latency or GPU timing. Candidate remains scratch-only; production scheduling is unchanged. No budget ladder or repeat was run. Native Seven Sisters remained running with source on, no reported error, and advanced from 31.8167 to 38.65 seconds during this investigation. The earlier native individual tick around 40 ms already exceeds its 8.33 ms physical increment by roughly five times; presentation changes alone cannot establish real-time runtime. Full acceptance remains 6/33, W06 active, ENERGY_UNKNOWN; prior native drain timeout and wet-impact/lip model stay open. Evidence: cascade-contract/cadence-parity.json, cadence-parity.ts, before-cadence.ts and cadence-candidate.ts.

Next action: attribute native collision candidate work and assess an immutable terrain spatial index so parcels query nearby faces instead of visiting every face each contact iteration. This differs from the rejected per-face footprint check, which still visited all faces and added overhead. Require conservative candidate coverage, original face order/tie behavior and all release-local validation, exact full-state/source/drain parity, and measured physical-tick savings before integration. Do not raise the 64 ms cadence allowance after its failed gate. Separating surface publication remains a possible scheduling design, but cannot alone overcome the observed physical-tick cost; keep control responsiveness and snapshot/state ordering explicit. Receiving-worker native qualification still needs fresh quiet-window ACK6428/6429/6439; no GPU hold or fresh ACK. The existing Pro wet-impact/lip question remains at its last verified service error. Keep live water usable and preserve all physical, optical and practical runtime acceptance.

Waterfall public snapshot checkpoint: native CPU attribution on 5235 parcels measured 16.30 ms per complete snapshot, dominated by parcel-copy construction and allocation. The public copy now uses a stable native record layout while retaining independent mutable vectors, optional property presence and the original fallback for extended metadata. Sixty complete old/new snapshot comparisons and 24 advancing states (including source off/reopen) are exact. Fifty warmed alternating samples average 17.2951 ms before and 10.2309 ms after, a 40.8 percent snapshot-operation reduction; this is not a matched whole-scene FPS gain. Public mutation isolation and extended metadata parity pass. Twenty-six focused tests pass across snapshot, provenance, terrain comparison and selected existing rollback/subnormal guards; scoped types pass with zero errors and zero suppressed diagnostics. The initial new test fixture omitted required startTime, was corrected, and its three tests rerun successfully. The prior full-flow drain/restart timeout remains open and was not rerun or raised. Native Seven Sisters advanced from 4.275 to 6.008333 seconds with source on, running true and no simulation/display error; closure is about -2.03e-13 cubic meters. Rendered proof shows 31 FPS, 22.53 ms CPU callback, 7.62 ms GPU and only 0.049x physical pace. Hot reload reset the selection; the development control handle was refreshed after two command timeouts and Seven Sisters was restored, without duplicating the renderer. Full acceptance stays 6/33, W06 active, ENERGY_UNKNOWN. Evidence: cascade-contract/snapshot-profile.json, snapshot-copy-parity.json, snapshot-copy-live-start.json, snapshot-copy-live-end.json, snapshot-copy-live-dom.txt and snapshot-copy-native.png.

Next action: investigate comparison presentation cadence as well as measured physical movement. The current inspection loop stops a batch after 8 ms, while the observed indivisible native tick costs about 40 ms; therefore one costly complete surface/publication commonly accompanies each 1/120-second tick. Test a bounded scheduling alternative against exact physical states and source/pause response before integration; do not change the timestep, drop water, fake motion or claim real-time acceptance. Receiving geometry still costs about 16.6 ms per snapshot on the main thread; qualify its existing worker with matched native OFF/ON timing and pixels only after a fresh quiet-window ACK. No new message after 6442, no ACK to 6428/6429/6439, and no GPU hold. Existing Pro wet-impact/lip question still displays Unknown error with Retry, not active generation. Keep the preview running and preserve full physical, optical and practical runtime requirements.

Waterfall rollback cost checkpoint: phase attribution measured about 30 ms per tick in two rollback saves, 34 ms in movement, and 19 ms per public snapshot on the retained native warm state (nested timings overlap). Internal rollback now shares frozen birth-section and release provenance while continuing to copy evolving parcel state. Public snapshots and saved states remain independent mutable copies. An alternating actual-code comparison from the same warm state exactly matched 48 complete states and arrivals, including source shutdown, reopening, rollback and replay. Forty warmed pairs reduced mean outer-checkpoint plus advance time from 80.9992 to 69.7707 ms (13.9 percent); this is an operation-level CPU improvement, not a matched FPS gain. A preceding conservative collision-footprint candidate exactly matched 12,900 sweeps and 48 states but slowed the measured operation from 48.68 to 53.69 ms; it was rejected and restored before this change. The focused regression run passed 59 of 60 tests. The existing 40.233333-second source/subnormal drain/restart test timed out at its unchanged 60-second limit and remains unresolved; no assertion mismatch was reported. Scoped types pass with zero errors and zero suppressed imported diagnostics. Native Seven Sisters advanced from 5.3917 to 21.3167 seconds with source on, running true, no failure or display error, and volume closure about -4.14e-12 cubic meters. Rendered proof shows about 32 FPS, 20.69 ms CPU callback, 6.49 ms GPU passes and physical pace only 0.054x. Overall FPS and physical runtime remain unacceptable; the reported 3 FPS episode was not reproduced in this observation. Full acceptance stays 6/33, W06 active, ENERGY_UNKNOWN. Evidence: cascade-contract/contact-phase-profile.json, provenance-parity.json, sweep-bounds-parity.json, provenance-live-before.json, provenance-live.json and provenance-native.png.

Next action: qualify the already implemented receiving-geometry worker with matched native OFF/ON timing and pixels after a fresh GPU quiet-window ACK; measured receiving geometry still costs about 14-16 ms per snapshot on the main thread. Requests 6428/6429 and reminder 6439 have no fresh ACK, so the worker remains default OFF and no GPU measurement hold is claimed. While awaiting coordination, investigate the measured remaining physical movement/public-snapshot costs with exact-state parity, preserving full accounting and source/drain behavior. Do not repeat rejected sweep bounds or raise the drain-test timeout without new evidence. The existing Pro wet-impact/lip question remains in service-error state, not generating. Preserve the current running water, capture any recurrence of 3 FPS, and retain joint physical, optical and practical runtime acceptance.

Waterfall worker cost checkpoint: an actual-code CPU profile attributes substantial work to surface construction, temporary allocation and physical stepping. The surface builder now writes face normals and original corners directly, reuses triangle indices and moves face-invariant validation/range work outside the vertex loop. Every prism volume/centroid check remains enabled; physics, water ownership and optics are unchanged. An alternating old/new comparison across 16 native Seven Sisters states, including source shutdown, exactly matched 22,911,648 uploaded attribute values plus packet ledgers and ranges. Twelve warmed pairs reduced mean construction from 133.00 to 97.98 ms (26.3 percent); this Node result is an operation-level improvement, not a whole-scene FPS claim. Twenty-three focused prism/packet tests pass; scoped types pass for all five changed files with one imported diagnostic suppressed in the four-file pass. Scoped header sync left four headers unchanged and did not write seven advisory dependents. The existing FPS panel now exposes the complete pre-send worker command, physics plus snapshot copying, surface plus qualification, and packing as off-main-thread elapsed times. PostMessage serialization, delivery and browser reply handling are outside that worker interval; nested totals must not be added together or to render CPU. Native rendered proof shows the new fields, Seven Sisters running with source on and no error, about 29 FPS, 24 ms CPU callback and 7.2 ms GPU passes. One live worker reading is 119.3 ms total: 55.6 ms physics/snapshot, 62.1 ms surface/checks and 1.6 ms packing. Physical pace remains about 0.049x; overall FPS and physical-runtime acceptance are unresolved, and the reported 3 FPS episode was not reproduced. Reload was required to replace an older telemetry callback; the Seven Sisters selection and running controls were restored. Receiving worker remains default OFF pending fresh quiet-window ACK6428/6429; no GPU hold or benchmark. Full acceptance remains 6/33, W06 active, ENERGY_UNKNOWN; native drain timeout and wet-impact/lip model remain open. Evidence: cascade-contract/worker-profile.json, contact-face-parity.json, before-contact-face.ts, contact-face-live.json and contact-face-native.png.

Next action: use the measured remaining CPU costs, including roughly 16-22 ms main-thread receiving geometry per snapshot and 50-80 ms comparison physics/snapshot work. Qualify the existing receiving worker with matched native OFF/ON timing and pixels after fresh GPU quiet coordination; keep it default OFF until qualified. Do not repeat the accepted face-copy comparison or previously rejected caches without new evidence. Preserve the current running water while capturing any recurrence of 3 FPS. Both in-app water tabs previously reported visible, so hidden-document suspension alone does not prove contention is removed. The existing Pro wet-impact/lip question is in service-error state, not generating; poll rather than blindly resending. Full physical, optical, accounting and practical runtime acceptance remain required.

Background river work and wet-Film checkpoint: the live river client now sends document visibility separately from manual Pause. Hidden workers retain water, stop recurring solver slices and field construction, still accept edits/inspection, and resume from the retained clock without simulating hidden wall time. Listener cleanup prevents disposed clients from receiving visibility events. Twenty-seven focused client/worker tests pass; four-file scoped types report zero in-scope errors and one imported diagnostic suppressed. Scoped dependency sync left both headers unchanged and did not write seven advisory dependents. Native-worker verification used an explicitly injected visibility fixture: direct raw inspection held physical time exactly at 645.1474812490939 seconds for 2.014 wall seconds, then resumed to 648.651217831609; manual pause stayed false and no error appeared. The fixture restored document visibility. This is protocol proof, not a real tab-switch or FPS gain: both open in-app water tabs report visible even after a focus switch, so this fix does not remove their current competition. Existing native diagnostics observed approximately 17-22 FPS in the river overview, CPU callbacks 35-54 ms, GPU passes 17-20 ms and receiving geometry 16-29 ms per snapshot; camera/state and concurrent load differ from prior captures. The 3 FPS episode remains uncaptured. Hot reload reset the scene; the existing Seven Sisters view is restored with source on, running true, physical time 4.8583 seconds and no error. The final rendered panel shows 28 FPS, 24.3 ms CPU callback, 5.7 ms GPU passes and 0.040x delivered physical speed; these are an observation, not a controlled improvement. Receiving worker remains default OFF pending fresh quiet-window ACK6428/6429; no START or GPU hold. Separately, actual four-layer Film wet/wet face increments are exactly opposite, including reversed flow under backpressure. Trial re-advance to an actual prefix, full late-failure rollback and replay are exact. Mass closes at 0.2 m3 and the mechanical ledger residual is 6.4e-14 J, with 5.1542 J numerical transport loss explicitly accounted. Endpoint interpolation differs by 2.9836e-5 m3 and stays rejected. Native open-edge hydraulic energy .371431696 J differs from material kinetic-plus-potential .616681696 J by pressure work -.24525 J; hydraulic momentum divided by mass differs from primitive velocity by .495227 m/s. A wet impact and pressure-free release model remain missing; these coplanar cells are not impact acceptance. The focused question in the existing Pro chat returned Unknown error, including one retry; no answer or duplicate chat exists. Full acceptance remains 6/33, W06 active, ENERGY_UNKNOWN; native drain timeout remains open. Evidence: cascade-contract/background-suspension-native.json, background-suspension-live.json, background-suspension-native.png and wet-film-prefix-result.json.

Next action: continue the user-prioritized FPS repair with the existing receiving-worker OFF/ON qualification after a fresh coordinated GPU quiet ACK6428/6429. Keep it default OFF until matched native timing and pixels qualify it. No benchmark or GPU hold is active. The in-app browser currently reports both water tabs visible, so do not claim automatic suspension has removed their competition; investigate the actual visible-view lifecycle before changing user-owned tabs. Poll the existing Pro question in chat6acd52f1-4028-83eb-947e-5311d13d7b99 after its service failure; do not blindly resend or create a new chat. Its missing physical transition is a finite falling sheet onto a pre-wetted ledge and pressure-free lip release. Reuse the now-verified native wet/wet flux and exact trial-prefix rollback, but do not convert pressure-bearing exports into material packets by division or energy correction. Continue useful independent performance work while research/coordination waits. Capture any recurrence of 3 FPS and keep native optics, water accounting and complete physical/runtime acceptance.

Waterfall row-frame performance checkpoint: river-path lookup is reused once per apron row, and the falling-water frame once per body row, within the current update only. Source changes, dry rows, moving water and the existing optics remain intact. An actual-browser old/new comparison matched 28,696,824 attribute values exactly across 43 states, including zero/normal/flood discharge, changing time, source closure and reopening. In 120 warmed alternating changing-time samples, CPU update mean fell from 12.00 to 11.55 ms and p95 from 16.00 to 14.90 ms. This is a modest 0.45 ms CPU saving, not a controlled whole-scene FPS gain. Twelve focused dry-section/secondary-deformation tests pass; scoped types report zero in-scope errors and one imported diagnostic suppressed. No exported signature or import changed. Native rendered inspection shows Seven Sisters running with source on and no failure: about 37-40 FPS, roughly 17-19 ms CPU callback, 4-5 ms GPU passes, 14-15 ms receiving geometry per snapshot and only 0.045-0.047x delivered physical speed. The performance panel distinguishes physical pace from drawn FPS and names measured costly operations. The reported 3 FPS episode was not reproduced and remains open. Receiving refinement remains default OFF, pending a fresh coordinated OFF/ON qualification. Full acceptance remains 6/33, W06 active, ENERGY_UNKNOWN; the prior native drain timeout remains open. Evidence: cascade-contract/row-frame-browser-result.json, row-frame-live.json, row-frame-native.png and before-row-frame.ts. The completed Pro pressure/prefix decision and Film counterexamples remain recorded in pro-film-pressure-prefix-response.txt and film-prefix-api-audit.json: reject endpoint interpolation and the +0.4905 J resting point insertion. Existing finite-source and layered-Film coupling must be reused; its supercritical-only boundary rejects wet receiver backpressure and is not a verified submerged-impact solution.

Next action: poll fresh quiet-window requests6428/6429, then qualify the existing receiving worker with the prepared matched native OFF/ON timing and pixel comparison before enabling it. No ACK, START or GPU hold exists as of this checkpoint. Do not repeat the exact row-frame comparison or the rejected atlas/cross-frame caches without new evidence. While coordination is pending, audit the existing finite-source/layered-Film path and add the smallest justified actual first-substep flux-prefix experiment with exact rollback, one pre-wetted face, a split finite pulse and a real outlet. Preserve pressure work separately from material momentum, native optics and complete accounting. Capture any recurrence of 3 FPS. The native scene is inspectable and running; do not repeat blank-root recovery or reset it merely after an observation timeout. Physical, optical and practical runtime acceptance all remain required.

Comparison readout isolation: the native CPU profile identified repeated RiverScene JSX work (about 618 ms of sampled self time over 26.94 seconds). Comparison publications now notify only WaterfallComparisonPanel through a stable external store; they no longer set parent RiverScene state. Every reading remains available, including while the panel is closed. Three focused tests pass, scoped checks report zero errors in three changed files (one imported diagnostic suppressed), and scoped dependency sync leaves both source headers unchanged. An isolated rendered component check published 102 readings while the StrictMode parent stayed at its initial two renders; source/pause controls and the latest clock remained correct. This is UI overhead removal, not a measured whole-scene FPS gain. The original water tab remains registered and its read-only WebMCP tool returns Water/unified, but DOM/CDP/screenshot inspection repeatedly times out at focus emulation. No simulation restart, extra native scene or GPU benchmark was launched. Builder GPU IDLE6416 was acknowledged; no START or hold is active. Receiving worker remains default OFF. Full acceptance stays 6/33, W06 active, ENERGY_UNKNOWN; the reported 3 FPS episode and prior native drain timeout remain open. Evidence: cascade-contract/fps-ui-attribution.cpuprofile and readout-controls-verified.png; source tests: WaterfallComparisonPanel.test.tsx.

Next action: recover inspection of the existing native water tab without duplicating or restarting active simulation merely after a timeout. WebMCP read-only step lookup works, while focus-emulated inspection is unavailable; distinguish this control limitation from a proven application freeze. Once measurable, capture the reported slow-frame episode and qualify the integrated readout change with live flow and physical pace. Coordinate a fresh quiet window before the prepared receiving-worker OFF/ON comparison; IDLE6416 produced no active hold. Keep receiving refinement default OFF until whole-scene timing and pixels qualify it. Independent work can audit the completed Pro Film prefix/energy contract; preserve full physical and optical acceptance.

Receiving-worker requalification: ten current native mapper updates exactly match the existing position, normal, index and owned-face arrays, with source buffers attached. Browser installation averages 3.16 ms; the same-update main-thread geometry rebuild averages 14.43 ms. Worker refinement averages 22.91 ms and is asynchronous elapsed work, not browser blocking. Current native stale-result rejection, missing-result fallback, floater positions and pool/standing face ownership also match exactly. Eight focused refiner/mapper tests pass. These CPU checks do not establish a whole-scene FPS or pixel improvement. The existing worker remains default OFF. Quiet-window request6409 and direct follow-ups6410/6411 await a fresh response; no GPU comparison started. A bounded current-source OFF/ON replay is prepared in receiving-current-benchmark.js. Live main water and Seven Sisters are restored running with source on, no reported failure, no held frame loop and no pinned time. Full acceptance stays6/33,W06 active,ENERGY_UNKNOWN and the prior native drain timeout open. Evidence: cascade-contract/receiving-current-parity.json and receiving-current-controls.json.

Next action: poll the existing Agora quiet-window request6409/follow-ups6410-6411 before launching the prepared current-source receiving-worker OFF/ON comparison. Verify the live registered identity and existing browser handles first. Run at most one bounded180-second window with matched camera/field, paused comparison physics, pixel checks and full restoration. Enable the existing path only if qualification supports it; do not build another receiving pipeline or repeat prior rejected caches. Until the window is available, continue independent RiverScene rerender attribution or the completed Pro Film prefix/energy API audit. Full water goal and practical runtime acceptance remain open.

FPS attribution and rejected-cache checkpoint: the tracker excludes asynchronous worker-prefixed durations from browser-blocking handler ranking and keeps them in Worker and snapshot readings with explicit limits. Twenty-nine focused tests and three-file scoped types pass with zero errors; dependency sync writes only the owned panel header. Two exact-output optimizations were rejected: density-atlas factoring averages 4.00 versus 4.01 ms, and section-row caching saves only 0.20 ms warm but worsens changing-flight workloads from 2.47 to 2.82 ms. The section candidate and tests are retained in scratch; the original waterfall source is restored byte-for-byte to its pre-experiment baseline. The accepted packed transport and earlier display/receiving repairs remain. A native running-water observation averages 20.40 FPS (17.66-22.89), physical time 1.758-2.225 s, with source/running true and no reported failure. This is ordinary live preview, not a controlled whole-scene improvement; the latest reported 3 FPS episode remains uncaptured. Full acceptance stays 6/33, W06 active, ENERGY_UNKNOWN and prior native drain timeout open. Evidence: cascade-contract/atlas-factorization-node.json, section-cache-browser-result.json, section-cache-invalidation-result.json, worker-diagnosis-live.json and worker-diagnosis-native.png.

Next action: continue the FPS repair from measured expensive browser work, especially receiving-water geometry and large RiverScene rerenders. Do not repeat rejected atlas factoring or section caching without new evidence. Preserve full visible water, physics and optics; retain slow-frame evidence for the reported 3 FPS episode. Obtain a fresh explicit quiet-window ACK before a controlled full-scene claim. The completed Pro prefix/energy contract remains the next physical-pace experiment: audit Film API and implement one pressure-bearing receiving face with event-cut substeps and full rollback, never deferred wet-contact physics. Full goal remains 6/33, W06 active, ENERGY_UNKNOWN.

One tracker measures every three.js canvas in Aralia: the toolkit in
`src/devtools/perf/`. It finds each renderer by itself, so a 3D surface needs
no code to be measured. One import at a page entry puts the display on the
page. The display is an fps pill in the lower-right corner; Alt+P cycles it
to the full panel, then off.

Since 2026-09-29 the panel also DIAGNOSES a frame. It says whether the frame
time is only the display's rhythm, what each render pass cost on the CPU and
the GPU, whose triangles they were, what the camera sees, what made each slow
frame slow, which memory counts move, and how a marked reading compares with
the live one. See "What each number means" below.

## Waterfall comparison repair

Residual FPS checkpoint: the original waterfall no longer builds invisible legacy droplet transforms. Impact mist reuses its canonical section and evaluates only the four vertices actually sampled instead of rebuilding all 48 per puff. The full body uses the same extracted deformation formula. Old/new body and mist attributes and instance matrices match exactly at Q=1.5 and Q=12 across six times, and through source closure/reopening at four more times. Warmed high-flow update calls fell from 48.3-57.4 ms to 16.6-25.8 ms; this is a local CPU comparison, not end-to-end FPS. A subsequent 20-second same-camera live Seven Sisters sample with accumulated water averaged 24.9 FPS (19.8-28.3 across one-second readings), spanning physical time 8.008-8.575 s. The source and solver remained running, with 5188 parcels, 83826 surface vertices, no simulation/display error and 0 unresolved surface volume. The tracker now separately measures worker-message reads (24.6 ms mean), water installation (6.8 ms) and controls (0.14 ms); the aggregate includes these phases and must not be added to them. Message access measures lazy browser decoding plus its access overhead, not solver time. Eleven focused dry-tail/secondary-deformation tests pass; scoped types have zero in-scope errors with one existing imported diagnostic suppressed. Ordinary live preview only; no isolated GPU benchmark. Complete runtime, optical and physical acceptance remains open: 6/33, W06 active, ENERGY_UNKNOWN. Proof: cascade-contract/fps-residual-profile.json, fps-mist-parity.json, fps-mist-pulse-parity.json, fps-mist-live.json and fps-mist-live.png.

FPS repair checkpoint: the user reported 3 FPS in the selected Seven Sisters comparison. The live CPU profile attributed the main stall to contact-surface construction and prism qualification in worker-message handling. Scalar arithmetic preserves the previous results; the exact builder and all checks now run in the existing comparison worker, which transfers used geometry buffers to the existing renderer. Hidden diagnostic marker quads are built only when requested. On the retained 7.708 s state (5,188 parcels and 83,826 vertices), the old main-thread rebuild took 311.5 ms; prepared-buffer installation took 3.6-5.8 ms. Every compared geometry attribute and the accounting receipt matched exactly. A subsequent 20-second live sample at the same camera, 8.108-8.650 s physical time and the same parcel/vertex counts averaged 21.5 FPS (12.3-24.5 across one-second readings), with no simulation or display error and zero reported unresolved volume. This is ordinary live-preview evidence, not an isolated GPU benchmark. The tracker now shows between-frame operation mean, p95, worst, frequency and age, ranks measured blockers and labels unaccounted frame time as unknown rather than spare capacity. Worker construction is explicitly labeled off-main-thread. Eighty focused tests pass; scoped types have zero in-scope errors and one pre-existing imported diagnostic suppressed. Remaining main-thread callback and original river snapshot work still exceed the frame budget; comparison physical pacing is still below real time. No realism or physical acceptance gate changed: 6/33, W06 active, ENERGY_UNKNOWN. Proof: cascade-contract/fps-before-profile.json, fps-retained-state.json, fps-packet-parity.json, fps-after-live.json and fps-after-preview.png.

## Evidence summary and measurement limits

The panel starts with a measured budget result or an unresolved pacing result.
It ranks the three most expensive CPU passes. The renderer probe already
subtracts nested children from parent CPU timings. CPU callback time includes
renderer submission and possible
GPU back-pressure. It does not measure worker execution. Slow-frame counts mean
intervals above 33.3 ms in the last second; a whole window above that threshold
is sustained slow pacing, not a series of isolated hitches.

Frame statistics cover one second. CPU and GPU averages cover up to 120 measured
samples, and pass CPU averages cover up to 60 samples. These windows can differ
substantially at low FPS. A stable rhythm is inferred from frame intervals; it
does not prove monitor refresh rate or display waiting. The work reading no
longer assigns residual time to the display. Triangle counts describe submitted
load and do not establish a cause.

Hidden-tab transitions clear timing evidence even when callbacks stop. The first
resumed interval is excluded. Gaps over one second also reset CPU, GPU, pass and
stall evidence. Such gaps may be a suspension or a genuine long blocking task;
use a browser trace to investigate rather than interpreting the excluded gap as
normal visible throughput.

HUD snapshot sampling runs every 250 ms and exposes its elapsed cost. That cost
excludes React rendering and renderer-probe overhead. Scene coverage remains
on request. WebGPU timing uses the toolkit's own timestamp writes on every
physical render/compute pass when the device exposes timestamp-query and no
other timer owns it. Four fixed readback slots resolve asynchronously. A full
pool, a counter reset, conflicting writes or overflow discard whole frames.
The sum excludes uploads, copies, queue gaps and presentation. The installed
three r172 info timestamp path remains unreliable and is never read as GPU duration.

The live river forwards its field-build and edit-patch clocks, solver pace and
latest completed worker utilization window. Utilization divides elapsed slice
time by the actual wall-clock window; it is not hardware CPU usage. Stepping,
field construction, edits and port submission are separate. Window age is
explicit. Snapshot delivery retains the mapper's existing latest-wins and
one-unacknowledged-snapshot contract. The client's bounded snapshot log measures
callback application, ACK submission and handler elapsed time. The view measures
texture queueing, mirror field assignment and geometry rebuilding, including
triangle indexing. Actual upload cost belongs to the renderer probe.

The local wiring remains in gitignored Design Preview RiverScene.tsx. Tracked
client/view/worker APIs hold the telemetry; the preview is not silently force
tracked. The client callback may include handles and React state scheduling, so
its application duration can exceed the view's own total.

Diagnostic overhead now has a bounded, ten-second ledger for renderer probe
bookkeeping, graphics bookkeeping, scene inventory, HUD sampling and React
subtree render duration. Read it through window.__araliaPerfOverhead.snapshot().
The clocks exclude the renderer/upload operation they observe. Very frequent
calls aggregate in 100 ms buckets; window edges have up to 100 ms uncertainty.
These are measured components, not a complete overhead claim: browser layout,
paint, clock calls and the ledger's own recording require an external trace or
tools-on/tools-off comparison. React duration is available in development.

Before/after marks retain the detailed comparison view. Keep camera, surface
size, solver pace and visibility constant, change one variable, and allow the
120-sample window to settle. A single marked window is not a benchmark.

## Active river performance goal

Agora task agora-cb1a, owning chat 01a107ac-dad8-7901-903d-93c774d3645b.
All eight items remain in scope. Instrumentation is not optimization acceptance.
The current waterfall owners are making visual changes in the shared checkout;
comparison requires a frozen source set and the same hydraulic snapshot.

| Item | Current evidence and remaining acceptance |
|---|---|
| 1. Frame attribution | Saved browser CPU profile identifies standing-sheet rebuilding, waterfall mesh animation, renderer submission and uploads. Native WebGPU pass timestamps now work and have rendered proof; a complete browser trace also separates task elapsed time from thread CPU. Queue gaps and presentation remain unmeasured; no residual duration is labeled as waiting. |
| 2. Snapshot and upload measurement | Implemented phase telemetry and bounded client handler log. Live view geometry measured about 30-80 ms; queueing and mirror field assignment near zero. Renderer upload instrumentation remains separate. Timing tests pass. |
| 3. Snapshot optimization | Open. ACK backpressure already exists. Per-face index arrays removed with floater-query tests. Edge sample caching preserves exact native arrays but shows no build-speed benefit; disabled by default. Buffer reuse preserves native output but a replay comparison shows no repeatable gain; remains unused. Receiving refinement is integrated with default OFF. Native geometry, floater, pixel, stale/fallback and actual course-edit checks pass. Live snapshot application falls from about 22 ms to 3 ms; fixed-field replay confirms callback and p95 gains with mixed mean pacing. Default enablement remains open. |
| 4. Reflection optimization | Open. Matrix reuse preserves output within normal one-bit half-float variation but does not improve normal pacing. Experimental setMatrixReuse stays off by default. Integrated ground batching passes warmed native whole/lower/shadow pixel parity and reduces native opaque submissions, with a short controlled first-pair mean gain. Ground defaults remain off pending the owner decision. Preserve existing frustum culling and distant tree stand-ins. |
| 5. Main scene optimization | Open. Integrated ground batching preserves original editing and shadow tiles; warmed native pixels, moving-camera fallback and attribute invalidation pass. Short paired timing favors batching, with final baseline drift recorded below. Default enablement remains open. |
| 6. Solver utilization and lifecycle | Fast mode about 99% elapsed busy, mainly stepping. Paused windows measure zero stepping/fields. Separate work messages prevent stale paused readings. One-pending-slice scheduler fixes resume/edit duplicate chains with race tests. Live five-cycle pause/resume check keeps idle slices at 99 before / 109 after per ~1 s, with zero stepping/fields. The native 900 s safety-cap transition is verified. Four actual worker-role policy tests cover the 45 s minimum, 900 s cap, edit/top-up restart, explicit fast mode and paused edits. Native identity-edit restart now passes with healthy=true and zero restores; no hydraulic equations changed. |
| 7. Tracker overhead | Component clocks implemented and tested. Reversible measurement bypass now suspends probe bookkeeping, graphics clocks, inventory, browser reports and HUD polling; native rendering continues. A full tools-on/off comparison is diagnostic only because of first-pair drift and a possible pre-run source reload; a controlled repeat gives observed bracketed mean overhead of 1.50-2.60 ms for its frozen-field conditions; a universal bound is not claimed. |
| 8. Controlled validation | First frozen-field comparisons complete; performance gains rejected where not demonstrated. Same camera, 1654x968@1, pinned time, paused hydraulics and visible tab. Full improved live-path acceptance remains open. |

Disposable evidence and original source copies are in ignored
.agent/scratch/river-perf-goal/. The baseline CPU profile is exploratory rather
than a controlled before/after run. Focused validation: riverWorkMeter (3),
riverLiveClient (3), perfOverhead (2), rendererProbe (17), perfSession (25): all
50 passed at instrumentation stage. Later river checks total 18 passing tests:
client (4), work meter (3), scheduler races (3), matrix policy (3), receiving
geometry (3), floater triangle queries (2). This is 62 affected checks across
runs; it is not a repository-wide test claim. Subsequent five-file scoped
typecheck also passes with zero in-scope or suppressed errors. No commit or
push requested.

### Native worker and scheduling checkpoint

A real browser module worker runs RiverReceivingRefiner with the current native
half-float fields, water sheet and ownership mask. Its 43,099-vertex output
matches the view path exactly: positions, normals, full triangle indices and
owned standing indices. Only newly created output buffers transfer; the input
buffers remain attached. Three focused parity/ownership/transfer checks and
scoped types pass. The helper now has a default-OFF mapper/client/view integration. Configuration
uses the authoritative view mask, its version and a unique ID across replacement
views and enable transitions. Failed or stale preparation uses the existing
view path. Native routing and parity pass; actual bed-edit invalidation and
controlled live-path performance acceptance remain open.
Cold worker construction took 573 ms; three refinements took 53.8/40.5/38.4 ms
against 32.9 ms in the view. Shared CPU activity makes those diagnostic timings,
not an FPS result. Proof: receiving-worker-proof.json in ignored scratch.

A complete 13.12 s browser trace identifies 44 snapshot callbacks totaling
1,403 ms elapsed / 1,373 ms thread CPU, with a 59.9 ms maximum. The animation
callback wrapper, which includes the native render loop, totals 10,168 ms
elapsed / 9,992 ms thread CPU. That is not probe overhead. Main-thread complete
task intervals occupy 99.7% of the trace after unioning overlaps. Paint totals
85 ms and layout 96 ms; these nested categories are not added to callbacks.
This shared-source diagnostic does not establish a quiet-window throughput
gain or identify GPU/display waiting. It does support optimizing snapshot
application and native rendering rather than labeling residual frame time
as waiting. Proof: browser-trace-complete.json and browser-trace-summary.json.

Small FPS labels now use PerfSession.frameReading, sharing exactly the panel's
frame window and stopped/hidden policy. They no longer allocate full pass,
upload, stall and memory diagnostics. All 31 affected session/inline-HUD checks
and a three-file scoped typecheck pass; the native badge and panel have rendered
proof in lightweight-badge-native.jpg. This removes unnecessary diagnostic
construction, but a complete tools-on/off overhead bound remains open.

Native WebGPU measurement bypass has now been exercised with the pass clock
installed: native frame counts advance while measurement is off, sessions clear,
and fresh GPU samples return after re-enabling. No persistent runtime patch
remains. This proves lifecycle behavior, not the full overhead bound.

Scratch terrain batching reduces ground mesh submissions substantially, but
rendered acceptance fails at small edge differences. The first throughput run
also preceded an index-attribute correction, so it cannot establish an accepted
gain. Exact single-tile clones reproduce baseline variation; combining tiles
still changes some rendered edge channels. No batching is installed. Preserve
native terrain ownership, culling, editing and shadows when investigating draw
order. Proof: terrain-comparison.json, terrain-quality-repeat.json and
terrain-single-clone.json. Parent owns current Scene edits through Agora.

Shared cliff boundary-light preparation was observed stalling startup. Its
owner moved preparation into a worker; that change requires its own native
readiness and realism proof. It is separate from receiving-sheet refinement.
The original river tab is responsive again, with normal solver/render/measurement
settings restored and the temporary recovery tab closed. Failed or reloading
captures are excluded from FPS comparisons.

### Quiet overhead, batching parity and auto-pace follow-up

The next full-tools on/off/on/off/on comparison keeps camera [45, 185, 92],
drawing buffer 1654x968 at DPR 1, one native field, time 10 and visible tab fixed.
Eight-second runs record mean 38.70 / 34.62 / 35.75 / 34.42 / 36.10 ms,
p95 51.0 / 45.6 / 45.1 / 46.5 / 47.9 ms and 159 / 117 / 131 / 113 / 127 intervals over 33.3 ms.
Frame counts are 208 / 233 / 224 / 234 / 223; measured sessions are 1 / 0 / 1 / 0 / 1.
The last on means differ by 0.35 ms and the off means by 0.20 ms. Bracketing
paired mean differences are 2.60 ms and 1.50 ms. This gives an observed overhead
range for these conditions, not a universal maximum or a guaranteed FPS gain.
The first on run is still slower than later on runs. No report attributes the
whole difference to one component or adds overlapping clocks.

The benchmark exceeded its requested quiet-window deadline. Passive pause
samples bound the actual overhead interval to about 06:20:22-06:21:14 local.
Agora receipt 3901 independently attests no parent GPU, heavy CPU or renderer
source work through 06:21:14. Thus parent work did not contest these samples.
Future runs must record exact start/end UTC in the script; prompt receipt and
model-side completion polling proved too slow for a strict short deadline.
Proof: overhead-repeat-with-settling.json in ignored scratch.

A two-second scratch quality experiment merges consecutive native depth-sorted
ground meshes separately for main and reflection cameras. It uses original
frustum spheres before merging, retains primitive order and native attributes,
and renders only 105 batch meshes instead of 842 originals. All repeated/cross
mode comparisons vary by at most one half-float bit with zero channels over
two bits, consistent with baseline variation. No batching is installed. Fixed
camera parity does not prove a normal-frame FPS gain, camera movement, bed-edit
invalidation or shadow rebaking. Proof: terrain-depth-proof.json.

A passive native observation follows auto pace from 461.67 s to 904.38 s of flow,
including temporary benchmark pauses. Fast mode stops at 900.27 s, the unchanged
900 s safety cap. Outflow 1.855 m3/s against inflow 1.5 m3/s remains outside the 5%
threshold; this is a capped transition, not hydraulic settling. Five sampled
seconds remain in auto real-time mode; the final rate is 1.013x with zero restores
and healthy=true. Worker elapsed busy drops from about 99% to 63.5%, with separate
stepping/field clocks. The bounded observer stops itself. This does not yet
verify an identity edit restarting fast mode or the minimum 45 s settling branch.
Proof: auto-settling-observation.json.

Four focused riverWorkerPace tests now drive the actual worker controller with
staged field clocks. They verify matching outflow cannot stop fast mode before
45 s; an unsettled field stops at 900 s; identity edits and top-ups reset the
minimum; explicit fast mode overrides settlement; and paused edits restart the
policy while stepping waits for resume. The scoped test typecheck reports zero
in-scope or imported errors. Hydraulic stepping is a fixture, so these are
controller-policy tests, not evidence that a real river has hydraulically
settled. Native identity-edit restart is verified in the later live edit receipt below. No worker controller
or solver equations changed for these tests.


The receiving integration is now applied with the worker path OFF by default.
Fourteen focused mapper/client/refiner checks pass. A six-file implementation
typecheck and separate two-test-file typecheck each report zero in-scope or
imported errors. Mapper fixtures prove latest-wins, accumulated field time,
one-unacknowledged snapshot, ownership replacement, transfer safety and base
delivery after constructor/refinement failure. They do not prove hydraulic
numerical equivalence; the existing solver equations are unchanged.

The actual native mapper route was exercised at UTC 04:52:33.929-04:52:36.673
in an Agora correctness window. It produced 43,175 vertices. Position, normal,
full indices, standing indices and landing indices match the existing view
path exactly; all six floater placements match. Original field/sheet/mask
buffers remain attached. A repeated baseline changes 1,243 half-float channels
by one bit; cross-route output changes 1,192, also by at most one bit and with
zero changes over two bits. Disable/re-enable rejects the old packet; stale
and failed preparation rebuild the exact native fallback. No browser errors
were recorded. The run restored worker OFF, normal rendering and unpaused
hydraulics. Proof: receiving-native-proof.json and receiving-native-proof.jpg.
This establishes correctness for one native snapshot, not live FPS improvement
or actual bed-edit acceptance. Default enablement remains gated by those checks.

### Native receiving improvement and edit acceptance

A receipt-based Agora freeze keeps other GPU, heavy CPU and source work out
of five native auto real-time runs. Camera [45, 185, 92], drawing buffer
1654x968 at DPR 1 and animation time 10 are fixed; hydraulic fields evolve.
OFF/ON/OFF/ON/OFF mean frame times are 29.19 / 27.70 / 30.16 / 27.73 / 31.24 ms;
p95 is 51.4 / 38.0 / 53.0 / 37.0 / 55.2 ms. Intervals over 33.3 ms are
37 / 37 / 44 / 30 / 54 out of 274 / 290 / 266 / 289 / 257 intervals.
Main snapshot application falls from 21-22 ms to about 3 ms. All 64 candidate
snapshots use matching preparation with zero refinement errors. Bracketed
mean improvements are 1.97 and 2.97 ms; the evolving field and baseline drift
remain explicit limits. Identical-field timing and final owner acceptance
still gate default enablement. Proof: receiving-live-benchmark.json.

Native identity edit restarts auto fast mode from a capped real-time state.
A reversible 0.1 m course edit increments mask version 1 to 2; restoring the
original edit increments it to 3. Both changes use new IDs. The actual Scene
rejects the old preparation and receives matching preparation after restore.
Edit state is restored exactly, healthy=true and restores=0. Worker OFF,
handlers, camera, drawing size, animation and pause settings are restored;
auto remains fast because the identity edit intentionally restarts settling.
Actual work spans UTC06:18:21.983-06:19:38.937. Command/pickup time made the
start-ACK-to-completion interval exceed the initial 90 s estimate. Agora3997
confirms the explicit-release hold still excluded competing work. The window
was released before analysis. Proof: receiving-edit-proof.json.

### Terrain submissions and optional helper

The corrected depth-order batching experiment has a five-run normal-frame
comparison at the current side camera and1353x726, with a fixed native field.
Reflection draws fall266 to68, CPU about4.1 to1.2 ms; main draws fall125 to48,
CPU about2.2 to0.75 ms. Submitted triangle counts match. Means stay near16.7 ms
because both modes reach the60 FPS floor; p95 is20.3/19.6/20.5/19.2/20.4 ms.
Cross-mode pixels differ by at most one half-float bit, with zero changes over
two bits. This proves lower submission CPU under these conditions, not a live
FPS increase. Actual UTC05:57:18.695-05:58:08.820; restored before the sampling
deadline. Proof: terrain-depth-benchmark.json. This camera/size differs from
the original low-FPS view and is not compared directly against that view.

RiverGroundBatch is integrated in the Scene with default OFF, with six focused checks
and a two-file scoped typecheck reporting zero errors. It retains original
tiles for editing/shadows, uses native frustum membership and primitive order,
falls back while cameras move or preparation is incomplete, invalidates edited
attribute versions, and restores the canonical Scene array even on failure.
Shadow refresh and unsupported shared-material/transform layouts stay native.
Preparation uses a soft1 ms budget with one bounded group finishing first.
The reviewed ground-batch-proposal/integration.patch is applied. Actual Scene and helper scoped typechecks report zero in-scope and imported errors. The Scene and helper are returned to their owner for one dependency-header wave.
Native camera/edit/shadow/pacing acceptance remains open; no batching is enabled.


### Current frozen receiving and integrated terrain checks

The receiving replay holds one native field, camera [45,185,92], water time10,
1654x968 drawing buffer, visibility and paused hydraulic solver constant.
It replays that field at4Hz through the native callback, actual refiner and
native transfer list. Five8s OFF/ON/OFF/ON/OFF samples ran from07:11:30.530
through07:12:26.212 UTC in the Agora source/CPU/GPU hold. This is replay
acceptance, separately supported by the earlier actual live-mapper receipt.

Mean frame times were26.97/29.74/27.44/25.87/26.89ms; p95 was
49.8/42.8/51.7/37.7/49.3ms. Samples297/269/292/310/298 had
35/71/35/42/33 intervals over33.3ms. All runs received32 snapshots; both
enabled runs matched32 prepared configurations. Mean application time was
20.90/3.15/21.61/3.01/20.25ms. Every adjacent pixel comparison differed by
at most one half-float bit, with zero differences greater than two bits.
Input buffers remained attached and controls were restored. The current user
surface was1924x985 and was restored; it is not the benchmark surface.
Proof: receiving-frozen-benchmark.json in ignored river-perf-goal scratch.

This verifies main-thread callback reduction and repeatable p95 improvement.
Mean frame performance is mixed and over33.3ms interval counts increase in
the enabled samples. It does not establish a blanket FPS or pacing benefit.
Receiving remains default OFF pending the combined acceptance decision.

The first actual integrated ground check ran07:15:44.955–07:15:53.278 UTC.
Moving-camera and terrain-version changes fall back to canonical original
tiles; invalidation and restoration pass. Eight native shadow-render calls
each retain all842 original terrain casters. Lower-river pixels match exactly
before shadow refresh. The first whole-river and post-shadow AB comparisons
change significantly, while switching back after preparation matches the
batched image within native noise. This initial comparison is not visual
acceptance; a warmed native comparison is required to distinguish preparation
state changes from a batch regression. The baseline receipt is preserved in
ground-native-first-proof.json; source and defaults are unchanged. A repeat
warms both geometry paths before comparing and records exposure on each side.
All temporary controls and source attributes were restored before release.

The earlier browser still held a pre-ground View. Actual readiness now checks
setGroundBatch exists on the current View after the coordinated source freeze.
Source writes triggered repeated Vite full reloads; no timing is accepted
across a View replacement. Ground and combined normal-frame gates remain open.


### Warmed native terrain and final short comparisons

The warmed integrated ground repeat passes: whole-river AA/AB/BB/BA differ
by at most one half-float bit; original lower-river, shadow-refresh and restored
terrain comparisons are exact. Exposure is identical on both sides:0.662533
for the whole river and0.917224 for the lower river. Moving-camera and source
attribute-version invalidation use original tiles and restore the canonical
children array. Native shadow priming retains842 original terrain casters.
The first mismatch above was not repeated after warming both paths. This
accepts pixel parity for these tested states; it does not attribute the initial
mismatch to a specific subsystem. Proof: ground-native-proof.json.

Final paired comparisons use five4s samples each, keeping source/API,
camera [45,185,92],1654x968 buffer, pinned time10, visibility and paused
hydraulics fixed within each comparison. Source, numeric fixture builds and
other GPU proof remained held through explicit restoration and release.

Ground alone: mean36.79/33.73/37.43/34.35/46.24ms; p95
46.3/41.9/46.6/41.2/68.5ms. Samples108/118/107/116/87 had
78/61/83/77/85 intervals over33.3ms. The first bracket improves mean
by3.37ms, about9.1%, with lower p95. The final native baseline drifts and
has a169.8ms p99, so the second bracket is weaker evidence. The earlier
normal-frame prototype also reduces reflection submissions266→68 and
main submissions125→48 without changing triangles, at a different camera.

Combined ground plus receiving replay: mean63.99/43.07/54.86/23.35/39.54ms;
p95110.6/119.4/91.4/37.8/65.1ms. Samples62/91/73/171/101 had
53/38/72/16/61 intervals over33.3ms. Adjacent pixel comparisons remain
within one half-float bit. Mean favors the enabled modes, but the first
enabled p95 worsens and baseline drift/long outliers are substantial. Four
seconds does not establish a universal FPS bound or stable tail behavior.
The outlier cause is unmeasured in this run; it is not labeled garbage
collection. Proof: ground-final-benchmark.json and combined-final-benchmark.json.

Actual scripts ran07:23:57.619–07:24:30.455 and07:25:03.192–07:25:38.234
UTC. The span including the inter-script gap is100.615s, exceeding the100s
planned GPU interval by0.615s; preparation and release receipts add time.
No within100s claim is made. Independent parent hold receipts exclude
source/build/GPU interference through release. Controls restore each script's
initial user pose and surface; those differ between comparisons, so no
cross-comparison baseline equivalence is claimed. Both comparisons restore
default-OFF behavior. Ground/default receiving decisions are returned to the
source owner through Agora; final acceptance remains open.

The goal is currently blocked pending source-owner default acceptance and
current-source verification. The owner kept defaults OFF during water-quality
proof (Agora4062). Flood, receiving-mask seam and waterfall changes followed
these captures. Saved timing and parity receipts apply to their frozen tested
version, not automatically to the later source. On resume, verify the current
Scene, reacquire exact Agora identity/locks and coordinate a new source/GPU
freeze before accepting defaults. No optimization source edits or GPU work
were performed while recording this blocked checkpoint.

### Frozen-field comparison evidence

Agora coordinated a full source freeze and closed the other GPU proof tab.
The snapshot stays fixed during measurements, camera at [45,185,92], water
animation time 10, drawing buffer 1654x968@1. Queued field application was
temporarily held for the benchmark and restored afterward; the solver and
normal water animation were resumed. No persistent runtime patches remain.

| Experiment | Before A | Candidate B | Before A repeated | Decision |
|---|---|---|---|---|
| Standing geometry, 12 builds each, mean / p95 ms | 26.41 / 29.90 | 26.88 / 31.40 | 26.78 / 30.30 | Field-sample cache does not improve this native 42,972-vertex fixture; default off. |
| Matrix reuse, normal 8 s runs, mean / p95 ms | 32.9 / 41.0 | 33.3 / 43.0 | 32.1 / 40.8 | No demonstrated normal-pacing gain; default off. |
| Matrix reuse, GPU-drained 80-frame runs, mean / p95 ms | 60.92 / 75.30 | 59.21 / 73.70 | 60.47 / 72.90 | Slightly lower drained elapsed time does not establish an FPS gain or GPU duration. |

Normal runs recorded 245/242/251 frames; 111/110/85 exceeded 33.3 ms.
Draw counts and triangles matched at 985 / 19,372,144. Original/cached geometry
positions, normals, full indices and owned standing indices matched exactly.
Rendered half-float channels changed by at most one bit: A-to-A 1,179,
A-to-B 1,113, B-to-B 1,329 of 6,404,288 channels. Cross-mode differences were
smaller than repeated same-mode variation. This supports preserved output,
not exact deterministic pixel equality.

The low-FPS issue remains unresolved as a complete optimization goal. A
paused, fixed field approaches 30 FPS in this comparison, while the live
fast-settling run was about 14-16 FPS. That contrast combines snapshot costs,
solver contention and changed work; it does not isolate any one of them.
Next controlled experiments should separate worker contention from snapshot
application, then optimize the proven cost without lowering visual quality.
Full browser/tool overhead and automatic settling acceptance also remain open.
Targeted MemPalace mining is deferred while this performance goal remains active.

Proof: ignored matrix-benchmark.json, combined-comparison.json and scheduler-lifecycle.json under
.agent/scratch/river-perf-goal/. A failed source-reload capture was discarded.

### Worker and snapshot isolation checkpoint

A later visible-tab experiment held the native field, camera [45,185,92],
animation time 10 and drawing buffer 1654x1036@1 constant. Five eight-second
runs recorded paused / fast worker without snapshot application / paused /
same-snapshot replay at 2 Hz / paused. Mean frame times were 38.4 / 49.5 /
38.7 / 38.0 / 36.3 ms; p95 was 50.2 / 61.0 / 48.9 / 58.3 / 50.8 ms.
Draw counts and triangles matched throughout at 948 / 18,219,369. Native
snapshot replay rebuilt geometry in about 32 ms and produced timer-attributed
slow frames. Other agents reported concurrent CPU checks, so this run is
preliminary and does not meet the quiet-window causal acceptance gate.

Proof: ignored isolation-comparison.json. Its message-count field is invalid:
the bounded log was full, so subtracting lengths reported zero. The disposable
experiment now counts timestamped entries instead; production logging was
already bounded correctly. Temporary application overrides, solver pace and
animation controls were restored. No runtime patch remains.

The restored automatic solver was observed at 1,239.97 s, fast=false,
rate 0.986, healthy=true, with 409.9 ms stepping and 68.1 ms field construction
in a 1,001.8 ms window. This confirms a real-time endpoint; an edit-to-settled
transition still needs an explicit lifecycle receipt.

### Further frozen-field and diagnostic checks

A repeated quiet window with no other GPU tab or solver/fixture run held the
field, camera, animation time and 1654x1036@1 buffer fixed. Paused / fast worker
without snapshot application / paused / 2 Hz same-snapshot replay / paused
gave mean frame times 32.6 / 44.8 / 43.0 / 42.6 / 34.2 ms and p95
43.8 / 60.0 / 56.9 / 60.4 / 42.3 ms. The middle paused run included a 457 ms
outlier. Counts matched at 948 draws and 18,218,083 triangles. Fast mode
delivered 29 acknowledged snapshots while their application was held and
reported 99.5% elapsed busy. Baseline drift and outliers limit a precise
causal split; this is not an accepted optimization result.

An exterior-displacement sampling candidate used the existing ownership bounds.
Its native 42,070-vertex output matched positions, normals, full indices and
owned indices exactly. Four sets of 18 builds measured mean / p95 ms:
original 19.38 / 23.30, bounded 18.29 / 21.00, original 19.94 / 26.90,
bounded 19.81 / 26.90. The gain was not consistent, so the production path
was not changed. Proof: ignored quiet-isolation-comparison.json.

The unused riverGeometryBuffers.ts experiment retains native attribute/GPU
buffer identities only when every attribute and index has a matching layout,
type and capacity. It adopts exact new arrays without another copy, skips
uploads for unchanged arrays, and falls back atomically when wet topology needs
different capacity. Four focused tests and a two-file scoped typecheck pass.
It is not wired into production and has no accepted FPS benefit yet.

For a full overhead comparison, window.__araliaPerf.setMeasurementEnabled(false)
suspends automatic probe sessions, GPU queries, browser long-frame observation,
inventory scans, graphics clocks and HUD/badge polling. Scene draws, uploads
and solver messages still run. Restore with setMeasurementEnabled(true), and
read measurementEnabled(). This does not persist a preference. Panel mode and
comparison marks remain; automatic timing sessions restart fresh. Installed
wrappers retain one cheap bypass condition, so an A/B result measures active
diagnostic overhead rather than the cost of loading no toolkit at all.

Rendered bypass proof: native frames advanced from 2,949 to 3,298 over 18.09 s,
camera and paused=false unchanged, measured sessions absent. Re-enabling
restored the live panel and badge. This verifies bypass behavior, not an FPS
gain: hydraulics advanced during that check. Proof: ignored bypass-lifecycle.json,
bypass-off.jpg and bypass-restored.jpg. The focused bypass wave passes renderer
(19), overhead ledger (2), control (1), inline FPS (5) and overlay host (4)
checks across runs, with seven implementation files reporting zero scoped or
suppressed type errors. A fake performance clock initially made the inline
fixture appear stopped; the fixture now fakes only interval scheduling.

A browser trace collected during shared GPU activity lost older CDP event
chunks. The saved browser-trace-partial.json explicitly records truncation;
it cannot establish complete overhead or scheduling attribution. A shorter
streamed trace or the controlled bypass comparison is still required.

### Native GPU clock and further comparisons

The toolkit now supplies its own physical-pass WebGPU timestamps instead of
reading r172 renderer.info. Five focused clock tests cover aggregation, delayed
readback/pool pressure, partial-frame rejection, ownership/disposal and failed
resource allocation. Together with 19 probe checks, all 24 pass; the two
implementation files report zero scoped or suppressed type errors. Native
rendered proof collected 120 GPU samples without validation errors: pass sum
14.49 ms mean / 14.81 p95, alongside 45.72 ms CPU callback elapsed. Reflection
was 18.20 ms CPU / 2.96 ms GPU with 610 draws; main scene 10.42 / 10.15 ms
with 327 draws. This live snapshot is diagnostic, not isolated causal proof.
The GPU sum omits work outside passes; CPU and GPU may overlap. Proof:
ignored native-gpu-clock.json and native-gpu-clock.jpg.

A quiet native snapshot replay used eight snapshots, 2 Hz application, the
same camera and 1654x968 surface. Original/reuse/original/reuse eight-second
runs measured mean 40.6 / 37.5 / 35.4 / 36.9 ms and p95
60.0 / 56.0 / 53.0 / 56.5 ms. Application means stayed about 25-26 ms.
Twelve of sixteen replacements reused compatible layouts in each candidate
run. Positions, normals and indices remained exact native arrays. Half-float
pixel differences were AA 457 / AB 306 / BB 457 of 6,404,288 channels,
maximum one bit. The benefit was not consistent, so buffer reuse is unused.
Proof: ignored buffer-comparison.json.

A separate completed-native-frame observer measured tools on/off/on/off at
the same camera, frozen field and 1654x968 buffer: mean
39.70 / 32.89 / 33.79 / 33.27 ms, p95 53.6 / 45.3 / 44.1 / 42.7 ms.
Sessions were 1 / 0 / 1 / 0, verifying the bypass. The first pair drifted
substantially, and another owner reported a pre-run material write. The
later 0.52 ms mean difference is not a deterministic overhead bound. A
repeat after warmup is still needed. Proof: ignored overhead-comparison.json.

Main-scene inspection found 842 non-instanced ground tiles and 51 rock tiles.
A temporary 48/72 m grouping benchmark is prepared in scratch; no terrain
batching change has been accepted or applied to production.

## How it works now

### The renderer probe

`rendererProbe.ts` wraps the calls that every surface must make:
`renderer.render`, `renderAsync`, `compute` and `computeAsync`. It finds a
renderer by three routes:

1. A `WebGLRenderer` dispatches an `observe` event on
   `window.__THREE_DEVTOOLS__` when it is built. The probe listens for it.
2. A `WebGPURenderer` asks a canvas for a `webgpu` context. The probe watches
   `getContext`, then wraps the class that `three/webgpu` exports.
3. `instrumentRenderer(renderer, { id, label })` wraps a renderer that is
   handed in. `PerfProbe` calls it with the R3F `gl`.

A frame is every renderer call made in one display frame. The browser gives
every animation-frame callback of one display frame the same timestamp, and
the probe uses that timestamp as the frame key. A call outside a callback
(a timer, an `await` that resumed) joins the last frame if that frame started
less than 50 ms before. With no animation frame at all, one task is one frame.

The probe reads the renderer counters before and after each call and adds
the difference. It never changes `renderer.info.autoReset`. So it counts every
pass of a post-processed frame, and a scene that reads `gl.info` itself still
reads three's own numbers.

CPU time runs from the top of the animation-frame callback to the end of that
callback (until 2026-09-29 evening it stopped at the last renderer call, and
missed the page's script after the last draw). GPU time on WebGL comes from
`EXT_disjoint_timer_query_webgl2`, one query SEGMENT per pass
(`PassGpuTimer` in `gpuTimer.ts`): a pass ends its segment when it returns, and
a nested pass (a shadow map) ends its parent's segment and resumes it after,
because only one query may be open. The frame's GPU time is the sum of the
segments; GPU work between two passes is not in it.

Every render and compute call is kept as a named PASS, nested passes
included. The probe also wraps the graphics API calls that upload data,
compile shaders, or wait for the GPU, and files their time per frame.

### The staple import

`import './devtools/perf/staple';` at the top of a page entry installs the
probe and mounts the display. It must come before the page's own components,
because the probe cannot find a renderer that was built before it. These
entries have it:

| Page | Entry | Notes |
|---|---|---|
| Design Preview (`misc/design.html`) | `src/design-preview.tsx` | Also mounts `<PerfOverlay />` in `DesignPreviewPage.tsx`; the root is shared and counted. |
| Game (only while dev mode is on) | `src/App.tsx` | `installPerfAutoProbe()` at module scope under `import.meta.env.DEV`; `<PerfOverlay />` mounts only while `gameState.isDevModeEnabled` is true. |
| Building Identity Lab (`misc/building-identity-lab.html`) | `src/building-identity-lab.tsx` | Had no display before 2026-09-29. |
| Character Atelier (`misc/character-atelier.html`) | `src/devtools/characterAtelier/main.tsx` | Had no display and no probe before 2026-09-29. |

**One template (Remy, 2026-09-30, question sheet q1).** Every page reads the
same module, so a change to `src/devtools/perf/` reaches every 3D renderer on
the next page load. Do not copy the tracker into a page, and do not add a
private frame counter to a HUD: show `<PerfFpsText>` instead. The main game
shows the tracker only while dev mode is on. Dev mode starts on in a dev build
and off in a production build; the Developer Menu control
`SET_DEV_MODE_ENABLED` turns it either way. Proof: the pill shows with dev
mode on, goes away after "Disable Dev Mode", and comes back after "Enable Dev
Mode" (`.agent/scratch/perf-diagnose/devModeGate.mjs`).

A production game build does not install the probe at module scope. The
probe installs when the overlay mounts, so after dev mode comes on it finds
only the renderers built after that. A `PerfProbe` still measures its own
canvas (World3DScene has one), because `instrumentRenderer` wraps that one
renderer without the page-wide hooks.

### The display

- **The pill** shows the fps of the first surface that is drawing. With more
  than one, it adds the surface name and a count.
- **The panel** (Alt+P) shows fps, mean, p95 and worst frame time, a frame
  graph, GPU and CPU time, a bottleneck verdict, draw calls, triangles, lines,
  points, render passes, compute calls, memory, surface size, spans, surface
  readings and the slow-frame log. It has one tab for each surface.
- **The window badge** (`PerfWindowBadge.tsx`) shows the fps of the canvas
  inside a Design Preview window, in that window's title bar. A window with no
  measured canvas shows nothing. A click opens the panel on that surface.
- **`PerfFpsText`** is the fps as inline text, for a HUD. It reads the named
  session, or the session in the same window. The Debug HUD, the fluid HUDs,
  the entity debugger HUDs and the WebGPU probe badge use it.

The badge and `PerfFpsText` never call `setState`. They write into the DOM
from a timer. A timer that re-rendered the page's own React root once starved
a heavy Suspense render forever (see `PerfOverlayHost.tsx`).

### Names

| How | Where | Effect |
|---|---|---|
| `<PerfProbe id="x" label="X" />` | Inside an R3F `<Canvas>` | Stable id `x`. |
| `instrumentRenderer(renderer, { id, label })` | A raw loop | Stable id; release on teardown. |
| `data-perf-id` and `data-perf-label` | Any element around the canvas | Stable id with no script. |
| Nothing | - | Id `auto:<slug>`, labeled by the WindowFrame title, else `?step=`, else the page title. |

### Surface readings

A surface puts its own numbers beside the frame times:

- `session.span(name, ms)` for a time per frame. Spans also feed the slow-frame log.
- `session.setStat(name, value)` for any other number, such as a cell count.

Get the session with `getPerfSession(id)` or `perfSessionForRenderer(renderer)`.

### Entity Forge module (2026-11-26)

Verified: 2026-11-26 in the Design Preview document
(`misc/design.html?step=entityforge`) on both surfaces. Default forge: `forge:
figure update 0.17 ms`, `figures 1`, `bodies 0 skinned · 1 segments`, `forge tris
15,304`. Engine #6 with `wildkin=male_3817&cloth=1&motion=walk`: `forge: figure
update 1.31 ms`, `forge: cloth solve 6.54 ms`, `bodies 1 skinned`, `bones 1,467`,
`cloth 1 garment · 1,128 points`, `forge tris 62,550`, `cloth substeps 3`.

`src/devtools/perf/entityForgePerf.ts` adds the forge's own readings to a forge
surface's session. It is used by both the R3F `EntityForgeScene` (through
`EntityForgePerfView.tsx`) and the raw-loop Engine #6 studio (`mode=engine6`; its
session is auto-named by the window title because no `PerfProbe` names it):

- `forge: figure update` — the summed figure update elapsed milliseconds per
  frame: `Entity3D` pose/skinning/gear in the R3F forge, or Engine #6 motion,
  rig and stage-prop work in the studio. Every figure reports into one
  collector and the surface flushes it once per frame, so the row is the whole
  cast rather than one figure's share. In Engine #6 the flush runs before
  `renderer.render`, which lets the probe subtract it from its pre-draw part.
- `forge: cloth solve` — one elapsed reading per executed cloth step, taken in
  `ClothSystem.stepFrame` through its optional `observeClothSteps` seam. The
  engine registers no devtools import; with no observer installed the step
  pays no extra clock reads.
- `capture` — the conditions the reading was taken under, refreshed with the
  census: `document.visibilityState`, whether the document had focus, and which
  performance display was showing (`HUD panel`, `HUD pill`, `HUD off`). The forge
  is normally measured inside the in-app browser panel, and a hidden page has
  its animation frames held, so a frame time without that context is not
  comparable evidence. The display is read from what is mounted, not from the
  saved preference, so a collapsed HUD is recorded as a pill.
- Surface readings — `figures`, `bodies` (skinned vs segments), `bones`
  (distinct skeletons), `cloth` (garments and simulated points), `cloth
  substeps` (the count the last step actually ran) and `forge tris` (mounted
  figure triangles, counted with the probe's own `trianglesOf` from
  `sceneInventory.ts` so indexing, draw range and instancing match the
  inventory rows). The census walks only the entity group, skips hidden nodes
  and refreshes once a second, so its cost is one small walk a second rather
  than per-frame work.

`capture` is context, not cost. The open HUD draws in the same document and is
not subtracted from any frame time; it is recorded so a reader knows the panel
was part of the conditions. Visibility and focus come from the document only:
another pane holding focus shows as `unfocused`, and the in-app browser panel's
own chrome is outside the page and cannot be read.

The spans are elapsed submission time. They can include driver waiting and do
not separate CPU from GPU execution; a missing row means the work did not run
or the surface was not mounted, not that it was free. Each surface's runtime
disposes with it and clears its readings, so a later surface cannot inherit a
stale cast.

### The headless contract

`window.__araliaPerf` is the capture-rig interface. It keeps its 2026-08
shape: `ids()`, `snapshots()`, `report(id)`, `record(id)`, `stop(id)`. It adds
`open(id)`, `longFrames()` (the browser's long-frame reports the probe holds)
and `scenes(id)` (the live scenes and cameras a surface drew lately, for use
inside `page.evaluate`). A snapshot adds `origin`, `stats`,
`counters.renderCalls`, `passes`, `passGpuNote`, `vsync`, `costs`, `cpuParts`,
`memory` and `inventory`. `report()` carries the whole diagnosis as text. The
container id `aralia-perf-hud-root` is unchanged.

### What it cannot measure

| Gap | Why | Tracked |
|---|---|---|
| GPU time on WebGPU, per frame or per pass | three r172 timestamp queries record only the first pass, so every later reading is the same constant. | GG-334 |
| GPU work between two WebGL passes | The per-pass queries cover the passes, not the gaps. | GG-358 |
| The screen share on WebGPU | The ID render swaps WebGL materials only. | GG-355 |
| The cause of a slow frame under 50 ms outside the frame callback | Chrome writes a Long Animation Frame report only above 50 ms. | GG-356 |
| A garbage collection's time; any GC in default Chrome | Seen only as a heap fall, and default Chrome rounds the heap reading. | GG-357 |
| A canvas not drawn by three (Pixi battle board, dice) | The probe wraps three's renderer, not the GL context. | GG-336 |
| A `WebGPURenderer` on its WebGL2 fallback, with no `PerfProbe` | That backend asks for `webgl2`, so route 2 never sees it. | GG-337 |
| A renderer built before the probe was installed | There is no event to catch after the fact. | Staple import order |
| A worker or `OffscreenCanvas` renderer | The probe runs on the main thread. | - |

### Capture GIF (2026-10-10)

The bottom row of the panel holds one button, **capture GIF** (Remy, 2026-10-10:
"add a 'capture GIF' menu button at the bottom of the FPS tracker"). It records the
active session's canvas for 5 s at 10 fps, at most 480 px wide, into a GIF that the
browser downloads as `<surface>-<time>.gif`. The code is `src/devtools/perf/perfGif.ts`:
each tick draws the canvas into an offscreen 2D canvas (a WebGL or WebGPU canvas keeps its
last presented frame, so the draw reads it), quantizes the frame to 256 colors with a
median-cut palette of its own, and writes it with the GIF89a LZW encoder in that file; no
library. The button shows the frame count while it runs, then the file size. A wall-clock
cap of three times the asked length ends a capture on a page whose main thread is busy
(a shader build, a hidden tab), with the frames it has. It is not a measurement: the
readback and the quantization run on the main thread, so the frame times during a
capture are not a reading of the scene. Test: `__tests__/perfGif.test.ts` (the container,
the palette, and an LZW round trip).

The panel retains the latest completed GIF behind **Save GIF** until a new capture
replaces it or the panel is removed. Recording still requests an automatic download,
but the status says **download requested**, not **saved**: the page cannot certify a
browser filesystem write. The retained link lets the user retry without recording
again. Completed captures after panel teardown do not allocate retained URLs.

In-app browser verification observed canceled downloads with zero bytes for both
the automatic request and an ordinary automation-driven Save GIF click. The supported
browser download operation then wrote the same 4,567,652-byte GIF89a (480 x 370) to
the user's Windows Downloads folder. This proves explicit delivery, not a permanent
repair of the browser's automatic-download handling. Scoped typecheck passed with
zero errors and independent source review passed. Receipts live in ignored
`.agent/scratch/gif-download-repair/`. The GIF encoder and water runtime were unchanged.

## What each number means (the diagnosis)

Remy opened the panel on the river on 2026-09-29 and saw "58 fps, 17.2 ms,
GPU 11.27, CPU 8.38, mixed, 7 renders per frame, slow frames outside the
measured frame". He asked what would make it more indicative. The panel now
answers, top to bottom:

**1. The inferred rhythm.** The yellow rhythm line means most intervals
land on multiples of a known pacing interval. Frame timing alone cannot
prove display refresh or separate scheduling from rendering cost
(memory note: vsync-floor-hides-render-cost). Below it:

- **work** is the LONGER of GPU and CPU. The two sides overlap (the CPU builds
  frame N+1 while the GPU draws frame N), so their sum is not a throughput measurement. The largest measured side
  is not proof of a limiting resource.
  "in series" is the sum, shown only as the cost if they could not overlap.
- **wait** is unavailable. Residual time cannot be attributed to the display from these timers.
- **headroom** is the budget minus the work, in ms and in percent. On WebGPU it
  says "CPU side only", because the GPU side is not measured.

The rhythm is the known refresh rate that most frames land on once; it is kept
while frames stay on its multiples (a 60 Hz page that drops to 30 fps reads
"2 refreshes a frame"). A page that has only ever run at 30 fps on a 60 Hz
display reads as 30 Hz: the panel names a rhythm, not the monitor.

**5. The budget.** "budget display | 60 | 30" in the header picks what the
headroom and the passes are judged against: the page's own rhythm, 16.7 ms or
33.3 ms. The graph draws it as a dashed amber line.

**2. Passes** (tab). Each render and compute call, in the order it ran, with
its own CPU ms (its children and its uploads taken out), GPU ms (WebGL), its
triangles, and a bar for its share of the budget. A pass inside another is
indented (a shadow map). A pass that runs only some frames says so ("·12%").
"all passes" sums them. A pass is named, in this order, by:

1. `userData.perfPass` on the scene, the camera or the render target;
2. otherwise "scene → target": the scene is its `name`, a single child's
   `userData.perfGroup` or name, "fullscreen quad", its kind ("Mesh · Shader ·
   Sphere"), or "N objects"; the target is "screen", its texture's `name`, or its
   size against the canvas ("½ target", "full target #2").

**3. Groups** (tab). Triangles by the scene's own groups: the nearest
`userData.perfGroup` tag on the object or an ancestor, else its name, else a
named ancestor, else "unnamed". The unnamed row is split by kind, material and
geometry, so it still points somewhere. The walk runs once a second between
frames and prints its own cost.

**6. View** (tab). For each scene, judged through the camera that drew the most
passes (the eye, not the mirror): triangles mounted, in view (inside the
camera's frustum, by bounding sphere, as three culls), and drawn. "the cull
leaves out N%". "nearest water" is the distance to the world-space box of a
group whose name says water. "measure" draws the view once into a 192-pixel
target with one flat color per group and counts the pixels: the visible share
of the screen per group (WebGL only).

**4. Causes** (tab). "where the CPU goes" lists the frame's CPU parts, which
add up: the page's script before the first draw, between draws and after the
last draw; each pass's draw submission; texture and buffer uploads; shader
compiles; and "GPU readback (the CPU waits)" (`readPixels`, `getBufferSubData`,
`finish`, `clientWaitSync`). "uploads and compiles" sums them over 1 s and 10 s.
Each slow frame lists what moved against its normal. Parts named "browser: …"
come from Chrome's Long Animation Frame report (style and layout, "React work",
"another animation-frame callback", a timer by its function and file). A note
such as "heap fell 39 MB (a garbage collection)" or "+3 shader programs" has no
time. "outside the measured frame" and "unattributed CPU" remain only for time
no measurement explains.

**7. Memory** (tab). Geometries, textures, programs and heap: now, the change
over the last second, and the mean change a second over ten seconds. A count
that grew in every one of ten seconds is marked "growing". The tab says when
the heap reading is too coarse to show a GC (Chrome without
`--enable-precise-memory-info`).

**8. Compare** (tab). "mark" saves the numbers as a column; the tab shows the
marked and the live values side by side with the delta, green for better and
red for worse, for the frame, GPU, CPU, the longer side, counts and each pass
that ran in both. The A/B rule is printed under it: alternate A B A B with vsync
off in the same minutes, and a number on the 16.7 or 33.3 ms floor is a lower
bound, not a cost.

### Naming a scene for the panel

A surface names its passes and groups with one line each. Names only; nothing
renders differently.

```ts
scene.name = 'river';                          // passes read "river → …"
renderTarget.texture.name = 'reflection';      // passes read "… → reflection"
mesh.userData.perfGroup = 'water';             // groups, view and screen share read "water"
scene.userData.perfPass = 'mirror pass';       // names the pass outright
```

The river and the ocean name nothing today. `.agent/scratch/perf-diagnose/nameWaterPasses.patch.mjs`
adds the names in `riverReachScene.ts` (ground, boulders, stones, vegetation,
floaters, water, sky, post; targets reflection, opaque, water composite) and in
`SideBySideOcean.tsx` (water, sky). Their owners run it (GG-352). The same
edits, for a reader without the script:

| File | After this line | Add |
|---|---|---|
| `riverReachScene.ts` | `const m = new THREE.Mesh(g, this.bankMat);` (ground tiles) | `m.userData.perfGroup = 'ground';` |
| `riverReachScene.ts` | `const rocks = new THREE.Mesh(g, this.bankMat);` | `rocks.userData.perfGroup = 'boulders';` |
| `riverReachScene.ts` | before `this.scene.add(stones)` and `this.scene.add(mixedStones)` | `stones.userData.perfGroup = 'stones';` (and the same for `mixedStones`) |
| `riverReachScene.ts` | before `this.scene.add(veg.group)` | `veg.group.userData.perfGroup = 'vegetation';` |
| `riverReachScene.ts` | `this.floaters.group.visible = false;` | `this.floaters.group.userData.perfGroup = 'floaters';` |
| `riverReachScene.ts` | before `this.skyScene.add(this.sky)` | `this.sky.userData.perfGroup = 'sky'; this.scene.name = 'river';` |
| `riverReachScene.ts` | before `this.waterScene.add(this.water)` / `this.quadScene.add(this.quad)` | `this.water.userData.perfGroup = 'water';` / `this.quad.userData.perfGroup = 'post';` |
| `riverReachScene.ts` | in `makeSceneRT`, `makeFinalRT`, `makeReflRT` | `rt.texture.name = 'opaque'`, `'water composite'`, `'reflection'` |
| `SideBySideOcean.tsx` | before `scene.add(field.surface.mesh)` / `scene.add(skyMesh)` | `field.surface.mesh.userData.perfGroup = 'water';` / `skyMesh.userData.perfGroup = 'sky'; scene.name = 'ocean';` |

## Tracker inventory

An audit on 2026-09-29 found 30 trackers beside the shared toolkit. "Merged"
means the private counter is gone and its page shows the shared number. "Kept"
means the tracker measures something the shared tool does not, or a rig reads
it.

| # | File | Page | Measures | Status after 2026-09-29 | Why that is safe |
|---|---|---|---|---|---|
| 1 | `src/components/World3D/World3DWrapper.tsx` (fps loop) | Game 3D world | fps from a second rAF loop, 1 s window, `setFps` once a second | **Merged.** Loop and state removed; the Debug HUD reads the `world3d` session. | Only the Debug HUD read it. `World3DScene` feeds `world3d` in every build. The old loop counted browser callbacks, not drawn frames, and re-rendered the wrapper every second in every build. |
| 2 | `src/components/World3D/WebGPUProbeScene.tsx` (`ProbeInstrument`) | `?phase=webgpuprobe` | fps, 500 ms window; `window.__webgpuProbeFps`; host badge | **Merged.** The badge reads `webgpu-probe`; the global is gone; status reports only on a backend change. | No rig in `tools/`, `scripts/` or `.agent/` reads the global. Proof: badge "WebGPU · 39 fps", session 37.9 fps. |
| 3 | `WebGPUProbeScene.tsx` (`AdaptiveFrameLoop`) | same | host rAF rate over 2 s | **Kept.** | It decides when to switch to a timer loop. It shows nothing. |
| 4 | `src/components/World3D/VolumeGroundBubble.tsx` `renderInfo()` | Game 3D world | calls, triangles, geometries on demand | **Kept.** | An on-demand read for `__volBubble`, not a live counter. |
| 5 | `VolumeGroundBubble.tsx` build stats | same | fill, mesh, wrap ms per build | **Kept.** | Build times, not frame times. |
| 6 | `src/components/World3D/water/riverReachScene.ts` `bench(n)` | `?step=water&river=1` | ms per frame with the GPU drained | **Kept.** | A GPU-drained bench; the live tool cannot give it. |
| 7 | `riverReachScene.ts` `frames` | same | frame count | **Kept.** | `__RIVER__.frames` is a capture contract. The river itself is now measured by the probe with no edit (session `auto:water`). |
| 8 | `riverReachScene.ts` cull counts | same | triangles per cull pass | **Kept.** | Cull diagnostics. |
| 9 | `src/components/DesignPreview/steps/FlipScene3D.tsx` | `?step=water&water=droplets` | fps EMA | **Merged.** The HUD reads `fluid-flip`; `__flipProof` keeps `frames`. | No rig reads `__flipProof.fps`. Proof: HUD 60, session 60. |
| 10 | `FluidScene3D.tsx` | `?step=water&water=grid` | "fps" that was really solver steps per second; chain ms | **Merged and renamed.** The field is `stepsPerSec`; the HUD shows the shared fps and steps/s; the chain time is a span; steps/s and starved bricks are readings. | No rig reads `__fluidProof.fps`. The old label called a step rate a frame rate. Proof: 60 fps, 70 steps/s. |
| 11 | `FluidSolverLegacy.tsx` | `?step=water&water=cpu` | fps EMA, step ms | **Merged.** The HUD reads `fluid-cpu`; the step is a span; wet cells is a reading. | No global. Proof: HUD 18, session 17.8. |
| 12 | `EntityDebugScene.tsx` stats feed | `?step=entitydebug`, `?step=herolab` | fps EMA; calls and triangles from `gl.info` | **Merged (fps).** `EntityDebugStats` has no `fps`; both HUDs read the window's session. Calls, triangles and segments stay. | `__entitydebug` never exposed the stats. Proof: HUD "60 fps · 84 calls · 784 tris", panel 60 fps, 84 calls, 784 tris. |
| 13 | `EarthGolemImg2ThreeScene.tsx` | entitydebug, img2threejs golem | fps over 500 ms; `renderer.info` | **Merged (fps).** Renderer named `golem-img2three`. | It had no probe; now it has a stable session. Proof: HUD 60, session 60. |
| 14 | `land/Reframe.tsx` `stats()` | `?step=land` | `gl.info` on demand | **Kept.** | On-demand read for `__volCam`. |
| 15 | `land/PointerRig.tsx` | `?step=land` | nothing (a comment only) | - | - |
| 16 | `src/components/BattleMap/camera/CameraController.tsx` `info()` | Combat map | one forced render's counters | **Kept.** | A rig snapshot of one forced render. |
| 17 | `CameraController.tsx` `sceneBreakdown()` | same | object counts by type | **Kept.** | Scene attribution, not frame time. |
| 18 | `BattleMap/terrain/VolumeArenaGround.tsx` worst carve frame | Combat map | worst carve-drain ms | **Kept.** | A carve budget probe for `__bmArena`. |
| 19 | `VolumeArenaGround.tsx` `sceneAudit()` | same | triangles by owner; `gl.info` | **Kept.** | Scene audit. |
| 20 | `BattleMap/dungeon/Dungeon3DPreview.tsx` `FrameProfiler` | `?step=dungeon`, in-game dungeon | frame ms percentiles between `start()` and `stop()` | **Kept.** | `tools/dungeon-profile/profile.mjs` reads `__dungeonProfile`; `BUDGET.md` results depend on it. |
| 21 | `Dungeon3DPreview.tsx` `benchRender` | same | bench ms per frame | **Kept.** | Same rig. |
| 22 | `sidebyside/SideBySideTrees.tsx` | `?step=land` trees panel | tree build ms | **Kept.** | Build time. The canvas is now measured by the probe. |
| 23 | `landTypeSwatch.ts` | `?step=land` land types | swatch render count | **Kept.** | A count of one-shot bakes; the probe skips one-shot renders. |
| 24-27 | `sidebyside/oceanExtras/wake.ts` benches | `?step=water&ocean=1` | wake compute ms, GPU frame ms, A/B | **Kept.** | Special GPU benches for the ocean gauntlet. |
| 28 | `src/systems/world3d/ocean/oceanSeabed.ts` `gpuPassMs` | same | GPU ms per render pass | **Kept.** | A seabed probe; see the r172 timestamp trap. |
| 29 | `sidebyside/SideBySideOcean.tsx` `__OCEAN__` and facts strip | `?step=water&ocean=1` | fps, ms per frame, CPU ms and split, GPU ms from timestamps | **Kept.** The probe measures the ocean with no edit. | `__OCEAN__` is the gauntlet's capture contract. The numbers agree: fps 60.0 and 60.0, frame 16.67 and 16.67 ms, CPU 1.04 and 1.02 ms. The strip's GPU rows show a constant (GG-332). |
| 30 | `misc/fiddle.html` | saved JSFiddle page | frames per second or more | **Kept.** | Not app code. It prints the frame count and does not divide by the time. |
| - | `PartLabScene.tsx`, `characterAtelier/CharacterScene.tsx` | `?step=partlab`, character atelier | nothing | Now measured by the probe. | - |

## Proof record (2026-09-29)

Headless Chrome on the real GPU (`--enable-unsafe-webgpu --use-angle=d3d11`),
1600x900, rig `.agent/scratch/perf-unify/shootPerf.mjs`. Captures and JSON are
throwaway files in `.agent/scratch/perf-unify/`.

| Page | Session | Reading |
|---|---|---|
| Ocean, `?step=water&ocean=1` | `auto:water`, WebGPU | 60 fps, 1.04 ms CPU, GPU "not measured on WebGPU", 3 draws, 526,273 triangles, 1 compute call |
| River, `?step=water&river=1` | `auto:water`, WebGL | 60 fps, GPU 7.94 ms, CPU 3.89 ms, 392 draws, 4.36 M triangles, 7 render passes |
| Entity Debug (R3F) | `entitydebug` | 60 fps, GPU 1.23 ms, 84 draws; HUD and badge agree |
| Game 3D world, `?phase=world3d` | `world3d` | 27.9 fps, 1,061 draws, 14.3 M triangles, 20 render passes, scene-cost breakdown |
| WebGPU probe, `?phase=webgpuprobe` | `webgpu-probe` | 37.9 fps; badge 39 fps from the same session |
| Fluid, droplets, CPU solver | `fluid-gpu`, `fluid-flip`, `fluid-cpu` | 60, 60, 17.8 fps; HUDs agree |
| Land, Building Lab, Character Atelier | `volume`, `building3d`, `auto:character-atelier-aralia` | 60 fps each |

### Diagnosis proof (2026-09-29, evening)

Rig `.agent/scratch/perf-diagnose/shootDiagnose.mjs`: the same Chrome with
`--enable-precise-memory-info --js-flags=--expose-gc`, one panel capture per
tab, a provoked slow frame (a resize, a 70 ms script and a GC), and a mark
before a change for compare. Captures: `river-<tab>.png`, `river-named-*.png`
(runtime tags as the patch would set them), `ocean-<tab>.png`.

| Item | River (`?step=water&river=1&full=1&live=1`, WebGL) | Ocean (`?step=water&ocean=1&full=1&sea=waterpro`, WebGPU) |
|---|---|---|
| 1 vsync floor | 60 Hz, 1 refresh a frame (92 to 100% of frames); work GPU 9.5 ms; wait 7.2 ms; headroom 7.2 ms (43%) | 60 Hz (100%); work CPU 1.2 ms; headroom 93%, "CPU side only" |
| 2 passes | 7 passes; GPU 0.35 · 3.57 · 0.42 · 4.20 · 0.30 · 0.88 · 0.03 ms, which sum to 9.75 ms against a frame mean of 9.48 ms (both are rolling means, over windows of slightly different length); named "river → ½ target" (the reflection) and "river → full target" (the opaque pass) with tags | "compute ×15" 0.19 ms CPU and "3 objects → screen" 0.60 ms CPU; GPU "—" with the reason |
| 3 groups | untagged: one "unnamed" row split by kind; tagged: vegetation 1.79 M, ground 1.13 M, stones 600 k, water 44 k | "OceanSky.mesh" 2 k; the water mesh unnamed (524 k) |
| 6 view | mounted 3.5 M, in view 1.85 M (equal to the opaque pass's drawn 1,849,583); screen share tagged: ground 44.7%, vegetation 37.2%, water 14.2%, stones 3.8%; nearest water 19.0 m | in view 526 k; screen share "not measured on WebGPU yet" |
| 4 causes | 121 texture uploads, 175 MB, 38 ms per 10 s (the live flow map); a readback of 7.4 to 9.3 ms (the exposure meter); a 97 ms frame named "browser: another animation-frame callback +90.2"; a GC note "heap fell 73 MB" | 1,780 buffer uploads, 259 KB per 10 s; the 171 ms frame named and its GC note |
| 7 memory | 593 geo, 13 tex, 14 prog, all +0 a second; heap precise | +0.4 textures a second over 10 s after a camera change |
| 8 compare | reflection off: GPU 9.38 → 6.08 ms (−3.30), draws 331 → 102, triangles 4.0 M → 1.9 M; the opaque pass alone rose 1.17 ms (the GPU clock drops with the load: the A/B note) | camera to "overhead": marked against live side by side |

## Related

- ADR: none. The probe is reversible: delete the staple imports and the
  toolkit falls back to `PerfProbe` measurement.
- Gaps: GG-332 to GG-339 (the first pass) and GG-352 to GG-359 (the
  diagnosis pass) in `docs/projects/GLOBAL_GAPS.md`.
- Plan map: `perf-toolkit-3d` in `public/planmap/topics.json`.
