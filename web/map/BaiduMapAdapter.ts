/**
 * Optional Baidu WebGL map comparison.
 *
 * Uses only the documented public BMapGL script API and requires a browser AK in
 * VITE_BAIDU_MAP_AK. Offline Three.js remains the default and never depends on this module.
 */

const PI = Math.PI;
const X_PI = (PI * 3000) / 180;
const A = 6378245;
const EE = 0.006693421622965823;

function inChina(lon: number, lat: number): boolean {
  return lon >= 72.004 && lon <= 137.8347 && lat >= 0.8293 && lat <= 55.8271;
}
function transformLat(x: number, y: number): number {
  let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  ret += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
  ret += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
  return ret;
}
function transformLon(x: number, y: number): number {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  ret += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
  ret += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
  return ret;
}
function wgs84ToBd09(lon: number, lat: number): [number, number] {
  if (!inChina(lon, lat)) return [lon, lat];
  let dLon = transformLon(lon - 105, lat - 35);
  let dLat = transformLat(lon - 105, lat - 35);
  const radLat = (lat / 180) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLon = (dLon * 180) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  dLat = (dLat * 180) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
  const gLon = lon + dLon;
  const gLat = lat + dLat;
  const z = Math.sqrt(gLon * gLon + gLat * gLat) + 0.00002 * Math.sin(gLat * X_PI);
  const theta = Math.atan2(gLat, gLon) + 0.000003 * Math.cos(gLon * X_PI);
  return [z * Math.cos(theta) + 0.0065, z * Math.sin(theta) + 0.006];
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) return resolve();
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Baidu JSAPI script failed to load"));
    document.head.appendChild(script);
  });
}

export function hasBaiduKey(): boolean {
  return Boolean(import.meta.env.VITE_BAIDU_MAP_AK);
}

type GeoFeature = {
  properties?: Record<string, any>;
  geometry: { type: string; coordinates: any };
};
type GeoCollection = { features?: GeoFeature[] };

export type BaiduComparisonState = {
  buildingFeatures: number;
  buildingPolygons: number;
  buildingOverlays: number;
  roadFeatures: number;
  roadOverlays: number;
  routeOverlays: number;
  cmabBuildings: number;
  cmabPolygons: number;
  colorByHeight: boolean;
  cmabOnly: boolean;
  overlayOpacity: number;
  buildingsVisible: boolean;
  roadsVisible: boolean;
  routeVisible: boolean;
  viewCenterWgs84: [number, number];
  viewBoundsWgs84: [number, number, number, number];
  initialZoom: number;
};

const heightStyles: Record<string, { stroke: string; fill: string }> = {
  CMAB: { stroke: "#824732", fill: "#bd6e56" },
  estimated_from_floors: { stroke: "#315f75", fill: "#6590a2" },
  source_height: { stroke: "#786445", fill: "#c6a878" },
  authorized_source: { stroke: "#786445", fill: "#c6a878" },
  unknown: { stroke: "#65706b", fill: "#a7a7a2" },
};
const uniformOutline = { stroke: "#007e9f", fill: "#00a6d6" };

function polygonParts(geometry: GeoFeature["geometry"]): number[][][][] {
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

function lineParts(geometry: GeoFeature["geometry"]): number[][][] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}

function collectLonLat(geometry: GeoFeature["geometry"], result: number[][]): void {
  const visit = (value: any): void => {
    if (!Array.isArray(value)) return;
    if (value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number") {
      result.push([value[0], value[1]]);
      return;
    }
    for (const item of value) visit(item);
  };
  visit(geometry.coordinates);
}

function chooseInitialZoom(widthM: number, heightM: number): number {
  const span = Math.max(widthM, heightM);
  if (span <= 120) return 19;
  if (span <= 220) return 18;
  if (span <= 450) return 17;
  if (span <= 900) return 16;
  if (span <= 1800) return 15;
  if (span <= 3500) return 14;
  if (span <= 7000) return 13;
  return 12;
}

