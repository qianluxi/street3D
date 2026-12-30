import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { hasBaiduKey, mountBaiduMap } from "./map/BaiduMapAdapter";

type LocalGeometry = { type: "Point" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon"; coordinates: any };
type SceneFeature = { id: string; properties: Record<string, any>; geometry: LocalGeometry };
type ScenePayload = {
  layers: Record<string, SceneFeature[]>;
  report: Record<string, any>;
  aoi_version_id?: string;
};

const canvas = document.getElementById("view") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor("#cbdadf");
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog("#cbdadf", 1100, 3600);
const camera = new THREE.PerspectiveCamera(48, 1, 0.15, 6000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;
scene.add(new THREE.HemisphereLight("#f7f4e8", "#52655e", 1.75));
const sun = new THREE.DirectionalLight("#fff3d9", 2.7);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.00035;
sun.shadow.normalBias = 0.035;
scene.add(sun);
scene.add(sun.target);

const sky = new THREE.Mesh(
  new THREE.SphereGeometry(5200, 32, 18),
  new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color("#6f9dbb") },
      horizonColor: { value: new THREE.Color("#dce8e5") },
      lowerColor: { value: new THREE.Color("#c8d2cc") },
    },
    vertexShader: `
      varying float vHeight;
      void main() {
        vHeight = normalize(position).y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 lowerColor;
      varying float vHeight;
      void main() {
        float h = clamp(vHeight, -1.0, 1.0);
        vec3 color = h >= 0.0
          ? mix(horizonColor, topColor, pow(h, 0.62))
          : mix(horizonColor, lowerColor, pow(-h, 0.5));
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  }),
);
sky.frustumCulled = false;
sky.renderOrder = -100;
scene.add(sky);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(5000, 5000).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: "#becbc0", roughness: 0.97, metalness: 0.0 }),
);
ground.position.y = -0.05;
ground.receiveShadow = true;
scene.add(ground);

const groups: Record<string, THREE.Group> = {};
for (const name of ["buildings", "roads", "green_areas", "trees", "tree_rows", "route_centerline", "aoi", "review_candidates"]) {
  groups[name] = new THREE.Group();
  groups[name].name = name;
  scene.add(groups[name]);
}

function facadePair(wallColor: string, roofColor: string) {
  return {
    wall: new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.84, metalness: 0.02 }),
    roof: new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.93, metalness: 0.01 }),
  };
}
const buildingMaterials = {
  source_height: facadePair("#c6a878", "#a58d65"),
  authorized_source: facadePair("#c6a878", "#a58d65"),
  CMAB: facadePair("#bd6e56", "#8d5141"),
  estimated_from_floors: facadePair("#6590a2", "#4b7180"),
  unknown: facadePair("#a7a7a2", "#828783"),
};
const hitMeshes: THREE.Mesh[] = [];
let sceneData: ScenePayload;
let bounds = new THREE.Box3();

function threePoint([east, north]: number[], y = 0): THREE.Vector3 {
  return new THREE.Vector3(east, y, -north);
}

function polygonParts(geometry: LocalGeometry): number[][][][] {
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

function shapeFromRings(rings: number[][][]): THREE.Shape | null {
  if (!rings.length) return null;
  const shape = new THREE.Shape();
  const outer = rings[0];
  shape.moveTo(outer[0][0], outer[0][1]);
  for (let i = 1; i < outer.length; i++) shape.lineTo(outer[i][0], outer[i][1]);
  shape.closePath();
  for (const ring of rings.slice(1)) {
    const hole = new THREE.Path();
    hole.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) hole.lineTo(ring[i][0], ring[i][1]);
    hole.closePath();
    shape.holes.push(hole);
  }
  return shape;
}

function addBuildings(features: SceneFeature[]): void {
  for (const feature of features) {
    const props = feature.properties;
    const height = Number(props.display_height_m || 9);
    const materialSet = buildingMaterials[(props.height_source as keyof typeof buildingMaterials) || "unknown"] ?? buildingMaterials.unknown;
    for (const rings of polygonParts(feature.geometry)) {
      const shape = shapeFromRings(rings);
      if (!shape) continue;
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, steps: 1 });
      geometry.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geometry, [materialSet.roof, materialSet.wall]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.feature = props;
      groups.buildings.add(mesh);
      hitMeshes.push(mesh);
      bounds.expandByObject(mesh);
    }
  }
}

function lineParts(geometry: LocalGeometry): number[][][] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

function addRibbons(features: SceneFeature[], group: THREE.Group, defaultWidth: number, fixedColor?: string): void {
  const geometries: THREE.BufferGeometry[] = [];
  for (const feature of features) {
    const props = feature.properties;
    const width = Number(props.visual_width_m || defaultWidth);
    const color = new THREE.Color(fixedColor || (props.is_target_road ? "#666d6d" : "#939a96"));
    for (const line of lineParts(feature.geometry)) {
      for (let i = 0; i < line.length - 1; i++) {
        const a = line[i];
        const b = line[i + 1];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 0.01) continue;
        const nx = (-dy / len) * width * 0.5;
        const ny = (dx / len) * width * 0.5;
        const pts = [
          [a[0] + nx, a[1] + ny],
          [a[0] - nx, a[1] - ny],
          [b[0] - nx, b[1] - ny],
          [b[0] + nx, b[1] + ny],
        ];
        const vertices = pts.flatMap(([east, north]) => [east, fixedColor ? 0.25 : 0.08, -north]);
        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
        geom.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: 4 }, () => [color.r, color.g, color.b]).flat(), 3));
        geom.setIndex([0, 1, 2, 0, 2, 3]);
        geom.computeVertexNormals();
        geometries.push(geom);
      }
    }
  }
  if (geometries.length) {
    const merged = mergeGeometries(geometries, false);
    geometries.forEach((g) => g.dispose());
    if (merged) {
      const material = fixedColor
        ? new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide })
        : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0.0, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(merged, material);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }
}

function addGreen(features: SceneFeature[]): void {
  const material = new THREE.MeshStandardMaterial({ color: "#78a36a", roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide });
  for (const feature of features) {
    for (const rings of polygonParts(feature.geometry)) {
      const shape = shapeFromRings(rings);
      if (!shape) continue;
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.03;
      mesh.receiveShadow = true;
      groups.green_areas.add(mesh);
    }
  }
}

function addTrees(features: SceneFeature[], rows: SceneFeature[]): void {
  if (features.length) {
    // Only real OSM tree points enter this layer. Clustered multi-lobe geometry is a
    // rendering improvement for future data; no trees are generated in empty locations.
    const trunkGeometry = new THREE.CylinderGeometry(0.22, 0.34, 3.0, 7);
    trunkGeometry.translate(0, 1.5, 0);
    const lobeA = new THREE.IcosahedronGeometry(1.9, 1);
    lobeA.translate(0, 4.65, 0);
    const lobeB = new THREE.IcosahedronGeometry(1.4, 1);
    lobeB.translate(1.2, 4.2, 0.65);
    const lobeC = new THREE.IcosahedronGeometry(1.3, 1);
    lobeC.translate(-1.05, 4.35, -0.6);
    const canopyGeometry = mergeGeometries([lobeA, lobeB, lobeC], false)!;
    lobeA.dispose();
    lobeB.dispose();
    lobeC.dispose();
    const trunkMaterial = new THREE.MeshStandardMaterial({ color: "#59483a", roughness: 0.96, metalness: 0.0 });
    const canopyMaterial = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.91, metalness: 0.0 });
    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, features.length);
    const canopies = new THREE.InstancedMesh(canopyGeometry, canopyMaterial, features.length);
    trunks.castShadow = true;
    trunks.receiveShadow = true;
    canopies.castShadow = true;
    canopies.receiveShadow = true;
    const palette = ["#3f683f", "#4f7647", "#5c814f", "#426846", "#678a58"].map((color) => new THREE.Color(color));
    const dummy = new THREE.Object3D();
    features.forEach((feature, i) => {
      const [east, north] = feature.geometry.coordinates as number[];
      const height = Number(feature.properties.height_m) > 0 ? Number(feature.properties.height_m) : 6.0;
      const crown = Number(feature.properties.crown_diameter_m) > 0 ? Number(feature.properties.crown_diameter_m) : height * 0.8;
      const verticalScale = height / 6.4;
      const crownScale = Math.max(0.55, crown / 4.8);
      dummy.position.set(east, 0, -north);
      dummy.rotation.set(0, (i * 2.399963) % (Math.PI * 2), 0);
      dummy.scale.set(crownScale, verticalScale, crownScale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      canopies.setMatrixAt(i, dummy.matrix);
      canopies.setColorAt(i, palette[i % palette.length]);
    });
    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    groups.trees.add(trunks, canopies);
  }
  const linePoints: number[] = [];
  for (const row of rows) {
    for (const line of lineParts(row.geometry)) {
      for (let i = 0; i < line.length - 1; i++) {
        linePoints.push(line[i][0], 0.35, -line[i][1], line[i + 1][0], 0.35, -line[i + 1][1]);
      }
    }
  }
  if (linePoints.length) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(linePoints, 3));
    groups.tree_rows.add(new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: "#42734e" })));
  }
}

function addAoi(features: SceneFeature[]): void {
  const material = new THREE.MeshBasicMaterial({ color: "#d65d3a", transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false });
  for (const feature of features) {
    const shape = shapeFromRings(polygonParts(feature.geometry)[0] ?? []);
    if (!shape) continue;
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.02;
    groups.aoi.add(mesh);
  }
}

function configureSunForSceneBounds(): void {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.z, 260);
  sun.target.position.set(center.x, 0, center.z);
  sun.position.set(center.x - radius * 0.58, Math.max(180, radius * 0.95), center.z + radius * 0.55);
  sun.target.updateMatrixWorld();
  const shadowDistance = Math.max(220, radius * 1.45);
  sun.shadow.camera.left = -shadowDistance;
  sun.shadow.camera.right = shadowDistance;
  sun.shadow.camera.top = shadowDistance;
  sun.shadow.camera.bottom = -shadowDistance;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = Math.max(1400, radius * 4.5 + 300);
  sun.shadow.camera.updateProjectionMatrix();
}

const reviewObjects = new Map<string, THREE.Group>();

function addReviewCandidates(features: SceneFeature[]): void {
  const fillMaterial = new THREE.MeshBasicMaterial({
    color: "#d9488f",
    transparent: true,
    opacity: 0.18,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  });
  const lineMaterial = new THREE.LineBasicMaterial({
    color: "#c2186c",
    transparent: true,
    opacity: 0.95,
    depthTest: false,
  });
  for (const feature of features) {
    const osmFeatureId = String(feature.properties.osm_feature_id ?? "");
    if (!osmFeatureId) continue;
    const group = new THREE.Group();
    group.name = `review_${osmFeatureId}`;
    for (const rings of polygonParts(feature.geometry)) {
      const shape = shapeFromRings(rings);
      if (!shape) continue;
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), fillMaterial);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.45;
      mesh.renderOrder = 20;
      group.add(mesh);
      const outer = rings[0];
      if (outer?.length) {
        const points = outer.map(([east, north]) => new THREE.Vector3(east, 0.5, -north));
        const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), lineMaterial);
        outline.renderOrder = 21;
        group.add(outline);
      }
    }
    group.visible = false;
    reviewObjects.set(osmFeatureId, group);
    groups.review_candidates.add(group);
  }
  groups.review_candidates.visible = false;
}

function updateStats(report: Record<string, any>): void {
  const stats = document.getElementById("stats")!;
  const enrichment = report.height_enrichment ?? {};
  const items = [
    ["建筑", report.counts.buildings],
    ["道路", report.counts.roads],
    ["绿化区域", report.counts.green_areas],
    ["单株树木", report.counts.trees],
    ["树排", report.counts.tree_rows],
    ["已知高度", report.height.known_total],
    ["CMAB估算", report.height.cmab_ml_estimated ?? 0],
    ["高度未知", report.height.unknown],
    ["高度已知率", `${(report.height.known_ratio * 100).toFixed(1)}%`],
  ];
  stats.innerHTML = items.map(([label, value]) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`).join("");
  const cmabCount = report.height.cmab_ml_estimated ?? 0;
  const sourceLabel = enrichment.status === "applied"
    ? `OSM · CMAB ${String(enrichment.dataset ?? "").replace("CMAB ", "")}（${cmabCount} 栋 B 级机器学习估算） · Overture 对照`
    : "OSM · Overture 对照（CMAB 尚未补充）";
  document.getElementById("quality-hint")!.textContent =
    `状态：${report.status} · 路线：${report.route.status} · 数据来源：${sourceLabel}`;
  document.getElementById("route-badge")!.textContent = report.route.approved ? "路线已批准" : "路线待人工确认";
}

