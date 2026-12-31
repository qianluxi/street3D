# Wensan3D visual art upgrade specification (implemented P0/P1)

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

- wall facade atlases: procedural plaster/tile/stone/curtain-wall textures with a shared
  3.15 m floor module, slab shadow, expansion joints, mineral variation and weathering;
- reflective glazing: 4,029 instanced `PlaneGeometry` panes using `MeshPhysicalMaterial`,
  clearcoat and a PMREM environment map;
- window frames: 4,029 alpha-cut planar frames with dark bevel border, slightly in front of
  the reflective glass; physical depth is carried by sills, balconies and ledges;
- sills/mullions: 50 each, intentionally reserved for recorded-floor/full evidence rather
  than all generic CMAB buildings;
- balconies: 21 slabs plus 21 semi-transparent railing panels, only where recorded floors exist;
- parapets: one global `InstancedMesh`; current scene uses 337;
- ground-floor base panels: 317 dark plinth panels; 39 residential/generic entrances with
  39 entrance canopies; storefront glazing 0 because current known buildings are not tagged
  commercial/public;
- residential AC units: 109 deterministic illustrative boxes, only on generic/known
  residential buildings and marked visual-only;
- rooftop equipment: one `InstancedMesh`; enabled only for `full` evidence, current scene 0;
- unknown outlines: dashed amber edges, current scene 59.

No per-window Mesh is created and decorations are excluded from building raycasting. Hiding
unknown preview volumes hides both their massing and dashed boundary; the toggle is a
display filter only.

## Lighting and environment

- `MeshStandardMaterial` walls/roofs with different roughness; walls use procedural facade
  canvas textures; glass uses `MeshPhysicalMaterial` reflection and clearcoat.
- ACES Filmic tone mapping and sRGB output.
- PCF soft shadows, directional sun and hemisphere fill.
- Camera-following three-stop sky shader and distance fog.
- `RoomEnvironment` PMREM environment map for glass/entrance reflections.
- Real OSM tree points only: instanced trunk plus three-lobe canopy, scaled from recorded
  height/crown. Current AOI has zero real tree points, so no decorative trees are created.

## Visual QA evidence

Browser smoke test writes four acceptance views under `reports/visual_qa/`:

1. `01_data_mode_bird.png` — data-mode overview;
2. `02_street_mode_bird.png` — street-mode overview;
3. `03_street_mode_detail.png` — close facade view;
4. `04_street_mode_street.png` — near street-level view.

It also verifies data/street images differ, geometry/source counts remain identical after
switching profiles, the unknown-preview toggle hides exactly 59 unknown meshes and restores
them, and `visual_detail` metadata declares decorative-only origin.

Local sample measurement in headless Chrome after warm-up (not a guarantee for future full
route or other GPUs):

- 约21–22 FPS in the headless Chromium/software-GPU QA run (real desktop GPU needs its own
  measurement);
- 510 draw calls;
- 54,305 triangles;
- 185 geometries;
- 11 textures.

The lower headless FPS relative to the pre-facade build is the cost of textured walls,
reflective glazing and additional material state. Triangle count stays modest; the main
next performance task is batching buildings by shared facade template and adding distance
LOD rather than removing visual detail.

The smoke output prints live FPS/draw calls/triangles/geometry/texture metrics in the viewer
and CI logs.

## Deferred phases

- P2: asphalt/sidewalk/curb textures and inferred lane markings (must remain labelled
  procedural because several road widths are estimated).
- P3: isolated post-processing module (AO radius/blur controls, optional Bloom), official
  Three.js Sky experiment, night lighting as explicitly artistic mode.
- P4: street furniture only from real/licensed point data; no random placement.
- P5: renderer-profile quality presets, LOD for larger future AOI, first-person walk/fly
  camera and performance budgets on the final full route.
