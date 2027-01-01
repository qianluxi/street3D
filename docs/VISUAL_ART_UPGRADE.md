# Wensan3D visual art upgrade specification (Facade Engine V1.5)

Core rule: **visual realism and data truth are managed separately**. Switching render
profile or adding decorative geometry must never mutate GeoJSON, height evidence, building
IDs, review decisions or provenance.

## Render profiles

| Profile | Purpose | Building appearance | Procedural details |
|---|---|---|---|
| `data` | Data inspection and review | Colored by height source; unknown/approximate remain explicit | `visual_detail` hidden |
| `street` | Visual presentation | Neutral urban palette, wall/roof PBR response | Windows, balconies, parapets and equipment in separate `visual_detail` group |

The active profile is front-end state only. Both profiles reuse the same building geometry.
The street mode UI explicitly states “程序化视觉表现”; decoration objects carry
`visualOnly=true`, `visualOrigin=procedural_street_profile` and
`modifiesAuthoritativeData=false`.

## Building detail levels

`buildingDetailLevel()` derives the level from height evidence, floor evidence and outline
quality:

| Evidence | Level | Street rendering |
|---|---|---|
| Authorized/source height with recorded floors | `full` | Regular floors/windows, residential balconies, roof parapet and rooftop equipment |
| Authorized/source height without floors | `generic` | Generic windows and parapet; no claimed floor count |
| Recorded OSM floors (`estimated_from_floors`) | `floors_known` | Windows and residential balconies driven by recorded floors; height remains estimated |
| CMAB ML height or other height-only estimate | `generic` | Volume plus illustrative generic window grid and parapet; grid does not claim accurate floors |
| Identity-reviewed supplemental footprint or approximate geometry | `low_detail` | Low-detail neutral massing, no windows/balconies |
| Unknown height | `minimal` | Neutral simplified massing with amber dashed boundary, no windows/floors; optional preview-volume toggle |

Building templates are selected from OSM `building=*`: residential, commercial, public and
generic. `building=yes` stays generic and is not guessed to be a school or shop.

`FacadeTemplates.ts` now provides three stable rendering variants per category. Variants are
selected from the feature ID, so re-rendering does not reshuffle a building's appearance:

| Category | Template variants | Evidence used for the current sample |
|---|---|---|
| residential | plaster casement, tile ribbon, balanced plaster | 24 `CMAB apartments`, 2 `CMAB residential`, 1 recorded-floor `residential` |
| generic | neutral A/B/C with smaller, sparser windows and no stair-core claim | 19 `CMAB building=yes` |
| commercial | two curtain-wall grids and one stone office | defined; 0 reliable commercial buildings in current sample |
| public | two stone and one plaster horizontal/shaded schemes | defined; 0 reliable public buildings in current sample |

Templates control bay spacing, window width/height ratios, mullion threshold, string courses,
stair-core eligibility and public sunshades. Commercial/public templates are implementation
coverage for future data and are not claimed visually validated on the current 302.5 m AOI.

## Procedural detail layer

`groups.visual_detail` contains only street-profile decoration:

- wall PBR atlases: procedural BaseColor + roughnessMap + tangent-space normalMap + AO map,
  shared by category/variant with a 3.15 m floor module, slab shadow, expansion joints,
  mineral variation and weathering. ExtrudeGeometry receives a duplicated `uv1` attribute
  for AO sampling;
- reflective dielectric glazing: 2,456 `PlaneGeometry` panes using non-metal
  `MeshPhysicalMaterial` (IOR 1.5, clearcoat, PMREM environment reflection), split into three
  deterministic variants: 1,253 sheer-cool panes (`opacity 0.86`, `envMapIntensity 1.65`),
  736 dark high-reflectance panes (`roughness 0.075`, `clearcoat 0.82`, env 1.88) and 467
  warm interior-lit panes (`emissiveIntensity 0.105`, env 1.28). Variant choice is hashed from
  feature/facade/floor/bay identity and is stable between renders;
- true wall openings: `FacadeWallBuilder.ts` triangulates each detailed outer facade as a
  rectangular grid and removes every window rectangle from wall topology. Current sample:
  2,456 wall openings across 311 facades / 42 detailed building parts, exactly matching the
  2,456 window instances. The wall surface is at 0 m, the reveal outer lip is +0.005 m,
  glass is recessed to -0.092 m, physical frame centre is -0.020 m, and mullions sit at
  -0.045 m. Sills/lintels straddle the wall plane (-0.025..+0.135 m), so the opening has a
  real interior pocket instead of a liner pasted onto a solid wall. Detailed footprints with
  inner rings automatically fall back to the old applied-liner offsets and original wall;
  current AOI has no such rings;
