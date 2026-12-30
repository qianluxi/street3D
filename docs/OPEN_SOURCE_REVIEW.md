# Open-source references reviewed for Wensan3D

Review date: 2026-12-30. Repositories were inspected from shallow clones outside the project.
Only `osm2threejs` is installed/called as a Python dependency. The other projects are visual
or architectural references; no source files were copied from them.

| Project | Reviewed commit | License | Decision |
|---|---|---|---|
| [YusufEminoglu/osm2threejs](https://github.com/YusufEminoglu/osm2threejs) 0.13.0 | `714aeade91f2` | MIT | Adopt through an audited adapter for an independent building/GLB conversion experiment |
| [lw76p/city-diorama-3d-twin](https://github.com/lw76p/city-diorama-3d-twin) | `ca6cecd6106f` | MIT | Use as visual-design reference only; never use its random building/tree generation for authoritative data |
| [StrandedKitty/streets-gl](https://github.com/StrandedKitty/streets-gl) | `2412c8ea85ea` | MIT | Quality benchmark only; do not replace the Three.js stack |
| [MahmoudAbdelRahman/octreecity](https://github.com/MahmoudAbdelRahman/octreecity) | `0a2c112aeb0a` | MIT | Defer until height/tree coverage improves |

`haude/osm2threejs` is the archived predecessor and is not used.

## osm2threejs adapter

`pipeline/osm2threejs_adapter.py` converts the existing `buildings_enriched.geojson` into the
GeoJSON property shape accepted by osm2threejs. It does not replace AOI, CMAB, provenance or
the main viewer.

Upstream `_parse_height` defaults a building without `height`/`building:levels` to three
levels. Wensan3D must not turn `height_m=null` into an apparent 9.6 m value. Therefore:

- known heights (`height_m` present) are mapped explicitly to upstream `height`;
- unknown heights are excluded by default;
- optional preview conversion uses `display_height_m` only with
  `wensan:height_status=visualization_only_preview_not_real` and
  `wensan:height_is_real=no`;
- conversion passes `default_building_levels=1`, then compares every output building height
  against the source value. The probe expects 46 known source buildings -> 48 parts because
  one multipolygon becomes three parts, with zero height mismatches and zero unknown
  buildings introduced.

Run:

```powershell
.\.venv\Scripts\python.exe -m pipeline.run_pipeline osm2threejs-experiment
```

Outputs are under `reports/osm2threejs_experiment/`. They are comparison artifacts, not
authoritative replacements for the provenance-aware viewer.

## Visual references

From city-diorama-3d-twin we adopt only general, independently implemented ideas:
`MeshStandardMaterial` PBR response, shadow-casting sun/hemisphere lighting, a gradient sky,
contact shading from real shadows, and instanced multi-lobe tree geometry when real tree
points exist. We explicitly do not adopt its random fake height assignment or synthetic
roadside buildings/trees.

Streets GL's deferred PBR renderer, SSAO, TAA and post-processing stack are noted as a visual
quality target, but are not ported. OctreeCity remains a later optional analysis module.

## License notices

- osm2threejs — MIT, Copyright (c) Yusuf Eminoğlu. Source:
  <https://github.com/YusufEminoglu/osm2threejs>. Installed wheel: `osm2threejs==0.13.0`.
- city-diorama-3d-twin — MIT, Copyright (c) 2026 lw76p. Source:
  <https://github.com/lw76p/city-diorama-3d-twin>. Design reference only.
- streets-gl — MIT, Copyright (c) 2020-2023 StrandedKitty. Source:
  <https://github.com/StrandedKitty/streets-gl>. Quality reference only.
- octreecity — MIT, Copyright (c) 2026 Mahmoud AbdelRahman. Source:
  <https://github.com/MahmoudAbdelRahman/octreecity>. Future analysis reference only.

Code MIT licenses do not relicense data. OSM remains ODbL, CMAB remains CC BY 4.0, and
osm2threejs does not fetch external data in this adapter because `from_geojson` is used
offline on local data.