function propertyText(p: Record<string, any>): string {
  const lines = [
    `Building ID: ${p.feature_id}`,
    `类型: ${p.building_type}`,
    `名称: ${p.name ?? "—"}`,
    `楼层数: ${p.floors_above_ground ?? "未知"}`,
    `高度记录: ${p.height_m ?? "未知"} m${p.height_m != null && p.height_is_estimated ? "（估算值）" : ""}`,
    `渲染高度: ${p.display_height_m} m`,
    `高度来源: ${p.height_source}${p.height_is_estimated ? "（估算，非实测）" : ""}`,
    `数据来源: ${p.source_provider}`,
    `许可证: ${p.source_license}`,
    `数据质量: ${p.data_quality}`,
    `验证状态: ${p.verification_status}`,
    `面积: ${p.area_m2} m²`,
  ];
  if (p.height_source === "CMAB") {
    lines.push(
      `高度可信度: ${p.height_confidence ?? "B"} 级（机器学习估算）`,
      `高度许可: ${p.height_license ?? "—"}`,
      `CMAB ID: ${p.height_source_id ?? "—"} · 数据集发布年: ${p.height_reference_year ?? "—"}`,
      `匹配质量: IoU ${p.match_iou ?? "—"} · 质心距 ${p.match_centre_distance_m ?? "—"} m · 面积比 ${p.match_area_ratio ?? "—"}`,
      `CMAB 功能/年代: ${p.cmab_function ?? "—"} / ${p.cmab_age ?? "—"}`,
    );
  }
  if (p.is_supplemental) {
    if (p.geometry_is_approximate) {
      lines.push(
        "补充轮廓: OSM 缺失；由两块相邻 CMAB 碎片凸包近似合成（D级，不代表真实边界）",
        `高度估算: 两块 CMAB 碎片面积加权平均（${p.height_confidence ?? "C"}级，非实测）`,
      );
    } else {
      lines.push("补充轮廓: OSM 缺失；几何与高度均来自 CMAB 机器学习估算");
    }
    lines.push(`身份复核: ${p.reference_review?.method ?? "人工复核"}（百度地图仅作名称位置参考，未导出百度几何或高度）`);
  }
  if (p.cmab_review_candidate) {
    const candidate = p.cmab_review_candidate;
    lines.push(
      `CMAB 复核候选（未采用，不覆盖高度）: ID ${candidate.cmab_id} · ${candidate.height_m} m · IoU ${candidate.iou} · 质心距 ${candidate.centre_distance_m} m`,
    );
  }
  return lines.join("\n");
}

