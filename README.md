# Wensan3D · P1

P1 是独立于游戏精细建模的地理数据系统：下载、清洗、验证和标准 GeoJSON 输出在前，P2 的窗户、阳台、空调和材质不进入这一层。

## 当前真实结果

- OSM 建筑：99 栋（富丽苑 → 丹桂公寓 corridor 内，完整轮廓保留）
- 经百度官方地点标签人工核对、由 CMAB 补入的 OSM 缺失建筑：6 栋（金都新城 23、25、27、29、30、31 幢）；最终查看器建筑 105 栋
- OSM 道路：28 条，其中文三西路主干 7 段；当前均缺少明确 `width`，渲染宽度按 `highway` 类型和车道数估算（不写入 `width_m`）
- OSM 绿化面：2 个，合计 25,904.52 m²
- OSM 单株树点：0 个；树排经当前 AOI 裁剪后 0 条（原始查询范围中的 4 条均不在当前302.5 m走廊内）。没有补造虚拟单株树
- 高度补充前：明确 `height` 0 栋；由 `building:levels` 估算 1 栋；未知 98 栋
- 高度补充后（`buildings_enriched.geojson`）：CMAB V5 贡献 45 栋 = 匹配 OSM 的 39 栋 + 经身份复核补入的 6 栋补充轮廓（44 栋 B 级 + 23 幢碎片合成 C 级，均未核验）；楼层推算 1 栋；仍未知 59 栋；可用高度 46/105（43.81%）。未知建筑的 `height_m` 保持 `null`，Three.js 预览统一使用 `display_height_m = 25 m`
- CMAB 匹配：杭州市自然城市数据 124,449 栋；当前版本化 AOI bbox 内实际筛选出 **186 栋** CMAB 建筑（高度字段全部非空），旧文档中的918栋是已废弃路段的统计。与当前99栋 OSM 轮廓匹配后自动接受39栋、人工复核候选47栋、一对一冲突0个、未匹配13栋。自动匹配高度3.0–35.6 m，中位数10.34 m；IoU 0.6501–0.8971，质心距离最大4.88 m，面积比0.664–1.261
- Overture 对照：release `2026-12-16.0`，bbox 内 5,544 栋；corridor 内 99 栋与 OSM 同源同轮廓；独立来源疑似重复 0；bbox 内仅 2 栋带高度/楼层字段
- 几何修复：1 栋（OSM relation `19305800`）
- 路线：`approved`（2026-12-29 按项目所有者要求缩短为富丽苑 → 丹桂公寓，沿文三西路）。路线长 302.50 m，两端均取住宅面中心在文三西路中心线上的临街投影点；人工批准副本保存在 `data/input/route_centerline.geojson`，正式 `aoi.geojson` 已生成

完整数字见 `reports/data_quality_report.json` / `.html` 和 `reports/building_comparison.json`。

## Windows PowerShell 运行

首次安装独立 Python 环境：

```powershell
cd "F:\PyProjects\race\bike summer\Wensan3D"
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
```

首次安装独立 Web 环境：

```powershell
pnpm install
```

下载、处理和检查：

```powershell
.\.venv\Scripts\python.exe -m pipeline.run_pipeline all
# 或分阶段
.\.venv\Scripts\python.exe -m pipeline.run_pipeline download-osm
.\.venv\Scripts\python.exe -m pipeline.run_pipeline download-overture
.\.venv\Scripts\python.exe -m pipeline.run_pipeline download-cmab
.\.venv\Scripts\python.exe -m pipeline.run_pipeline process
.\.venv\Scripts\python.exe -m pipeline.run_pipeline enrich-heights
.\.venv\Scripts\python.exe -m pipeline.run_pipeline compare
.\.venv\Scripts\python.exe -m pipeline.run_pipeline validate-route
.\.venv\Scripts\python.exe -m pipeline.run_pipeline build-aoi
.\.venv\Scripts\python.exe -m pipeline.run_pipeline validate
```

