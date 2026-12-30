# CMAB building height enrichment

- Dataset: CMAB V5, DOI `10.17632/b4t2wxhn2y.5`, paper DOI `10.1038/s41597-025-04730-5`, license `CC-BY-4.0`
- Registration calibration: dx=0.0 m, dy=-8.0 m
- OSM buildings: 99; CMAB AOI features: 918
- Auto accepted (IoU ≥ 0.65, centre ≤ 5.0 m): 39
- Manual review (IoU ≥ 0.3): 47
- Unmatched: 13
- Verified CMAB-only supplemental footprints added: 6
- One-to-one conflicts: 0 (auto 0, review 0)
- Accepted CMAB heights: min 3.0 m, median 10.34 m, max 35.6 m
- Height sources after enrichment: `{"estimated_from_floors": 1, "CMAB": 45, "unknown": 59}`

> CMAB 高度为机器学习估算（B级），不是竣工实测；复核候选未写回真实高度。