function setView(kind: string): void {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.z, 300);
  if (kind === "street") {
    const route = sceneData.layers.route_centerline?.[0];
    const coords = route?.geometry.coordinates ?? [];
    if (coords.length >= 2) {
      const a = threePoint(coords[Math.min(10, coords.length - 2)], 1.75);
      const b = threePoint(coords[Math.min(30, coords.length - 1)], 1.7);
      camera.position.copy(a);
      controls.target.copy(b);
    }
  } else {
    const scale = kind === "full" ? 1.55 : 1.15;
    controls.target.copy(center);
    camera.position.set(center.x - radius * 0.55 * scale, radius * 0.72 * scale, center.z + radius * 0.62 * scale);
  }
  camera.near = kind === "street" ? 0.1 : 0.5;
  camera.far = 7000;
  camera.updateProjectionMatrix();
  controls.update();
}

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downAt = { x: 0, y: 0 };
canvas.addEventListener("pointerdown", (event) => (downAt = { x: event.clientX, y: event.clientY }));
canvas.addEventListener("pointerup", (event) => {
  if (Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 4) return;
  const rect = canvas.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(hitMeshes, false)[0];
  const panel = document.getElementById("properties")!;
  if (!hit) {
    panel.textContent = "点击一栋建筑查看来源、高度、楼层、许可证和质量等级。";
    return;
  }
  const p = hit.object.userData.feature as Record<string, any>;
  panel.textContent = propertyText(p);
});

