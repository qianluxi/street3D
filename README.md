# Wensan3D · P1

P1 是独立于游戏精细建模的地理数据系统：下载、清洗、验证和标准 GeoJSON 输出在前，P2 的窗户、阳台、空调和材质不进入这一层。

## 当前真实结果

- OSM 建筑：353 栋（corridor 内，完整轮廓保留）
- OSM 道路：127 条，其中文三西路主干候选 24 段
- OSM 绿化面：13 个，合计 158,784.1 m²
- OSM 单株树点：0 个；树排 4 条。没有补造虚拟单株树
- 高度：明确 `height` 0 栋；由 `building:levels` 估算 1 栋；未知 352 栋。未知建筑的 `height_m` 保持 `null`，Three.js 预览统一使用 `display_height_m = 25 m`
- Overture 对照：release `2026-12-16.0`，bbox 内 5,544 栋；corridor 内 353 栋与 OSM 同源同轮廓；独立来源疑似重复 0；bbox 内仅 2 栋带高度/楼层字段
- 几何修复：1 栋（OSM relation `19305800`）
- 路线：`approved`（2026-12-29，按项目所有者“完成剩余工作”的指示，对当前富丽苑 → OSM 西溪国家湿地公园边界候选进行人工批准）。候选长 2,213.49 m；人工批准副本保存在 `data/input/route_centerline.geojson`。正式 `aoi.geojson` 已生成。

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
.\.venv\Scripts\python.exe -m pipeline.run_pipeline process
.\.venv\Scripts\python.exe -m pipeline.run_pipeline compare
.\.venv\Scripts\python.exe -m pipeline.run_pipeline validate-route
.\.venv\Scripts\python.exe -m pipeline.run_pipeline build-aoi
.\.venv\Scripts\python.exe -m pipeline.run_pipeline validate
```

也可以双击 `run_pipeline.bat`。`data/raw/` 较大，已本地缓存并由 `.gitignore` 排除；处理结果与 manifest 保留。

## 测试

```powershell
$env:PYTHONPATH='.'
.\.venv\Scripts\python.exe -m pytest -q tests
```

## Three.js 验证页

```powershell
pnpm dev
# 或 .\run_web.bat，自动打开 http://127.0.0.1:5425/
```

也可以双击 `run_web.bat`。离线页支持建筑/道路/绿化/树木/路线/AOI 图层、鸟瞰/街道/全范围视角、点击建筑属性面板和数据统计。Wensan3D 不再读取骑行游戏目录下的 `node_modules`。

百度地图模式是官方 WebGL JSAPI 底图对照。浏览器 AK 已配置在 Git 忽略的 `wensan3d/.env.local`，并已实测加载 `BMapGL`、地图 canvas、建筑 Polygon 和路线 Polyline。配置格式：

```text
VITE_BAIDU_MAP_AK=your_baidu_browser_ak
```

AK 不进 Git。没有 AK 时按钮禁用，离线 Three.js 页面完全可用。百度模式只通过公开的 BMapGL `Map/Polygon/Polyline` 做位置对照，不抓取或缓存瓦片。实测截图见 `reports/baidu_map_screenshot.png`。

## 路线人工确认门禁

当前 `data/processed/route_centerline.geojson` 的属性为 `route_status=approved`，并记录了批准人、时间、说明和上一状态。后续如需修改路线，只改 `data/input/route_centerline.geojson`，自动处理不会覆盖人工修订。

`data/input/README.md` 同时说明授权建筑高度 CSV 和实测树木 GeoJSON 的接入格式。剩余 warning 仅来自公开高度/单株树数据缺失和 1 栋 OSM 几何修复记录，不是流水线失败。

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