- window frames: 2,456 instanced physical frames built from four solid aluminium bars, replacing
  the previous alpha-cut plane. Bars expose side faces to the sun and environment;
- sills/lintels/mullions: 2,456/2,456/2,456 physical instances. Sills and lintels are every-window
  trim; mullions split wider window modules;
- balconies: 3 slabs, 3 semi-transparent rails, 6 side panels and 3 taller balcony-door windows,
  aligned to the same recorded-floor facade bays. No balconies are invented for CMAB-only heights;
- parapets: one global `InstancedMesh` with 337 body segments plus 337 lighter stone coping caps;
- ground-floor base panels: 317 dark plinth panels; 39 residential/generic entrances with
  39 entrance canopies and 39 threshold steps; storefront glazing 0 because current known
  buildings are not tagged commercial/public;
- residential AC units: 73 deterministic illustrative assemblies with housing, front grille
  slats and two brackets, more likely on side/rear than street front, only on residential
  buildings and marked visual-only;
- horizontal string courses: 272 physical floor-edge ledges on the residential templates;
- stair/elevator core projections: 19 vertical front-facade panels aligned to the chosen
  entrance bay on eligible residential buildings, breaking repeated window rhythm;
- public sunshades: 0 in current sample because no reliable public building type exists;
- rooftop equipment: one `InstancedMesh`; enabled only for `full` evidence, current scene 0;
- unknown outlines: dashed amber edges, current scene 59.

No per-window Mesh is created and decorations are excluded from building raycasting. Hiding
unknown preview volumes hides both their massing and dashed boundary; the toggle is a
display filter only.

## Static building batching, picking and spatial-chunk LOD

`FacadeBatching.ts` splits each extruded building into roof-cap and wall-side geometry and
merges them by `(profile, material)` key. The original 107 per-building meshes stay in
`groups.buildings` as low-complexity footprint-extrusion raycast proxies on layer 1: they
contain no detailed facade geometry, cost zero draw calls, and the camera never renders them.
The current scene produces 22 merged batch meshes covering both `data` and `street` profiles.
For `street`, detailed wall-side batches are replaced by the true cutout-grid panel geometry
from `FacadeWallBuilder.ts`; data-mode walls and roofs still use original massing geometry.
Hiding unknown-height previews also hides the two unknown-only street batch meshes, so the
data filter remains visually truthful.

`updateFacadeLod()` now implements three tiers: fine spatial chunks, mid-range coarse details
and far massing. Fine facade instances are partitioned into 80 m grid chunks by world
position; the current 302.5 m sample produces 38 chunks. For each chunk, the renderer measures
the shortest distance from the camera to the chunk's accumulated 3D bounds:

- `near`: at least one chunk is within 115 m; active chunks show reveals, physical frames,
  sills, lintels, mullions, AC assemblies, string courses and balcony side panels, alongside
  global coarse facade cues;
- `mid`: no chunk is near, but camera distance to the scene AABB is `<= 500 m`; fine chunks
  stay hidden while coarse cues remain (glass panes, balcony slabs/rails, parapets/copings,
  base panels, entrances, stair cores, sunshades);
- `far`: camera-to-scene-AABB distance `> 500 m`; both fine and coarse decoration groups are
  hidden so only batched building massing, roofs, roads and context layers remain.

In the browser acceptance run, the street bird view is `far` with 0/38 fine chunks; a
programmatically placed 326.1 m mid view is `mid` with coarse visible and fine hidden; the
window close-up is `near` and activates 5/38 chunks. This is chunk-level distance LOD, not
exact per-building screen-projected-area LOD; the latter remains future work.

## Facade orientation and entrance logic

`FacadeOrientationAnalyzer.ts` replaces random entrance-edge selection:

1. removes zero-length ring edges and merges approximately collinear edges within an 8° run;
2. computes facade start/end, midpoint, length, tangent and outward normal from polygon winding;
3. normalizes every render tangent so `(tangent_world × up) · outward_world > 0`; for clockwise
   rings this reverses `start/end/tangent` while preserving the physically correct outward normal,
   making `makeBasis(tangent, up, outward)` right-handed for both windings;