document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view || "bird"));
});
document.querySelectorAll<HTMLInputElement>("input[data-layer]").forEach((input) => {
  input.addEventListener("change", () => (groups[input.dataset.layer!].visible = input.checked));
});

const baiduButton = document.getElementById("baidu-mode") as HTMLButtonElement;
const offlineButton = document.getElementById("offline-mode") as HTMLButtonElement;
const baiduPanel = document.getElementById("baidu-map")!;
const baiduCanvas = document.getElementById("baidu-canvas")!;
if (!hasBaiduKey()) {
  baiduButton.disabled = true;
  baiduButton.title = "配置 VITE_BAIDU_MAP_AK 后启用百度官方 WebGL 地图对照";
}
baiduButton.addEventListener("click", async () => {
  baiduPanel.classList.add("visible");
  try {
    const message = await mountBaiduMap(baiduCanvas);
    document.getElementById("route-badge")!.textContent = message;
  } catch (error) {
    baiduPanel.classList.remove("visible");
    alert(String(error));
  }
});
offlineButton.addEventListener("click", () => baiduPanel.classList.remove("visible"));

const reviewButton = document.getElementById("review-mode") as HTMLButtonElement;
const reviewPanel = document.getElementById("review-panel") as HTMLElement;
const reviewProgress = document.getElementById("review-progress")!;
const reviewDetails = document.getElementById("review-details")!;
const reviewNote = document.getElementById("review-note") as HTMLInputElement;
const reviewStatus = document.getElementById("review-status")!;
let reviewCandidates: SceneFeature[] = [];
let reviewDecisions: Record<string, Record<string, any>> = {};
let reviewIndex = 0;
let reviewOpen = false;
let reviewLoadError = "";

