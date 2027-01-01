# Wensan3D Facade Reconstruction V1

## 1. 目标与原则

本项目从“所有建筑都由规则生成一个看起来合理的立面”转向：

> **GIS 建筑骨架 + 真实授权影像校正纹理 + 程序化回退补全**

真实影像优先，但没有真实照片证据的立面必须明确保持程序化回退（D 级），不能用程序化结果冒充真实重建。数据模式仍只表达 GIS / 高度证据，不受街景照片纹理影响。

三层职责：

1. **GIS 骨架**：建筑轮廓、ID、位置、高度证据、道路、AOI。继续来自现有 OSM / CMAB / P1 数据。
2. **真实外观**：自行采集或明确许可的授权照片，经单应透视校正后绑定到指定建筑的真实立面上。
3. **程序化补全**：没有影像的侧面、背面、屋顶继续使用现有 Facade Engine；只有可靠几何证据时才生成实体窗洞、阳台等构件。

## 2. 证据分级与许可门禁

| 等级 | 依据 | 用途 |
|---|---|---|
| A | 多视角摄影测量 / 人工核验真实几何与纹理 | 真实几何与纹理 |
| B | 清晰正面或近正面照片，经过透视校正 | 真实纹理，几何仍采用 GIS 轮廓与高度 |
| C | 授权的公开影像，局部观察 | 有限影像投影，明确标注 |
| D | 无可用影像或绑定未通过门禁 | 现有程序化立面回退 |

照片导入时记录并校验：

- `project_owned`、`licensed_third_party_derivative`、`CC0-1.0`、`CC-BY-4.0`、`CC-BY-SA-4.0` 为当前允许集合；
- CC-BY / CC-BY-SA 必须提供作者、来源 URL、署名文本和许可信息；
- `licensed_third_party_derivative` 专用于有书面授权的第三方截图/照片，必须提供非空 `authorization_reference` 与 `source_provider`；
- Web 端只加载 `license_ok=true`、等级 A/B/C、`verification_status` 为 `reviewed` / `verified` / `limited_projection` 且纹理位于受控目录的证据；
- 禁止抓取或截图百度地图 / 百度全景作为纹理或摄影测量输入，除非取得明确书面授权。

## 3. 目录结构

```text
data/facade_evidence/
  images/raw/                 # 原始授权照片（Git 忽略二进制）
  images/corrected/           # 透视校正 PNG（Git 忽略）
  images/masks/               # 遮挡蒙版（Git 忽略）
  reconstruction/
    pointcloud/ meshes/ textures/   # 为摄影测量阶段预留（Git 忽略）
  image_manifest.json         # 图像哈希、EXIF、许可、验证、校正版本
  facade_inventory.json       # 105 栋 / 759 立面的角色、朝向、长度、证据等级
  coverage_report.json        # 当前覆盖率与排除原因
  pilot_plan.json             # 5 栋试点候选
  facade_bindings.json        # 照片/校正版本到建筑立面的绑定
  public_source_survey.json   # Mapillary / KartaView 覆盖调查状态
  evidence_report.json        # 证据追溯报告
web/public/data/
  facade_evidence.json        # Web 端加载的精简证据清单
  facade_evidence/textures/   # 导出的 WebP（Git 忽略）
```

核心 Python 模块：

- `pipeline/facade_inventory.py`：逐栋逐立面清单、朝向、临街评分、证据等级与试点计划。
- `pipeline/facade_image_import.py`：图片哈希、EXIF、许可审计、亮度/对比度/清晰度检测。
- `pipeline/facade_rectification.py`：NumPy 单应矩阵 + 双线性采样透视校正 + 遮挡蒙版。
- `pipeline/facade_multiview.py`：多角度授权截图/照片的配准、曝光归一、质量加权与融合。
- `pipeline/facade_evidence.py`：覆盖调查、绑定、Web 导出、CLI 编排。

核心 Web 模块：

- `web/render/FacadeEvidenceLoader.ts`：证据清单/纹理加载、许可与审核门禁、建筑立面匹配。
- `web/render/FacadeTextureProjector.ts`：真实照片面板几何（单位 UV、正确绕序）。
- `web/main.ts`：证据立面优先替换程序化立面；其余立面保持 D 级回退。

## 4. 当前数据状态（2027-01-01）

- AOI：`aoi-8df339c35249`，富丽苑 → 丹桂公寓 302.5 m 样例段。
- 建筑：105 栋；立面清单：759 个；精确建筑部件：107 个。
- 证据覆盖：A=0、B=0、C=0、D=759；覆盖率 0%。
- 原始图片元数据：11 张用户提供候选截图（存于被 Git 忽略的 `data/photo/` 与证据 raw 目录）；质量检查 10 张 `usable`、1 张 `needs_review`；因缺少来源署名与书面授权引用，`license_ok=true` 为 0 张；已绑定立面仍为 0。
- Mapillary：`skipped_missing_token`（需要 `MAPILLARY_ACCESS_TOKEN`）。
- KartaView：`skipped_missing_token`（需要 `KARTAVIEW_ACCESS_TOKEN`）。
- 结论：`no_open_imagery_coverage_verified_for_aoi`，推荐自行采集 302.5 m 路段照片。
- 试点候选：`osm_building_way_154108890`（5幢）、`osm_building_way_154108891`（4幢）、`osm_building_way_29174270`（秋月阁1幢）、`osm_building_way_29174269`（秋月阁2幢）、`osm_building_way_29174768`（20幢）。五栋状态均为 `awaiting_authorized_photo`。