也可以双击 `run_pipeline.bat`。`data/raw/` 较大，已本地缓存并由 `.gitignore` 排除；处理结果与 manifest 保留。

`run_pipeline all` 会在 `process` 之后校验路线几何、生成或失效 AOI，再检查 CMAB 子集是否与当前 AOI 指纹一致：一致则复用，不一致则优先从本地杭州解压文件重新筛选，只有本地缓存缺失时才重新下载。随后运行高度补充和 `validate`；CMAB 异常时会在结果中给出 `warning`，`validate` 的指纹校验会拒绝过期 enriched 并回退基础建筑。

## CMAB 建筑高度补充（CC BY 4.0）

该层是独立于 P1 基础清洗的高度补充步骤，不修改 `data/processed/buildings.geojson`、不重做 OSM 轮廓，也不把估算值伪装成实测值。

- 数据：CMAB V5（Mendeley DOI `10.17632/b4t2wxhn2y.5`，论文 DOI `10.1038/s41597-025-04730-5`），许可 `CC-BY-4.0`
- 本地原始缓存（Git 忽略）：当前保留与 AOI 相交的杭州自然城市解压文件 `data/raw/cmab/processed_977_20220409_all`（174.3 MB）；775.1 MB 的 `zhejiang.zip` 和重复旧解压目录 `hangzhou_977` 已清理。需要重新提取时 `download-cmab` 会按 `cmab_source.json` 记录的 Figshare DOI、文件大小和 SHA-256 重新下载。筛选后的 AOI 子集 `data/processed/cmab_hangzhou_aoi.geojson` 仅约2 MB，可随 Git 保存，原始数据不进入仓库；CMAB 几何保持原始未平移
- 配准：先用不依赖 CMAB 匹配结果的几何规则选取12个面积≥250 m²、凸度≥0.88、沿路线分散的控制轮廓，仅在控制点上做 `dx=-4..4 m`、`dy=-12..-4 m` 的1 m网格搜索，当前选择 `dx=0 m, dy=-8 m`。其余87栋作为留出集：控制点自动/复核8/3，留出集31/44，留出覆盖率86.21%，总覆盖率86.87%。该平移只在匹配时于内存中应用，不写回 CMAB 原始几何
- 匹配：在本地 AEQD 米制坐标计算 IoU、质心距离、面积比；自动接受为 `IoU >= 0.65 且质心距离 <= 5 m`，复核候选为 `IoU >= 0.30`；自动层和复核层均执行一对一贪心去冲突。当前 86 个候选对中自动接受 39、复核候选 47、冲突 0；自动覆盖率 39.39%，自动加复核候选覆盖率 86.87%。8栋接近自动阈值（IoU<0.68或质心距>4.5 m）被标记 `match_near_threshold` 并列入抽查清单，不改变自动匹配规则
- 回填字段：仅自动接受记录写入 `height_m` / `display_height_m`，并带有 `height_source="CMAB"`、`height_method="ml_estimated"`、`height_is_estimated=true`、`height_confidence="B"`、`height_reference_year=2025`、`height_source_id`、`height_license="CC-BY-4.0"`、`match_iou`、`match_centre_distance_m`、`match_area_ratio`、`verification_status="unverified"`、`cmab_match_status="auto_accept"` 和完整 `height_provenance`
- 优先级：已有 `source_height` / `authorized_source` 不被 CMAB 覆盖；已有楼层推算可被更可靠的 CMAB B 级估算替换，旧值保留在 `height_provenance.previous`；几何修复标记 `data_quality="D"` 不被覆盖，同时仍以 `height_confidence="B"` 标明高度性质
- 复核候选：仅写入 `cmab_match_status="manual_review"` 和 `cmab_review_candidate`，不写 `height_m`；匹配报告中的 `registration.tested` 保存完整控制点搜索结果。查看器“CMAB 复核”面板可同时显示 OSM 建筑、配准后的 CMAB 候选粉色轮廓、高度差、IoU/质心距/面积比，并记录“确认匹配关系”“排除该候选”或“继续待定”；确认只表示 OSM 建筑与当前 CMAB 候选对应，不代表认可实测高度，也不会回填 `height_m`
- 缺失轮廓补充：`data/input/cmab_identity_reviewed_supplements.csv` 记录经**身份核对**、由 CMAB 补入的建筑；`identity_reviewed` 只说明楼栋身份已核对，不代表几何或高度经过实测。金都新城 25、27、29、30、31 幢的百度官方地点标签分别落在 CMAB 完整轮廓内部，距最近 OSM 轮廓约 23–79 m，故直接采用 CMAB 几何和高度，标记 `data_quality=C`、`verification_status=label_reviewed_geometry_unverified`。金都新城 23 幢更靠马路，但 OSM 没有轮廓，CMAB 与 Overture 都只检出相邻的 163 m²（高 10.66 m）和 68 m²（高 21.96 m）两块碎片；因此仅生成一个 358 m² 的凸包近似代理，高度取面积加权 13.99 m，标记 `geometry_is_approximate=true`、`height_confidence=C`、`data_quality=D`、`verification_status=label_reviewed_geometry_approximate`，明确不代表实测边界。百度只用于楼栋身份与位置核对，没有提取百度几何或高度