function reviewCandidateProps(): Record<string, any> | null {
  return reviewCandidates[reviewIndex]?.properties ?? null;
}

function currentReviewAoiVersion(): string {
  return String(sceneData.aoi_version_id ?? sceneData.report?.route?.aoi_version_id ?? "");
}

function reviewDecisionKey(candidate: Record<string, any>): string {
  return `${currentReviewAoiVersion()}::${String(candidate.osm_feature_id ?? "")}::${String(candidate.cmab_id ?? "")}`;
}

function reviewDecisionFor(candidate: Record<string, any>): Record<string, any> | null {
  const aoi = currentReviewAoiVersion();
  const key = reviewDecisionKey(candidate);
  const stored = reviewDecisions[key];
  if (
    !stored
    || stored.aoi_version_id !== aoi
    || stored.osm_feature_id !== String(candidate.osm_feature_id ?? "")
    || stored.cmab_id !== String(candidate.cmab_id ?? "")
  ) return null;
  return stored;
}

function updateReviewPanel(): void {
  const candidate = reviewCandidateProps();
  if (!candidate) {
    reviewProgress.textContent = "当前没有待复核候选";
    reviewDetails.textContent = "";
    return;
  }
  const osmFeatureId = String(candidate.osm_feature_id ?? "");
  const aoiVersionId = currentReviewAoiVersion();
  const osm = sceneData.layers.buildings.find((feature) => feature.properties.feature_id === osmFeatureId)?.properties ?? {};
  const stored = reviewDecisionFor(candidate);
  const decision = stored?.decision ?? "pending";
  const decisionLabel: Record<string, string> = {
    pending: "待定",
    accepted: "已确认匹配关系（未回填高度）",
    rejected: "已排除该候选",
  };
  const counts = { accepted: 0, rejected: 0, pending: 0 };
  let currentDecisionCount = 0;
  for (const item of reviewCandidates) {
    const storedDecision = reviewDecisionFor(item.properties);
    if (storedDecision) currentDecisionCount += 1;
    const state = storedDecision?.decision ?? "pending";
    counts[(state in counts ? state : "pending") as keyof typeof counts] += 1;
  }
  const staleCount = Object.keys(reviewDecisions).length - currentDecisionCount;
  reviewProgress.textContent = `${reviewIndex + 1} / ${reviewCandidates.length} · 已确认 ${counts.accepted} · 已排除 ${counts.rejected} · 待定 ${counts.pending}${staleCount > 0 ? ` · 历史版本记录 ${staleCount}` : ""}`;
  reviewDetails.textContent = [
    `OSM 建筑: ${osm.name ?? osmFeatureId}`,
    `OSM feature: ${osmFeatureId}`,
    `AOI 版本: ${aoiVersionId}`,
    `当前高度: ${osm.height_m ?? "未知"} m（${osm.height_source ?? "unknown"}）`,
    `CMAB 候选: ${candidate.cmab_id} · ${Number(candidate.candidate_height_m).toFixed(2)} m`,
    `匹配指标: IoU ${candidate.iou} · 质心距 ${candidate.centre_distance_m} m · 面积比 ${candidate.area_ratio_osm_over_cmab}`,
    `配准平移: dx ${candidate.registration_dx_m} m · dy ${candidate.registration_dy_m} m`,
    `粉色轮廓: 配准后的 CMAB 候选；当前判定: ${decisionLabel[decision] ?? decision}`,
  ].join("\n");
  reviewNote.value = String(stored?.note ?? "");
  for (const [key, object] of reviewObjects) object.visible = reviewOpen && key === osmFeatureId;
  groups.review_candidates.visible = reviewOpen;
}