4. compares each facade midpoint/tangent/outward normal against OSM road and route centerlines;
5. scores with `alignment × 20 + sideTerm(±14) − distance × 0.12`, where `sideTerm` is positive
   only when the projected road point lies on the facade's outward side;
6. ranks the best score as the primary street facade (`front`), marks the most opposite remaining
   facade as `rear`, and all others as `side`;
7. places entrances and canopies only on the primary street facade;
8. uses fewer windows on side/rear faces, more illustrative AC units toward side/rear, and
   limits balconies to recorded-floor front/rear facades.

Current detailed parts produce 42 analyzed primary street facades, all 42 scoring against a road
on the outward side (`frontRoadOutsideCount=42`, `frontRoadNotOutsideCount=0`). Geometry-level
audits report 0 handedness violations, 0 misoriented wall triangles and 0 degenerate triangles;
22,396 audited wall-cutout triangles. `FacadeGeometryAudit.ts` also builds identical 12×8 m
rectangles wound CCW and CW, checks both wall meshes, canonical tangent/outward equivalence and
basis determinant (minimum 1.0). All 39 generated entrances are on a primary street facade
(`entranceStreetFacing === entranceInstances`), but this remains a procedural placement
heuristic, not a surveyed entrance claim. Real OSM `entrance=*` points should take precedence
when available.

## Route presentation and unknown-height policy

- `route_centerline` now owns two meshes: a 3.8 m muted data ribbon for `data` mode and a
  0.28 m low-saturation `#806f66` fine line for `street` mode. The large solid orange ribbon is
  never shown in street mode; the layer checkbox controls whether either representation is on.
- Unknown-height preview has profile-specific state. `data` defaults to visible (massing plus
  amber dashed boundary); `street` defaults to hidden so 59 placeholder volumes do not dominate
  the street composition. Checking the inspection control in street mode shows both massing and
  dashed boundary, and the checkbox reflects the effective state after profile switches.
  Hiding/restoring unknown previews also hides/restores the two unknown-only street batches.

## Illustrative street landscape

`IllustrativeLandscape.ts` creates a separate `groups.illustrative_landscape` for the current
street sample: 44 low-poly street trees in three stable forms (15 rounded multi-lobe, 15
columnar/conical, 14 broad umbrella), 24 low shrub clusters and 10 muted verge segments along
the 302.5 m route, offset outside the estimated 7 m carriageway. Each form uses distinct
silhouette geometry and deterministic height/width/rotation/colour variation; trees are not
identical copies. It is hidden in `data` mode, has its own layer checkbox, and carries
`visualOnly=true`, `visualOrigin=procedural_illustrative_landscape`,
`modifiesAuthoritativeData=false`, `notSurveyed=true`. It is never added to `groups.trees` or
`groups.green_areas`; surveyed tree count remains 0 and green-area count remains 2.

## Lighting and environment

- `MeshStandardMaterial` walls/roofs with PBR base color, roughness, normal and AO maps;
  glass uses non-metal `MeshPhysicalMaterial` reflection and clearcoat.
- ACES Filmic tone mapping and sRGB output.
- PCF soft shadows, directional sun and hemisphere fill.
- Camera-following three-stop sky shader and distance fog.
- `OutdoorEnvironment.ts` replaces the indoor `RoomEnvironment` with a PMREM-captured
  procedural outdoor rig: daylight zenith/horizon/ground dome, sun disc, matte ground and 28
  muted building silhouettes. Glass reflects an outdoor sky/horizon rather than studio lights;
  no external HDRI license is introduced.
- Real OSM tree points still use the separate surveyed tree renderer; current AOI has zero real
  tree points. The 44 illustrative trees and 24 shrubs above live only in the clearly marked
  illustrative layer.

## Saltline-inspired street finish

The local reference `F:\\PyProjects\\saltline` (Saltline FPS bundle) was inspected for visual
technique only. Its useful engineering ideas were: code-generated PBR weathering masks instead
of external assets, wet-ground roughness/normal/puddle ramps, and a final post shader doing
tone mapping, subtle sharpening, vignette, luminance-weighted grain, dithering and edge polish.
Wensan3D independently implements the subset that improves an urban GIS viewer; Saltline game
logic, HUD, weapons, containers, rain particles and art assets are not copied.