主要产物：

- `data/processed/buildings_enriched.geojson`：99 条 OSM 原始轮廓 + 6 条 CMAB 补充轮廓 = 105 条；原始 `buildings.geojson` 仍保持 99 条不变
- `reports/building_height_enrichment.json` / `.md`：阈值、配准、覆盖率、冲突、高度统计和逐条匹配
- `reports/building_height_matches.csv`：每个候选对的 IoU、质心距、面积比、`match_status`
- `data/review/cmab_review_decisions.json`：schema v2 人工复核记录。每条记录以 `当前 AOI_VERSION + OSM_FEATURE_ID + CMAB_ID` 组合键保存，并冗余记录三个字段供读取时再次校验；同一 OSM 建筑未来匹配到不同 CMAB ID 时，旧决定不会套用到新候选。审核文件使用 schema 验证、仅 `ENOENT` 返回空文档、损坏 JSON 明确报错、串行写入和唯一临时文件原子替换
- `data/metadata/cmab_source.json`、`data/metadata/sources.json`、`reports/attribution.md`：许可、DOI、下载文件 SHA-256 和署名

当前 45 栋 CMAB 来源建筑（39 栋 OSM 标记 + 6 栋补充轮廓；其中 44 栋 B 级、23 幢碎片合成为 C 级）均不是竣工实测；47 栋仅为待复核候选，13 栋未匹配。后续应优先用杭州规划审批公示或授权测绘成果核验重点建筑，CMAB 本身不能承诺每栋精度，CNBH-10m 只适合作为街区级合理性辅助校验，不能直接当单栋高度。

数据集署名：

> Zhang, Yecheng; Zhao, Huimin; Long, Ying (2025). CMAB: The World's First National-Scale Multi-Attribute Building Dataset. Mendeley Data V5. DOI 10.17632/b4t2wxhn2y.5. CC BY 4.0. https://creativecommons.org/licenses/by/4.0/

如需重新下载并只保留解压文件，可运行 `.\.venv\Scripts\python.exe -m pipeline.building_height_enrichment download --no-keep-archive`；当前工作区已按此原则清理归档，并在 `data/metadata/cmab_source.json` 保留 SHA-256 与 `archive_retained=false`。

## 数据一致性、AOI 与版本管理