function locateReviewCandidate(): void {
  const candidate = reviewCandidateProps();
  if (!candidate) return;
  const object = reviewObjects.get(String(candidate.osm_feature_id));
  if (!object) return;
  const box = new THREE.Box3().setFromObject(object);
  const center = box.getCenter(new THREE.Vector3());
  controls.target.set(center.x, 0, center.z);
  camera.position.set(center.x + 85, 70, center.z + 85);
  camera.updateProjectionMatrix();
  controls.update();
}

async function loadReviewDecisions(): Promise<void> {
  reviewLoadError = "";
  try {
    const response = await fetch("/__wensan_review", { cache: "no-store" });
    const document = await response.json();
    if (!response.ok || !document.ok) {
      throw new Error(document.error?.message ?? document.error ?? "review_load_failed");
    }
    reviewDecisions = document.decisions ?? {};
    if (document.document?.decisions) reviewDecisions = document.document.decisions;
  } catch (error) {
    reviewLoadError = String(error);
    reviewDecisions = {};
    reviewStatus.textContent = `复核记录读取失败: ${reviewLoadError}`;
  }
}

async function recordReviewDecision(decision: "accepted" | "rejected" | "pending"): Promise<void> {
  const candidate = reviewCandidateProps();
  if (!candidate) return;
  reviewStatus.textContent = "正在保存复核结果…";
  try {
    const response = await fetch("/__wensan_review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        aoi_version_id: currentReviewAoiVersion(),
        osm_feature_id: candidate.osm_feature_id,
        cmab_id: candidate.cmab_id,
        decision,
        candidate_height_m: candidate.candidate_height_m,
        osm_height_m: candidate.osm_height_m,
        iou: candidate.iou,
        centre_distance_m: candidate.centre_distance_m,
        note: reviewNote.value,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error?.message ?? result.error ?? "save_failed");
    reviewDecisions = result.document.decisions ?? {};
    const savedLabel = decision === "accepted" ? "已确认匹配关系" : decision === "rejected" ? "已排除该候选" : "继续待定";
    reviewStatus.textContent = `${savedLabel}：已写入独立审核文件；未修改或回填 height_m。`;
    if (decision !== "pending" && reviewIndex < reviewCandidates.length - 1) reviewIndex += 1;
    updateReviewPanel();
  } catch (error) {
    reviewStatus.textContent = `保存失败: ${String(error)}`;
  }
}

reviewButton.addEventListener("click", () => {
  reviewOpen = !reviewOpen;
  reviewPanel.hidden = !reviewOpen;
  reviewButton.textContent = reviewOpen ? "关闭复核" : `CMAB 复核 (${reviewCandidates.length})`;
  updateReviewPanel();
});
document.getElementById("review-prev")!.addEventListener("click", () => {
  reviewIndex = (reviewIndex - 1 + reviewCandidates.length) % Math.max(1, reviewCandidates.length);
  updateReviewPanel();
});
document.getElementById("review-next")!.addEventListener("click", () => {
  reviewIndex = (reviewIndex + 1) % Math.max(1, reviewCandidates.length);
  updateReviewPanel();
});
document.getElementById("review-locate")!.addEventListener("click", locateReviewCandidate);
document.getElementById("review-accept")!.addEventListener("click", () => void recordReviewDecision("accepted"));
document.getElementById("review-reject")!.addEventListener("click", () => void recordReviewDecision("rejected"));
document.getElementById("review-pending")!.addEventListener("click", () => void recordReviewDecision("pending"));