- `StreetPostProcessor.ts`: street-only linear-HDR pipeline. Scene renders to a HalfFloat
  render target with `samples=4` MSAA; one full-screen pass applies exposure 1.02, ACES filmic
  tone mapping, mid-tone contrast (`1.055` around 0.18), saturation 1.055,
  cool-shadow/warm-highlight grading, light unsharp (`0.22`), budget four-tap highlight glow
  (`0.10`), vignette (`0.16`), luminance-weighted animated grain (`0.0065`) and sub-LSB
  dithering. Exposure/glow/vignette were reduced after review to avoid washed-out walls and
  over-strong post effects. The UI checkbox `street-postfx` toggles it live; data mode always
  renders directly with original evidence colors.
- `StreetSurfaceMaterials.ts` is now a two-layer surface system:
  1. **Continuous base layer**: 512 px low-contrast aggregate/roughness/normal atlases without
     puddle silhouettes. Ground tiling was reduced from 140 repeats (35.7 m period, visibly
     repeated spots) to 64 repeats (~78 m period); normal strengths were reduced to 0.22 road /
     0.16 ground. Road ribbons use world-metre UVs / 8 m added in `addRibbons`.
  2. **Local wetness overlay**: one non-tiling RGBA/roughness PBR plane limited to the current
     measured scene bounds + 36 m padding. Current overlay is 935.5 × 550.2 m (1024 × 602
     canvas) with only 9 irregular multi-lobe puddle clusters and 3 very faint off-road damp
     patches, concentrated along road/curb regions. It is transparent, uses the outdoor PMREM
     reflection, is hidden in `data` mode and carries `visualOnly`, `notSurveyed` and
     `modifiesAuthoritativeData=false` metadata. There is no 5 km tiled puddle pattern.
- `renderer.info.autoReset=false` with a manual reset per frame mirrors Saltline's stats policy,
  so Draw Calls/Triangles include the scene pass plus the one post pass rather than reporting
  only the last full-screen draw.

## Visual QA evidence

Browser smoke test writes seven acceptance views under `reports/visual_qa/`:

1. `01_data_mode_bird.png` — data-mode overview;
2. `02_street_mode_bird.png` — street-mode overview;
3. `03_street_mode_detail.png` — 45° corner/detail view of a larger generic residential building;
4. `04_street_mode_street.png` — near street-level view;
5. `05_street_facade_front.png` — primary street facade front view;
6. `06_window_closeup.png` — selected recorded-floor facade window close-up;
7. `07_unknown_simplified.png` — unknown-height neutral massing and amber dashed boundary while
   the browser test actively enables street-mode inspection.

It also verifies data/street images differ, geometry/source counts remain identical after
switching profiles, the unknown-preview toggle hides exactly 59 proxy meshes plus the
unknown-only street batches and restores them (including data-default-on / street-default-off
profile behavior), `visual_detail` metadata declares decorative-only origin, and every generated
entrance belongs to the analyzed primary street facade. Additional assertions cover solid-bar
frames, equal glass/reveal/frame counts,
`wallOpeningMode=cutout_grid`, `trueWallOpenings === windowInstances` (2,456), cutout coverage
on 42 detailed parts, every-window sills/lintels, aligned balcony doors/side panels, parapet
copings, entrance steps, six active templates, `buildingRenderMode=batched`,
`pickProxyMode=footprint_extrusion_layer1`, zero `facadePlacementViolations`, `drawCalls < 250`,
all three `far` / `mid` / `near` LOD states, CW/CCW synthetic orientation equivalence,
current-scene zero winding/handedness violations, route mesh switching, outdoor environment type,
illustrative-landscape isolation metadata, street post-FX activation/toggle and street-vs-data
surface material switching. V1.5 additionally verifies three glass variants with counts summing
to all windows, two-layer wet surface mode, hidden overlay in data mode, 9 puddles / 3 damp
patches, overlay extent bounded to scene + padding, three non-empty tree-form counts, shrub
instances, and both post-FX on/off states.

Performance sampling now waits for uploads/compilation to settle and records five successive
600 ms renderer windows. FPS is reported as all five samples plus their median; a single
startup sample is not treated as performance evidence.

Latest local isolated headless-Chrome sample after warm-up:

- five-sample median: 60 FPS (individual samples are printed in browser-smoke JSON);
- `data` profile overview: 18 draw calls, 8,459 triangles, 12 geometries, 4 textures;
- `street` profile bird view (`far`, camera-to-AABB 785.1 m): 47 draw calls, 86,958 triangles,
  0/38 fine chunks active; coarse/fine facade decoration hidden while the 44 illustrative trees
  (three forms), 24 shrubs, 10 verge segments and local wetness overlay remain visible; unknown
  previews hidden by default; one post pass active;
- `street` profile mid view (camera-to-AABB 326.1 m): 64 draw calls, 120,524 triangles, coarse
  facade visible and fine hidden, one post pass active;
- `street` profile window close-up (`near`, 5.8 m to target): 67 draw calls, 93,227 triangles,
  57 geometries, 37 textures, 5/38 fine chunks active, one post pass active.

The `drawCalls < 250` target is met for all measured 302.5 m views, down from 515 before
building batching. Street mid-view triangle count is higher than far because coarse facade
instances are enabled there; near view activates only 5 of 38 fine chunks and frustum culling
removes the rest. `renderer.info` is per-frame visible cost, not total scene geometry.

CI runs on software rendering (latest review recorded 2 FPS street / 5 FPS data). CI is now
treated strictly as a correctness/determinism gate: Draw Calls, geometry/texture counts,
no-error checks and LOD behavior are asserted there, while FPS is logged for diagnosis only
and never used as a desktop-GPU acceptance threshold.

### Local desktop-GPU benchmark (V1.5)

`pnpm run benchmark:gpu` runs a reproducible 1920×1080 benchmark with fixed Chrome channel and
fixed camera presets, samples rAF intervals for 6 s after 1.5 s warm-up, and records median
FPS, P95/P99 frame time, Draw Calls/Triangles and `WEBGL_debug_renderer_info`. Latest result is
stored in `reports/performance_benchmark.json`:

- GPU: `ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Ti ... Direct3D11)`, Chrome 159 headless with
  `--enable-gpu --ignore-gpu-blocklist --use-angle=d3d11`;
- street view, post-FX on: 60.0 median FPS, P95 16.8 ms, P99 16.8 ms, 86 draw calls, 151,079 tris;
- street view, post-FX off: 59.3 median FPS, P95 16.8 ms, P99 32.3 ms, 85 draw calls, 151,078 tris;
- facade view, post-FX on: 60.0 median FPS, P95 16.8 ms, P99 16.8 ms, 69 draw calls, 95,469 tris;
- facade view, post-FX off: 59.8 median FPS, P95 16.8 ms, P99 18.7 ms, 68 draw calls, 95,468 tris;
- issues: 0. Post-FX adds one Draw Call and one triangle (full-screen pass) with no measurable
  median-FPS penalty on this machine at 1080p.

The smoke output prints live FPS/draw calls/triangles/geometry/texture metrics and the five
FPS samples in the viewer and CI logs.

## Still deferred (and not claimed complete)

- Per-building screen-projected-area LOD and adaptive chunk splitting for the final full
  route; V1.5 uses fixed 80 m spatial chunks and camera-to-bounds distance.
- Ground-floor entrance/storefront voids are still applied door/glazing assemblies on the
  plinth panel rather than topological openings; upper-floor window voids are true cutouts.
- Commercial/public template visual acceptance once reliable building types exist; current
  visible validation covers residential and generic templates only.
- P2 asphalt/sidewalk/curb textures and lane markings are separate ground-surface work.
  V1.5 adds continuous road/ground base PBR and local wetness; sidewalk/curb geometry and lane
  markings remain separate.
- P3 post-processing module, official Three.js Sky experiment and artistic night mode remain
  separate from facade geometry; V1.5 keeps the restrained single-pass street finish.
- Surveyed street furniture (benches, lights, signs) still requires real/licensed point data;
  the illustrative landscape layer only covers explicitly labelled trees/verges.
- The local RTX 4060 Ti 1080p benchmark now covers the 302.5 m sample; full-route performance,
  adaptive quality presets and final AOI acceptance still remain after the full AOI is locked.
- Main viewer JS is ~683 kB minified / ~180 kB gzip (Vite warning line 500 kB). Dynamic-loading
  Baidu map and CMAB review UI remains a P2 bundle optimization, not done in V1.5.