export async function mountBaiduMap(container: HTMLElement): Promise<string> {
  const ak = import.meta.env.VITE_BAIDU_MAP_AK as string | undefined;
  if (!ak) throw new Error("VITE_BAIDU_MAP_AK 未配置，继续使用离线 Three.js 模式");
  const css = document.querySelector<HTMLLinkElement>('link[data-bmapgl-ui="gl"]');
  if (!css) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://api.map.baidu.com/res/webgl/10/bmap.css";
    link.dataset.bmapglUi = "gl";
    document.head.appendChild(link);
  }
  // The api?type=webgl bootstrap uses document.write and only works during initial parsing.
  // Dynamic pages should load the same-origin getscript payload directly.
  await loadScript(
    `https://api.map.baidu.com/getscript?type=webgl&v=1.0&ak=${encodeURIComponent(ak)}&services=`,
  );
  for (let i = 0; i < 50 && !(window as unknown as { BMapGL?: unknown }).BMapGL; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const BMapGL = (window as unknown as { BMapGL?: any }).BMapGL;
  if (!BMapGL) throw new Error("BMapGL SDK 未加载");
  const byId = <T extends HTMLElement>(id: string): T => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`缺少对照控件 #${id}`);
    return element as T;
  };
  const controls = {
    buildings: byId<HTMLInputElement>("baidu-buildings-visible"),
    roads: byId<HTMLInputElement>("baidu-roads-visible"),
    route: byId<HTMLInputElement>("baidu-route-visible"),
    colorHeight: byId<HTMLInputElement>("baidu-color-height"),
    cmabOnly: byId<HTMLInputElement>("baidu-cmab-only"),
    opacity: byId<HTMLInputElement>("baidu-overlay-opacity"),
    opacityValue: byId<HTMLOutputElement>("baidu-opacity-value"),
    resetView: byId<HTMLButtonElement>("baidu-reset-view"),
    summary: byId<HTMLElement>("baidu-summary"),
  };
  container.innerHTML = "";
  const map = new BMapGL.Map(container);
  map.enableScrollWheelZoom(true);
  const [buildings, roads, route] = await Promise.all([
    fetch("/data/buildings.geojson").then((r) => r.json()),
    fetch("/data/roads.geojson").then((r) => r.json()),
    fetch("/data/route_centerline.geojson").then((r) => r.json()),
  ]) as [GeoCollection, GeoCollection, GeoCollection];
  const buildingFeatures = buildings.features ?? [];
  const roadFeatures = roads.features ?? [];
  const routeFeatures = route.features ?? [];
  const viewCoords: number[][] = [];
  for (const feature of [...buildingFeatures, ...routeFeatures]) collectLonLat(feature.geometry, viewCoords);
  if (!viewCoords.length) throw new Error("当前路线和建筑没有可用于地图适配的坐标");
  const west = Math.min(...viewCoords.map(([lon]) => lon));
  const east = Math.max(...viewCoords.map(([lon]) => lon));
  const south = Math.min(...viewCoords.map(([, lat]) => lat));
  const north = Math.max(...viewCoords.map(([, lat]) => lat));
  const viewBoundsWgs84: [number, number, number, number] = [west, south, east, north];
  const viewCenterWgs84: [number, number] = [(west + east) / 2, (south + north) / 2];
  const midLatRad = (viewCenterWgs84[1] * Math.PI) / 180;
  const widthM = (east - west) * 111320 * Math.cos(midLatRad);
  const heightM = (north - south) * 110540;
  const initialZoom = chooseInitialZoom(widthM, heightM);
  const [centerLon, centerLat] = wgs84ToBd09(viewCenterWgs84[0], viewCenterWgs84[1]);
  const initialCenterPoint = new BMapGL.Point(centerLon, centerLat);
  map.centerAndZoom(initialCenterPoint, initialZoom);
  const cmabBuildings = buildingFeatures.filter((feature) => feature.properties?.height_source === "CMAB").length;
  const cmabPolygons = buildingFeatures
    .filter((feature) => feature.properties?.height_source === "CMAB")
    .reduce(
      (count, feature) => count + polygonParts(feature.geometry).filter((rings) => rings[0]?.length >= 3).length,
      0,
    );
  const buildingPolygonCount = buildingFeatures.reduce(
    (count, feature) => count + polygonParts(feature.geometry).filter((rings) => rings[0]?.length >= 3).length,
    0,
  );
  let buildingOverlays: any[] = [];
  let roadOverlays: any[] = [];
  let routeOverlays: any[] = [];

  const removeOverlays = (overlays: any[]): void => {
    for (const overlay of overlays) map.removeOverlay(overlay);
    overlays.length = 0;
  };
  const pointsFromCoords = (coords: number[][]): any[] =>
    coords.map(([lon, lat]) => {
      const [bdLon, bdLat] = wgs84ToBd09(lon, lat);
      return new BMapGL.Point(bdLon, bdLat);
    });

  const getState = (): BaiduComparisonState => ({
    buildingFeatures: buildingFeatures.length,
    buildingPolygons: buildingPolygonCount,
    buildingOverlays: buildingOverlays.length,
    roadFeatures: roadFeatures.length,
    roadOverlays: roadOverlays.length,
    routeOverlays: routeOverlays.length,
    cmabBuildings,
    cmabPolygons,
    colorByHeight: controls.colorHeight.checked,
    cmabOnly: controls.cmabOnly.checked,
    overlayOpacity: Number(controls.opacity.value),
    buildingsVisible: controls.buildings.checked,
    roadsVisible: controls.roads.checked,
    routeVisible: controls.route.checked,
    viewCenterWgs84,
    viewBoundsWgs84,
    initialZoom,
  });

  const syncSummary = (): void => {
    const state = getState();
    const scope = state.cmabOnly ? `仅显示 CMAB 来源建筑 ${state.cmabBuildings} 栋` : `建筑 ${state.buildingFeatures} 栋（含 CMAB 补充）/ ${state.buildingPolygons} 个轮廓，道路 ${state.roadFeatures} 条`;
    controls.summary.textContent = `${scope}；当前叠加 ${state.buildingOverlays} 个建筑轮廓、${state.roadOverlays} 条 OSM 道路。`;
  };

  const renderBuildings = (): void => {
    removeOverlays(buildingOverlays);
    const colorByHeight = controls.colorHeight.checked;
    const onlyCmab = controls.cmabOnly.checked;
    const fillOpacity = Number(controls.opacity.value);
    if (controls.buildings.checked) {
      for (const feature of buildingFeatures) {
        const heightSource = String(feature.properties?.height_source ?? "unknown");
        if (onlyCmab && heightSource !== "CMAB") continue;
        const heightStyle = heightStyles[heightSource] ?? heightStyles.unknown;
        const style = colorByHeight ? heightStyle : uniformOutline;
        for (const rings of polygonParts(feature.geometry)) {
          const outer = rings[0];
          if (!outer || outer.length < 4) continue;
          const points = pointsFromCoords(outer.slice(0, -1));
          if (points.length < 3) continue;
          const overlay = new BMapGL.Polygon(points, {
            strokeColor: style.stroke,
            strokeWeight: colorByHeight && heightSource === "CMAB" ? 2 : 1.4,
            strokeOpacity: 0.95,
            fillColor: style.fill,
            fillOpacity,
          });
          map.addOverlay(overlay);
          buildingOverlays.push(overlay);
        }
      }
    }
    syncSummary();
  };

  const renderRoads = (): void => {
    removeOverlays(roadOverlays);
    if (controls.roads.checked) {
      for (const feature of roadFeatures) {
        for (const line of lineParts(feature.geometry)) {
          if (line.length < 2) continue;
          const overlay = new BMapGL.Polyline(pointsFromCoords(line), {
            strokeColor: "#1f6fb2",
            strokeWeight: 1.5,
            strokeOpacity: 0.62,
          });
          map.addOverlay(overlay);
          roadOverlays.push(overlay);
        }
      }
    }
    syncSummary();
  };

  const renderRoute = (): void => {
    removeOverlays(routeOverlays);
    if (controls.route.checked) {
      for (const feature of routeFeatures) {
        for (const line of lineParts(feature.geometry)) {
          if (line.length < 2) continue;
          const overlay = new BMapGL.Polyline(pointsFromCoords(line), {
            strokeColor: "#d65d3a",
            strokeWeight: 5,
            strokeOpacity: 0.94,
          });
          map.addOverlay(overlay);
          routeOverlays.push(overlay);
        }
      }
    }
    syncSummary();
  };

  controls.opacityValue.textContent = `${Math.round(Number(controls.opacity.value) * 100)}%`;
  let pendingBuildingFrame = 0;
  controls.opacity.oninput = () => {
    controls.opacityValue.textContent = `${Math.round(Number(controls.opacity.value) * 100)}%`;
    if (pendingBuildingFrame) return;
    pendingBuildingFrame = requestAnimationFrame(() => {
      pendingBuildingFrame = 0;
      renderBuildings();
    });
  };
  controls.buildings.onchange = renderBuildings;
  controls.colorHeight.onchange = renderBuildings;
  controls.cmabOnly.onchange = renderBuildings;
  controls.roads.onchange = renderRoads;
  controls.route.onchange = renderRoute;
  controls.resetView.onclick = () => map.centerAndZoom(initialCenterPoint, initialZoom);

  renderBuildings();
  renderRoads();
  renderRoute();
  (window as unknown as { __wensan3dBaidu?: unknown }).__wensan3dBaidu = {
    getState,
    map,
  };
  return `百度官方底图与 OSM 叠加对照已加载：${buildingFeatures.length} 栋建筑、${roadFeatures.length} 条道路，其中 CMAB 着色 ${cmabBuildings} 栋。`;
}