- 路线语义指纹：对路线几何、起终点、名称和长度计算 `route_sha256`，版本 ID 为 `aoi_route_id=route-<前12位>`；时间戳不参与，重复运行保持稳定
- AOI 语义指纹：对 AOI 几何、走廊半宽、端点扩展和路线长度计算 `aoi_sha256`，版本 ID 为 `aoi_version_id=aoi-<前12位>`；当前为 `route-beceafc22b5b` / `aoi-8df339c35249`
- 正式 AOI 门禁：`approve-route` 校验 LineString、坐标范围、起终点吸附距离、计算长度与记录长度；路线未批准或几何无效时，`build-aoi` 不生成正式 AOI，并把旧 `aoi.geojson` 移入 `data/history/aoi/<version>/`，写入归档索引
- CMAB 缓存关联：`cmab_source.json` 记录 `dataset_version`、`aoi_sha256`、`aoi_route_id`、`aoi_version_id`、`aoi_bbox`、`generated_at` 和 `filtered_geojson_sha256`。AOI 变化时，`ensure_cmab_subset` 自动从本地杭州 Shapefile 重新筛选；没有缓存才下载
- enriched 严格校验：`building_height_enrichment.json` 写入 `enrichment_status=success`、`base_buildings_sha256`、`cmab_subset_sha256`、`cmab_source_sha256`、`aoi_sha256`、`enriched_sha256`、`enriched_feature_count`。`validate()` 只有全部与当前文件匹配时才加载 enriched，否则回退基础建筑并报告原因
- 查看器 AOI：只展示与当前路线/走廊指纹一致的正式 AOI；否则回退当前 `aoi_draft.geojson`，不会把旧正式 AOI 当成当前范围
- 百度对照视野：不再硬编码中心。根据当前路线和建筑 WGS84 Bounds 计算中心、缩放和“回到全路段”范围，当前中心约 `120.1056, 30.2784`，自动缩放级别16
- 道路渲染宽度：优先明确 `width`；缺失时按车道数×3.5 m或道路类型估算（主干/次干、residential 6 m、service 4 m、cycleway 3 m、footway 2 m等），保留 `width_m=null`、`width_is_estimated=true`、`width_estimation_rule` 和 `width_source`
- 树木范围：单株树点必须被 AOI `covers`；树排与 AOI 相交后裁剪，只保留走廊内几何

## 测试

```powershell
$env:PYTHONPATH='.'
.\.venv\Scripts\python.exe -m pytest -q tests
pnpm run test:review-api
pnpm run build
pnpm run test:frontend
```

`pnpm run test:frontend` 会自己启动隔离的生产预览和临时审核文件，不会污染 `data/review/cmab_review_decisions.json`。当前测试为18项 Python 测试（版本指纹、CMAB 缓存失效、路线几何门禁、AOI 归档、道路宽度、树木 AOI、拒绝过期 enriched、身份核对补充轮廓、osm2threejs 高度隔离与 GLB 转换等）+ Node 复核 API 测试（持久化、三种决定、无效 CMAB ID、重复写入、20路并发、损坏 JSON、schema 和历史版本隔离）+ 前端构建 + Chromium 浏览器测试（实际点击确认/排除/待定、读取 API、刷新页面后验证持久化结果，并预置一条旧 CMAB ID 决定确认不会被当成本次决定）。GitHub Actions 工作流位于 `.github/workflows/ci.yml`，在 `main` push/PR 上执行 Python 3.12 pytest、复核 API 测试、pnpm 构建和浏览器测试，并上传 JUnit 与查看器截图作为独立验证证据（`numpy==2.5.5` 要求 Python ≥ 3.12）。

## 开源项目借鉴与边界