function resize(): void {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(1, height);
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);

function animate(): void {
  requestAnimationFrame(animate);
  controls.update();
  sky.position.copy(camera.position);
  renderer.render(scene, camera);
}

async function boot(): Promise<void> {
  sceneData = await fetch("/data/viewer_scene.json").then((response) => response.json());
  addBuildings(sceneData.layers.buildings);
  addRibbons(sceneData.layers.roads, groups.roads, 10);
  addGreen(sceneData.layers.green_areas);
  addTrees(sceneData.layers.trees, sceneData.layers.tree_rows);
  addRibbons(sceneData.layers.route_centerline, groups.route_centerline, 5, "#d65d3a");
  addAoi(sceneData.layers.aoi);
  configureSunForSceneBounds();
  sky.position.copy(camera.position);
  reviewCandidates = sceneData.layers.review_candidates ?? [];
  addReviewCandidates(reviewCandidates);
  await loadReviewDecisions();
  reviewButton.disabled = reviewCandidates.length === 0;
  reviewButton.textContent = `CMAB 复核 (${reviewCandidates.length})`;
  updateReviewPanel();
  updateStats(sceneData.report);
  groups.aoi.visible = false;
  resize();
  setView("bird");
  (window as unknown as { __wensan3d: unknown }).__wensan3d = {
    scene,
    camera,
    controls,
    groups,
    buildingCount: sceneData.layers.buildings.length,
    buildingMeshCount: hitMeshes.length,
    treeInstanceCount: sceneData.layers.trees.length,
    renderInfo: {
      shadows: renderer.shadowMap.enabled,
      shadowType: renderer.shadowMap.type,
      toneMapping: renderer.toneMapping,
      facadeMaterial: "MeshStandardMaterial",
      skyShader: true,
      clusteredTreeCanopy: true,
    },
    reviewCandidateCount: reviewCandidates.length,
    reviewState() {
      const candidate = reviewCandidateProps();
      const currentDecision = candidate ? reviewDecisionFor(candidate) : null;
      const currentDecisionCount = reviewCandidates.reduce(
        (count, item) => count + (reviewDecisionFor(item.properties) ? 1 : 0),
        0,
      );
      return {
        open: reviewOpen,
        index: reviewIndex,
        count: reviewCandidates.length,
        aoiVersionId: currentReviewAoiVersion(),
        candidate,
        currentDecisionKey: candidate ? reviewDecisionKey(candidate) : null,
        currentDecision,
        decisionCount: Object.keys(reviewDecisions).length,
        currentDecisionCount,
        staleDecisionCount: Object.keys(reviewDecisions).length - currentDecisionCount,
        loadError: reviewLoadError,
      };
    },
    buildingSourceCounts: sceneData.layers.buildings.reduce<Record<string, number>>((counts, feature) => {
      const source = String(feature.properties.height_source ?? "unknown");
      counts[source] = (counts[source] ?? 0) + 1;
      return counts;
    }, {}),
    cmabPropertyText(featureId?: string) {
      const mesh = hitMeshes.find((item) => {
        const props = item.userData.feature as Record<string, any>;
        return featureId ? props.feature_id === featureId : props.height_source === "CMAB";
      });
      return mesh ? propertyText(mesh.userData.feature as Record<string, any>) : "";
    },
    buildingScreenPoints() {
      camera.updateMatrixWorld();
      return hitMeshes
        .map((mesh) => {
          mesh.geometry.computeBoundingBox();
          const world = mesh.geometry.boundingBox!.getCenter(new THREE.Vector3());
          world.applyMatrix4(mesh.matrixWorld);
          world.project(camera);
          return {
            x: ((world.x + 1) / 2) * canvas.clientWidth,
            y: ((1 - world.y) / 2) * canvas.clientHeight,
            z: world.z,
          };
        })
        .filter((point) => point.z > -1 && point.z < 1 && point.x > 5 && point.x < canvas.clientWidth - 5 && point.y > 5 && point.y < canvas.clientHeight - 5);
    },
  };
  animate();
}
boot().catch((error) => {
  console.error(error);
  document.getElementById("properties")!.textContent = `加载失败: ${String(error)}`;
});
