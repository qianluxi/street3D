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

No sample data is pre-filled to avoid mistaking examples for measured facts.