- **YusufEminoglu/osm2threejs 0.13.0（MIT）**：以固定依赖和独立适配器引入，不替换 AOI/CMAB/溯源管线。运行 `.\.venv\Scripts\python.exe -m pipeline.run_pipeline osm2threejs-experiment` 可验证现有建筑转换。当前46栋有明确高度的建筑映射为48个上游建筑部件（1个OSM multipolygon拆为3部分），59栋未知高度默认全部排除，高度48/48精确一致、零默认层数混入；同时输出独立 HTML、3D GeoJSON、GLB 和审计报告到 `reports/osm2threejs_experiment/`。未知建筑只有在显式预览模式下才会按25 m占位并写入 `visualization_only_preview_not_real`，不会进入正式输出。
- **lw76p/city-diorama-3d-twin（MIT）**：只借鉴渲染思路并独立实现。主查看器现使用 `MeshStandardMaterial` 墙体/屋顶双材质、ACES 色调映射、PCF 软阴影、日光/半球光与渐变天空 shader；真实树木点使用树干与三球团簇树冠的 `InstancedMesh`。没有引入该项目的随机楼层、补造建筑或随机树木；当前真实树点为0，因此场景中仍为0棵树。
- **StrandedKitty/streets-gl（MIT）**：仅作为 PBR、阴影、大气层次的画质目标，不移植其 WebGL2 自定义渲染器或外部地形瓦片。**OctreeCity（MIT）**留待高度/树木数据更完整后作为独立日照、天空可视因子分析模块。`haude/osm2threejs` 为归档旧版，不采用。
- 许可与核查记录见 [OPEN_SOURCE_REVIEW.md](docs/OPEN_SOURCE_REVIEW.md)。代码许可证不改变数据许可：OSM 仍为 ODbL，CMAB 仍为 CC BY 4.0；osm2threejs 适配器只离线调用 `from_geojson`，不额外联网抓取数据。

### Facade Reconstruction V1：真实影像证据管线

项目已增加独立的真实街景照片证据流水线，详见 [FACADE_RECONSTRUCTION_V1.md](docs/FACADE_RECONSTRUCTION_V1.md)：`pipeline/facade_inventory.py` 生成105栋/759个立面清单与5栋试点计划；`facade_image_import.py` 负责授权照片导入、SHA-256/EXIF 与许可/清晰度检查；`facade_rectification.py` 用 NumPy+Pillow 完成四点单应透视校正与遮挡蒙版；`facade_multiview.py` 实现多角度授权截图/照片的梯度相位相关亚像素配准、曝光归一、分辨率/角度/清晰度/中心/蒙版加权融合与置信度图；`facade_evidence.py` 负责覆盖调查、绑定、Web 导出。第三方截图仅在 `licensed_third_party_derivative` 且提供书面授权引用时可导入，代码不自动抓取或截图百度街景。Web 端新增 `FacadeEvidenceLoader`/`FacadeTextureProjector`：通过许可与审核门禁的 A/B/C 实景纹理立面优先替换程序化立面并跳过其上所有程序化窗户/阳台/入口/空调，其余立面保持 D 级程序化回退；数据模式不受影响。当前证据状态为 **0/759 实景、759 程序化回退**；已导入 11 张用户提供的候选截图元数据（10 usable / 1 needs_review），但因缺少署名与书面授权引用均 `license_ok=false`，尚未绑定任何立面。Mapillary/KartaView 因未配置访问令牌记录为 `skipped_missing_token`，代码未自动抓取百度全景。试点候选（5幢、4幢、秋月阁1幢、秋月阁2幢、20幢）等待授权确认与人工标注后再进入真实纹理对照。针对本地近似绑定的位置错配，新增开发服务器页面 `/align.html`（如 `run_web.bat` 后访问 `http://127.0.0.1:5425/align.html?viewer=/local-facade-view.html&item=6`）：可选择真实目标建筑与 front/rear/side 立面，实时调整翻转、旋转、缩放、偏移、墙面裁剪与向外偏移；对位按 binding_id 原子保存到本机 `data/facade_evidence/local_alignments.json`，刷新本地查看器自动应用，不改权威数据。

### 视觉美术 P0/P1 已实施内容

按专家方案建立 `data` / `street` 双 Render Profile，共享同一几何与数据层。数据模式只按高度来源着色，不显示装饰；街景模式启用独立 `visual_detail` 图层。建筑细节按证据分为 `minimal / low_detail / generic / floors_known / full`：59栋未知高度仅显示中性简化体块和琥珀虚线边界且可关闭预览，6栋身份复核/近似轮廓为低细节，39栋CMAB高度为通用程序化窗格，1栋有记录楼层的建筑按楼层生成窗格和阳台。所有窗格/阳台/女儿墙/屋顶设备都标记 `visualOnly=true`、`procedural_street_profile`，不写回 GeoJSON 或高度属性。

