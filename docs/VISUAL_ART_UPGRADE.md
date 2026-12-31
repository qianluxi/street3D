# Wensan3D visual art upgrade specification (Facade Engine V1)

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

## Procedural detail layer

`groups.visual_detail` contains only street-profile decoration:

- wall PBR atlases: procedural BaseColor + roughnessMap + tangent-space normalMap + AO map,
  shared by category/variant with a 3.15 m floor module, slab shadow, expansion joints,
  mineral variation and weathering. ExtrudeGeometry receives a duplicated `uv1` attribute
  for AO sampling;
- reflective dielectric glazing: 2,445 recessed `PlaneGeometry` panes using non-metal
  `MeshPhysicalMaterial` (IOR 1.5, clearcoat, PMREM environment reflection);
- window reveals: 2,445 instanced `WindowAssembly` shells with a 0.10 m depth from the outer
  lip to the inner opening; glass is at +0.027 m, the reveal spans +0.023..+0.123 m, and the
  frame plane is at +0.126 m. This is an applied reveal liner on the solid extruded wall, not
  a boolean cut through wall topology: the glass sits 2.7 cm proud of the wall plane but
  9.9 cm behind the outer reveal lip, producing oblique shadow/parallax without remeshing
  every footprint. True topological wall openings remain a P2 candidate;
- window frames: 2,445 alpha-cut planar frames with dark bevel border at the outer reveal plane;
- sills/mullions: 29 each, intentionally reserved for recorded-floor/full evidence rather
  than all generic CMAB buildings;
- balconies: 5 slabs plus 5 semi-transparent railing panels, only on recorded-floor front/rear
  facades where recorded floors exist;
- parapets: one global `InstancedMesh`; current scene uses 337;
- ground-floor base panels: 317 dark plinth panels; 39 residential/generic entrances with
  39 entrance canopies; storefront glazing 0 because current known buildings are not tagged
  commercial/public;
- residential AC units: 73 deterministic illustrative boxes, more likely on side/rear than
  street front, only on generic/known residential buildings and marked visual-only;
- horizontal string courses: 624 physical floor-edge ledges;
- stair/elevator core projections: 19 vertical front-facade panels breaking repeated window
  rhythm on eligible residential buildings;
- rooftop equipment: one `InstancedMesh`; enabled only for `full` evidence, current scene 0;
- unknown outlines: dashed amber edges, current scene 59.

No per-window Mesh is created and decorations are excluded from building raycasting. Hiding
unknown preview volumes hides both their massing and dashed boundary; the toggle is a
display filter only.

## Facade orientation and entrance logic

`FacadeOrientationAnalyzer.ts` replaces random entrance-edge selection:

1. removes zero-length ring edges and merges approximately collinear edges within an 8° run;
2. computes facade start/end, midpoint, length, tangent and outward normal from polygon winding;
3. compares each facade midpoint/tangent against nearby OSM road and route centerlines;
4. ranks parallel, close frontage as the primary street facade (`front`);
5. marks the most opposite remaining facade as `rear`, all others as `side`;
6. places entrances and canopies only on the primary street facade;
7. uses fewer windows on side/rear faces, more illustrative AC units toward side/rear, and
   limits balconies to recorded-floor front/rear facades.

Current known building parts produce 42 analyzed primary street facades. All 39 generated
entrances are on a primary street facade (`entranceStreetFacing === entranceInstances`);
the frontage score is a procedural placement heuristic and is not a surveyed entrance claim.
If OSM entrance points become available later they should take precedence over this fallback.

## Lighting and environment

- `MeshStandardMaterial` walls/roofs with PBR base color, roughness, normal and AO maps;
  glass uses non-metal `MeshPhysicalMaterial` reflection and clearcoat.
- ACES Filmic tone mapping and sRGB output.
- PCF soft shadows, directional sun and hemisphere fill.
- Camera-following three-stop sky shader and distance fog.
- `RoomEnvironment` PMREM environment map for glass/entrance reflections.
- Real OSM tree points only: instanced trunk plus three-lobe canopy, scaled from recorded
  height/crown. Current AOI has zero real tree points, so no decorative trees are created.

## Visual QA evidence

Browser smoke test writes seven acceptance views under `reports/visual_qa/`:

1. `01_data_mode_bird.png` — data-mode overview;
2. `02_street_mode_bird.png` — street-mode overview;
3. `03_street_mode_detail.png` — 45° corner/detail view of a larger generic residential building;
4. `04_street_mode_street.png` — near street-level view;
5. `05_street_facade_front.png` — primary street facade front view;
6. `06_window_closeup.png` — selected recorded-floor facade window close-up;
7. `07_unknown_simplified.png` — unknown-height neutral massing and amber dashed boundary.

It also verifies data/street images differ, geometry/source counts remain identical after
switching profiles, the unknown-preview toggle hides exactly 59 unknown meshes and restores
them, `visual_detail` metadata declares decorative-only origin, and every generated entrance
belongs to the analyzed primary street facade. Render diagnostics expose the window reveal,
string-course, stair-core and facade-orientation counts for auditing.

Performance sampling now waits for uploads/compilation to settle and records five successive
600 ms renderer windows. FPS is reported as all five samples plus their median; a single
startup sample is not treated as performance evidence.

Latest local isolated headless-Chrome sample after warm-up:

- five-sample median: 60 FPS (individual samples are printed in browser-smoke JSON);
- 515 draw calls;
- 77,849 triangles;
- 188 geometries;
- 29 textures.

The CI #7 software-rendered run previously observed 2 FPS while earlier local measurements
were around21–22 FPS. Those numbers describe different headless/software conditions and are
not evidence of desktop-GPU performance. The cross-environment record is kept deliberately:
CI proves correctness and deterministic screenshots, while a real desktop GPU run is still
required for 1080p target-FPS acceptance.

The smoke output prints live FPS/draw calls/triangles/geometry/texture metrics and the five
FPS samples in the viewer and CI logs.

## Still deferred (and not claimed complete)

- P4 performance target `drawCalls < 250` is **not yet met** (current sample 515). Shared
  facade-template static batching, separate low-complexity picking proxies and distance LOD
  remain the next performance work; new atmosphere effects are intentionally not added first.
- P2 asphalt/sidewalk/curb textures and lane markings are separate ground-surface work.
- P3 post-processing module, official Three.js Sky experiment and artistic night mode remain
  separate from facade geometry.
- Street furniture should only be added from real/licensed point data.
- Full route and real-GPU 1080p performance acceptance remain to be repeated after the final
  AOI is locked; the 302.5 m sample does not represent full-route cost.
