# Wensan3D P1 Data Attribution

- OpenStreetMap contributors — building, highway, green area and tree data — ODbL 1.0 — https://www.openstreetmap.org/copyright
- Overture Maps Foundation — building comparison data — feature-level sources / ODbL / CDLA Permissive 2.0 — https://overturemaps.org
- Zhang, Yecheng; Zhao, Huimin; Long, Ying (2025). CMAB: The World's First National-Scale Multi-Attribute Building Dataset. Mendeley Data V5. DOI 10.17632/b4t2wxhn2y.5. CC BY 4.0.
  - Dataset: CMAB (Tsinghua University research team), CMAB V5; DOI https://doi.org/10.17632/b4t2wxhn2y.5; paper DOI https://doi.org/10.1038/s41597-025-04730-5
  - License: CC-BY-4.0 — https://creativecommons.org/licenses/by/4.0/
  - Changes: spatially filtered to the Wensan corridor; ML-estimated heights joined to OpenStreetMap footprints as confidence-B, unverified estimates; identity-reviewed CMAB-only footprints added for OSM gaps as supplemental buildings with explicit provenance (identity review is not measurement). Source CMAB geometries are not shifted on disk.
- Baidu Maps — optional map display/reference only; no map tiles or geometry are extracted by this pipeline.
- osm2threejs 0.13.0 — MIT — https://github.com/YusufEminoglu/osm2threejs — optional experimental building-to-GLB/HTML adapter; the authoritative geometry and provenance pipeline remains Wensan3D.

This project does not bundle Google Street View or other restricted map imagery as geometry.
