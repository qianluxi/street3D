# P1 manual / authorized inputs

These files are optional and are never overwritten by downloads:

1. `route_centerline.geojson` — manually confirmed route. Its first feature must set
   `properties.route_status` to `approved` after human review.
2. `authorized_building_heights.csv` — one row per OSM `source_id`:

   ```csv
   source_id,height_m,floors_above_ground,provider,license,document,verified_at
   28995434,38.5,12,杭州市某授权测绘成果,授权协议编号,测绘报告.pdf,2026-12-29
   ```

   Only add rows from a confirmed survey, planning document, or authorized dataset.
3. `measured_trees.geojson` — verified point trees with source/provider and license in
   `properties`. These are appended to OSM trees and marked `verification_status=verified`.
4. `cmab_identity_reviewed_supplements.csv` — manually identity-reviewed missing OSM buildings whose
   geometry and ML-estimated height are taken from the CC BY 4.0 CMAB AOI subset:

   ```csv
   building_name,cmab_id,review_method,label_offset_m,reviewed_at,note
   金都新城25幢,29115,Baidu Maps official JSAPI Geocoder + manual comparison,0.0,2026-12-29,review note
   ```

   Only add a row after confirming that the CMAB footprint is the named physical building.
   Official Baidu Maps labels may be used for the identity review, but no Baidu geometry,
   height, tile or model is copied. Supplemental features are explicitly flagged with
   `is_supplemental=true`, `geometry_source=CMAB...`, and remain unverified estimates.
   The filename uses `identity_reviewed` deliberately: the review only checks whether a
   named building corresponds to a CMAB footprint; it does not verify or measure geometry
   or height.
   If a building is split across adjacent CMAB fragments, write `cmab_id` as `id1+id2`.
   The pipeline then emits a clearly marked approximate convex-hull proxy with an
   area-weighted C-grade height and D-grade geometry; it never presents that proxy as a
   complete surveyed shape.

No synthetic sample rows are pre-filled; actual rows are retained only with their review
provenance so they cannot be mistaken for measured facts.