这些数字是诚实的空证据状态，不代表已经完成实景重建。

## 5. 摄影采集规范

针对当前 302.5 m 路段：

- 在人行道或合法公共拍摄位置，沿街每 3–5 m 拍摄一个位置；
- 每栋目标建筑拍正面、两侧斜角、底层入口，必要时补拍屋顶轮廓；
- 手机 4K 或高质量原图即可；建议不低于 1600×900，避免运动模糊、逆光和严重遮挡；
- 开启 EXIF/GPS（或导入时手动填写拍摄时间、方向、焦距/水平视场）；
- 照片之间保持较高重叠，方便未来进入 SfM/MVS；
- 保留原始文件，不对原始照片做覆盖写入；
- 每次导入通过 `import-image`，生成 SHA-256 与许可记录。

## 6. 标准操作流程

以下示例中的路径、图片 ID、建筑 ID、角点均需替换为真实数据：

```powershell
# 1. 初始化、逐立面清单与公开来源覆盖调查
.\.venv\Scripts\python.exe -m pipeline.facade_evidence init
.\.venv\Scripts\python.exe -m pipeline.facade_evidence inventory --survey-public

# 可选：在环境中配置授权访问令牌后再调查 Mapillary / KartaView（不会自动下载照片）
# $env:MAPILLARY_ACCESS_TOKEN="..."
# $env:KARTAVIEW_ACCESS_TOKEN="..."
# .\.venv\Scripts\python.exe -m pipeline.facade_evidence survey-public

# 2. 导入一张自行拍摄且许可清晰的正面照片
.\.venv\Scripts\python.exe -m pipeline.facade_evidence import-image .\photos\building5_front.jpg `
  --license project_owned --author "项目作者" --captured-at "2027-01-02T10:30:00" `
  --heading 180 --pitch -2 --fov 72

# 3. 质量检查（分辨率、亮度、对比度、清晰度）
.\.venv\Scripts\python.exe -m pipeline.facade_evidence validate-image --image-id img_xxxxxxxxxxxx

# 4. 指定照片中立面四角（左上;右上;右下;左下，按 EXIF 旋转后的显示方向）
#    指定建筑与 front 立面时，目标宽高比采用 GIS 立面长度 / 建筑高度
.\.venv\Scripts\python.exe -m pipeline.facade_evidence rectify `
  --image-id img_xxxxxxxxxxxx `
  --corners "240,170;1380,145;1450,880;180,905" `
  --building-id osm_building_way_154108890 --facade-key front `
  --mask-polygon "0,0;120,0;120,80;0,80"

# 5. 人工核对校正结果后绑定为 B 级 reviewed 证据
.\.venv\Scripts\python.exe -m pipeline.facade_evidence bind-facade `
  --image-id img_xxxxxxxxxxxx --rectification-id rect_xxxxxxxxxxxx `
  --building-id osm_building_way_154108890 --facade-key front `
  --grade B --verification-status reviewed --confidence high