Facade Engine V1.5 当前样例生成2,456个墙体真实窗洞（`FacadeWallBuilder`，覆盖311个立面/42个建筑部件，`facadePlacementViolations=0`；22,396个墙体三角形绕序/退化违规均为0），并配齐非金属反射玻璃、退入墙内的0.10 m窗套和四根实体铝条组成的物理窗框；2,456扇窗均带窗台、过梁，较宽窗格带中梃，玻璃按稳定哈希拆成3种材质变体（1,253清透冷色/736深色高反射/467暖色室内感，实例数合计2,456）。`FacadeOrientationAnalyzer` 已统一CW/CCW切线方向使旋转基底始终右手系，并在临街评分中加入“道路位于外法线一侧”条件：当前42个精细主立面全部满足 `frontRoadOutsideCount=42`；浏览器内合成CW/CCW对照审计通过、基底行列式最小值1.0。另有3组与阳台门对齐的阳台板/栏板与6片侧板、337段女儿墙及337段压顶、317块底层基座、39个临街主立面入口/雨棚/门前台阶、73个带格栅与支架的程序化空调组合体、272道住宅模板楼层腰线、19个与入口对齐的楼梯/电梯核心分区、59条未知建筑虚线轮廓；商业橱窗、公共遮阳板与屋顶设备因缺少可靠类型/证据均为0。`FacadeTemplates` 为住宅、商业、公共、通用各定义3种稳定模板（当前样例实际启用住宅与通用共6种）。`FacadeBatching` 将107个建筑轮廓按 `(profile, material)` 合并为22个静态批次，原逐栋低复杂度轮廓挤出网格保留在 layer 1 作为拾取代理而不参与绘制。`updateFacadeLod` 实现三档LOD：精细构件按80 m空间块分组（当前38块），相机到块包围盒≤115 m为near；无近景块且相机到场景包围盒≤500 m为mid，仅显示粗粒度立面；更远为far。路线在数据模式显示3.8 m柔和色带、街景模式仅显示0.28 m低饱和细线；未知体块数据模式默认显示、街景默认隐藏并可主动勾选检查；`OutdoorEnvironment` 以程序化天空/太阳/地面/建筑剪影替代室内 `RoomEnvironment`；独立 `illustrative_landscape` 示意图层含3种稳定树形（15/15/14，共44株）、24丛低矮灌木与10段路缘绿化，数据模式隐藏，标记 `notSurveyed=true`，不混入真实树木/绿化。参考 `F:\PyProjects\saltline` 后，`StreetPostProcessor` 使用线性HDR/4×MSAA单通道合成（曝光1.02、ACES、微锐化0.22、轻量高光0.10、暗角0.16、颗粒0.0065、抖动、可勾选开关，数据模式直出）；`StreetSurfaceMaterials` 改为两层体系：低对比连续基础PBR（地面平铺周期约78 m、不再绘制水洼斑块）+ 仅覆盖当前场景边界+36 m的非平铺局部湿润覆盖层（9个不规则多瓣水洼簇、3处淡湿斑，数据模式隐藏）。本机headless-Chrome连续5次采样中位数为60 FPS：数据鸟瞰18 Draw Calls/8,459三角形，街景远景0/38精细块、47 Draw Calls/86,958三角形，中景64 Draw Calls/120,524三角形，窗户近景5/38块、67 Draw Calls/93,227三角形；三个档位均达到 `drawCalls < 250`。本机RTX 4060 Ti、1920×1080、Chrome 159 GPU加速基准：街景后期开/关60.0/59.3 FPS，正立面后期开/关60.0/59.8 FPS，P95帧时间均16.8 ms，详见 `reports/performance_benchmark.json`；CI软件渲染只做正确性与Draw Calls门禁，不把2 FPS当成桌面性能结论。7张验收截图位于 `reports/visual_qa/`，详细规格与未完成边界见 [VISUAL_ART_UPGRADE.md](docs/VISUAL_ART_UPGRADE.md)。

