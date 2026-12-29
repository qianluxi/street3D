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
  const map = new BMapGL.Map(container);
  const [centerLon, centerLat] = wgs84ToBd09(120.085, 30.275);
  map.centerAndZoom(new BMapGL.Point(centerLon, centerLat), 15);
  map.enableScrollWheelZoom(true);
  const [buildings, route] = await Promise.all([
    fetch("/data/buildings.geojson").then((r) => r.json()),
    fetch("/data/route_centerline.geojson").then((r) => r.json()),
  ]);
  const rings = (feature: any): number[][][] => {
    const g = feature.geometry;
    if (g.type === "Polygon") return g.coordinates;
    if (g.type === "MultiPolygon") return g.coordinates.flat();
    return [];
  };
  for (const feature of buildings.features ?? []) {
    const outer = rings(feature)[0];
    if (!outer) continue;
    const points = outer.slice(0, -1).map(([lon, lat]: number[]) => {
      const [bdLon, bdLat] = wgs84ToBd09(lon, lat);
      return new BMapGL.Point(bdLon, bdLat);
    });
    map.addOverlay(new BMapGL.Polygon(points, { strokeColor: "#315f75", strokeWeight: 1, fillColor: "#6590a2", fillOpacity: 0.28 }));
  }
  for (const feature of route.features ?? []) {
    const coords = feature.geometry.type === "LineString" ? feature.geometry.coordinates : [];
    const points = coords.map(([lon, lat]: number[]) => {
      const [bdLon, bdLat] = wgs84ToBd09(lon, lat);
      return new BMapGL.Point(bdLon, bdLat);
    });
    map.addOverlay(new BMapGL.Polyline(points, { strokeColor: "#d65d3a", strokeWeight: 5 }));
  }
  return "百度地图官方 WebGL 底图已加载；本项目几何以 Polyline/Polygon 叠加显示。";
}