# 6. 生成 Web 清单与纹理，刷新覆盖报告
.\.venv\Scripts\python.exe -m pipeline.facade_evidence export
.\.venv\Scripts\python.exe -m pipeline.facade_evidence status
```

`mask-polygon` 使用校正后输出图像的像素坐标，可多次传入；蒙版单独保存，当前不会自动擦除原图像素，方便后续人工修图或 inpaint，并会记录 `occlusion_ratio`。

## 7. Web 渲染优先级与回退

1. 浏览器启动时加载 `/data/facade_evidence.json`。
2. 只有通过等级、许可、审核、纹理路径与加载门禁的立面进入 `loaded` 列表。
3. 对每栋建筑的每个真实立面：
   - 如果存在匹配证据（front/rear 按角色；side 还必须满足外法线点积 ≥ 0.97），生成单位 UV 的真实照片面板并从批次材质中渲染；
   - **该立面完全跳过程序化窗户、窗套、窗框、窗台、过梁、中梃、入口、阳台、空调、腰线、楼梯核心等覆盖物**，避免挡住真实照片结构；
   - 同一建筑没有证据的侧面/背面、以及无任何证据的建筑，继续现有程序化立面（D 级回退）。
4. Web 面板使用 `MeshBasicMaterial` 显示校正图像，避免再被太阳/墙面 PBR 二次着色；数据模式仍使用原始高度来源配色。
5. 页面状态区显示：`实景立面证据：X / 759（A/B/C/D）· 程序化回退 Y · 公开影像调查状态`。

## 8. 多角度授权截图 / 照片融合算法

**边界说明：代码不自动打开百度地图抓图、截图、破解全景瓦片或下载影像。** 只有取得百度或
其他数据方明确允许“下载/保存/计算机视觉处理/衍生纹理与发布”的书面授权后，才可由用户手动
提供多张授权截图，以 `licensed_third_party_derivative` 与 `authorization_reference` 导入；
否则继续使用自行拍摄照片，或只用百度官方 JSAPI 做交互对照。

`pipeline/facade_multiview.py` 对同一建筑同一立面的多张已透视校正视图执行：

1. **统一到米制画布**：按立面 `length_m / height_m` 输出统一分辨率；原始有效像素面积
   低于目标时降低该视图权重，避免远图/小图被放大后与近景等权。
2. **曝光归一**：以参考视图有效区域平均亮度为目标，对每张视图做限制在 `0.62–1.55`
   的亮度增益。
3. **梯度相位相关配准**：对亮度梯度图加 Hann 窗做 FFT 相位相关，抛物线插值获得亚像素
   平移；最大允许位移为画布 4%，峰值比不足 `1.8` 时忽略并保持校正后的原始位置。
4. **逐像素可信度权重**：
   - 用户指定权重；
   - 分辨密度因子（原始校正图像素 / 目标像素的平方根）；
   - 视线角度因子：相机 `heading_deg` 与立面理想正面方向（外法线朝向 + 180°）的夹角余弦，
     斜视角降低权重；
   - 局部清晰度因子：5×5 平滑梯度幅值相对全图清晰度中位数，限制在 `0.28–2.0`；
   - 中心先验：越靠校正图边缘权重略低（最低 `0.68`）；
   - 遮挡蒙版权重为 0，平移配准后同步移动；
5. **加权融合**：`RGB = Σ(w_i × RGB_i) / Σw_i`，输出融合 PNG 与归一化置信度图，
   全零权重区域回退到参考视图；
6. **可追溯输出**：`multiview_fusions.json` 保存每张图的配准位移/峰值比、曝光增益、
   角度差、平均权重与权重占比；`bind-fusion` 将融合结果作为 B 级证据绑定，Web 导出仍走
   同一许可/审核门禁。

CLI 示例（`--view` 格式 `image_id:rectification_id[:user_weight]`，至少两张）：

```powershell
.\.venv\Scripts\python.exe -m pipeline.facade_evidence fuse-views `
  --building-id osm_building_way_154108890 --facade-key front `
  --view img_aaaaaaaaaaaa:rect_111111111111:1.0 `
  --view img_bbbbbbbbbbbb:rect_222222222222:0.8 `
  --view img_cccccccccccc:rect_333333333333:0.6 `
  --reference-image-id img_aaaaaaaaaaaa --output-width 1600

.\.venv\Scripts\python.exe -m pipeline.facade_evidence bind-fusion `
  --fusion-id fusion_xxxxxxxxxxxx `
  --building-id osm_building_way_154108890 --facade-key front `
  --grade B --verification-status reviewed --confidence high

.\.venv\Scripts\python.exe -m pipeline.facade_evidence export
```

## 9. 验收体系

每个绑定立面至少保存/检查：

- 原图 SHA-256、作者、许可、来源 URL、拍摄时间、相机方向/视场；
- 四角坐标、输出尺寸、真实宽高比、单应矩阵、校正图 SHA-256、遮挡蒙版与遮挡率；
- 同一建筑同一视角的“实拍照片 / 三维截图”对照（真实试点资产到位后人工验收）；
- 窗户数量/位置、阳台、入口、墙面颜色、材料、老化痕迹与照片一致；
- 不同角度下三维关系合理；每个纹理可回溯到图像与许可；
- 没有证据的立面在 UI 和报告中明确为 D 级，禁止用“照片重建”描述。

自动化门禁：

- Python：清单 105 栋 / 759 立面、试点 5 栋等待照片、许可允许/拒绝（含第三方授权引用）、导入校验、单位单应往返、透视校正、相位相关位移恢复、多视图融合/置信度/绑定/WebP 导出、覆盖统计、无令牌调查状态。
- 浏览器：空证据时保持 0/759 与 759 回退；内存 DataURL 测试验证 reviewed B 级可加载、非白名单许可被拒、front 精确匹配、错误建筑被拒、纹理材质创建；投影面板 2 三角形绕序与 0..1 UV 检查。
- 现有 18+ 项 P1 / 前端 / API / 性能回归继续保留。

## 10. 阶段与后续

- **Phase 1（本轮完成）**：证据清单、覆盖率调查、许可记录、照片导入、质量检测、四点透视校正、蒙版、绑定、Web 清单导出、Web 回退/优先切换、自动化测试。
- **Phase 2（等待授权确认与人工标注）**：已导入 11 张候选截图并通过基础质量检查，但尚未确认作者/来源/许可引用、对应建筑与立面四角；只有补齐授权与人工标注后才能校正、融合并进入 Web 映射。当前没有把待授权候选冒充成实景证据。
- **Phase 3（未来）**：对多视角覆盖充分的建筑引入 SfM/MVS，生成点云、网格与贴图，并继续使用 GIS 轮廓/高度约束坐标和尺度。本版本只预留目录，不包含摄影测量重建实现。
- **3DGS**：未来可作为独立“实景展示层”，不替代 GIS 建筑网格、拾取、高度与空间分析。