## Three.js 验证页

```powershell
pnpm dev
# 或 .\run_web.bat，自动打开 http://127.0.0.1:5425/
```

也可以双击 `run_web.bat`。离线页支持建筑/道路/绿化/树木/路线/AOI 图层、鸟瞰/街道/全范围视角、点击建筑属性面板和数据统计。建筑按高度来源着色：赤陶色为 CMAB B/C 级估算或合成，蓝色为楼层推算，米色为明确/授权高度，灰色为未知（25 m 预览）；属性面板显示 CMAB ID、可信度、匹配 IoU、质心距、面积比、年份和 CC BY 4.0 许可。顶部“CMAB 复核”按钮提供47个待复核候选的轮廓叠加、指标对比、定位与“确认匹配关系/排除该候选/继续待定”记录；复核与高度回填严格分离。`web/public/data/buildings.geojson` 是供查看器与百度官方 JSAPI 叠加使用的 enriched 副本，原始 P1 文件始终在 `data/processed/buildings.geojson`。Wensan3D 不再读取骑行游戏目录下的 `node_modules`。

百度地图模式是官方 WebGL JSAPI 实时底图与 OSM 叠加对照，不是静态截图。浏览器 AK 已配置在 Git 忽略的 `wensan3d/.env.local`，并已实测加载 `BMapGL`、地图 canvas、105 栋建筑对应的 107 个 Polygon、28 条 OSM 道路和 1 条路线 Polyline。对照面板支持：OSM 建筑/道路/路线开关、按高度来源着色、统一青色 OSM 轮廓、仅显示 45 栋 CMAB 来源建筑、0%–70% 填充透明度以及回到全路段。配置格式：

```text
VITE_BAIDU_MAP_AK=your_baidu_browser_ak
```

AK 不进 Git。没有 AK 时按钮禁用，离线 Three.js 页面完全可用。百度模式只通过公开的 BMapGL `Map/Polygon/Polyline` 做位置对照，不抓取、缓存或导出百度瓦片和建筑几何。若需要可保存、可再分发的静态对照图，应改用仅有开放许可的数据底图，或另行取得百度书面授权。

## 路线人工确认门禁

当前 `data/processed/route_centerline.geojson` 的属性为 `route_status=approved`，并记录了批准人、时间、说明和上一状态。后续如需修改路线，只改 `data/input/route_centerline.geojson`，自动处理不会覆盖人工修订。

`data/input/README.md` 同时说明授权建筑高度 CSV 和实测树木 GeoJSON 的接入格式。剩余 warning 来自仍有 59 栋缺少可用高度、CMAB 覆盖有限且为未核验估算、单株树数据缺失和 1 栋 OSM 几何修复记录，不是流水线失败。

## 与骑行游戏的关系

当前拆分后的目录：

```text
bike summer/
├── summer-cycle/   # 骑行游戏（独立项目）
├── Wensan3D/       # 地理数据与三维验证（独立项目）
└── 启动 Summer Cycle.bat
```

现阶段两个项目互不 import，避免不稳定的 P1 数据代码影响游戏构建。将来 Wensan3D 成熟后，推荐以版本化产物接入游戏：

1. Wensan3D 输出带 manifest/版本号/许可证的数据包，例如 `dist/wensan3d-data-v1/`。
2. Wensan3D 单独发布渲染包 `@wensan3d/three`，只暴露 `loadWensanData()`、`createWensanLayer()`、`updateLOD()` 等稳定接口。
3. `summer-cycle` 通过 pnpm workspace 的本地依赖或 Git 子模块引用固定版本，不直接复制源文件。
