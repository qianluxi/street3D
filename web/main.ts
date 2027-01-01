import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { hasBaiduKey, mountBaiduMap } from "./map/BaiduMapAdapter";
import { createFacadeWallMaterial, getFacadeTemplate } from "./render/FacadeTemplates";
import {
  analyzeFacadeOrientations,
  facadeWorldHandedness,
  type FacadeSegment,
} from "./render/FacadeOrientationAnalyzer";
import { BuildingBatchBuilder, type BuildingRenderBatch } from "./render/FacadeBatching";
import { createFacadeWallGeometry, type FacadeOpening } from "./render/FacadeWallBuilder";
import { auditFacadeWallWinding, auditSyntheticFacadeOrientation } from "./render/FacadeGeometryAudit";
import { createAcUnitGeometry, createAcUnitMaterial } from "./render/BuildingDetails";
import { createOutdoorEnvironmentTexture } from "./render/OutdoorEnvironment";
import { createIllustrativeStreetLandscape } from "./render/IllustrativeLandscape";
import { createStreetPostProcessor } from "./render/StreetPostProcessor";
import { createLocalWetnessOverlay, createWetStreetSurfaceMaterials } from "./render/StreetSurfaceMaterials";
import {
  emptyFacadeEvidenceState,
  findFacadeEvidence,
  isFacadeEvidenceUsable,
  loadFacadeEvidence,
  loadFacadeEvidenceDocument,
  type FacadeEvidenceManifest,
  type FacadeEvidenceRecord,
  type FacadeEvidenceState,
} from "./render/FacadeEvidenceLoader";
import {
  auditFacadeEvidenceProjection,
  createFacadeEvidencePanelGeometry,
  type FacadeEvidenceAlignment,
} from "./render/FacadeTextureProjector";
import {
  createWindowFrameGeometry,
  createWindowFrameMaterial,
  createWindowGlassMaterial,
  createWindowRevealGeometry,
  createWindowRevealMaterial,
} from "./render/WindowAssembly";

type LocalGeometry = { type: "Point" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon"; coordinates: any };
type SceneFeature = { id: string; properties: Record<string, any>; geometry: LocalGeometry };
type ScenePayload = {
  layers: Record<string, SceneFeature[]>;
  report: Record<string, any>;
  aoi_version_id?: string;
};
type RenderProfile = "data" | "street";
type DetailLevel = "minimal" | "low_detail" | "generic" | "floors_known" | "full";
type BuildingCategory = "residential" | "commercial" | "public" | "generic";
type BuildingPart = {
  featureId: string;
  props: Record<string, any>;
  mesh: THREE.Mesh;
  rings: number[][][];
  height: number;
  detailLevel: DetailLevel;
  category: BuildingCategory;
  streetMaterials: [THREE.Material, THREE.Material];
  dataMaterials: [THREE.Material, THREE.Material];
  primaryFacade?: FacadeSegment;
  trueWallOpenings: boolean;
  partIndex: number;
};
type BuildingRecord = {
  featureId: string;
  props: Record<string, any>;
  parts: BuildingPart[];
  outline?: THREE.LineSegments;
};

const canvas = document.getElementById("view") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.info.autoReset = false;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor("#cbdadf");
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const streetPostProcessor = createStreetPostProcessor(renderer);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog("#cbdadf", 1100, 3600);
const camera = new THREE.PerspectiveCamera(48, 1, 0.15, 6000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;
scene.add(new THREE.HemisphereLight("#f7f4e8", "#52655e", 1.75));
const sun = new THREE.DirectionalLight("#fff3d9", 2.7);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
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
const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = createOutdoorEnvironmentTexture(pmremGenerator);
scene.environmentIntensity = 0.72;
pmremGenerator.dispose();

const groundDataMaterial = new THREE.MeshStandardMaterial({ color: "#becbc0", roughness: 0.97, metalness: 0.0 });
const wetStreetSurfaces = createWetStreetSurfaceMaterials(renderer.capabilities.getMaxAnisotropy());
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(5000, 5000).rotateX(-Math.PI / 2),
  groundDataMaterial,
);
ground.position.y = -0.05;
ground.receiveShadow = true;
scene.add(ground);

const groups: Record<string, THREE.Group> = {};
for (const name of [
  "buildings",
  "building_batches",
  "roads",
  "green_areas",
  "trees",
  "tree_rows",
  "route_centerline",
  "illustrative_landscape",
  "wet_ground_overlay",
  "aoi",
  "review_candidates",
  "visual_detail",
  "local_alignment_preview",
]) {
  groups[name] = new THREE.Group();
  groups[name].name = name;
  scene.add(groups[name]);
}
const buildingBatchBuilder = new BuildingBatchBuilder();
let buildingBatches: BuildingRenderBatch[] = [];
let fineFacadeDetails: THREE.Group | undefined;
let coarseFacadeDetails: THREE.Group | undefined;
type FineDetailChunk = {
  key: string;
  group: THREE.Group;
  min: THREE.Vector3;
  max: THREE.Vector3;
};
let fineDetailChunks: FineDetailChunk[] = [];
const FINE_DETAIL_CHUNK_SIZE_M = 80;
const FINE_DETAIL_VISIBLE_DISTANCE_M = 115;
const COARSE_DETAIL_VISIBLE_DISTANCE_M = 500;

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
const streetPalettes: Record<BuildingCategory | "unknown" | "lowDetail", Array<{ wall: THREE.MeshStandardMaterial; roof: THREE.MeshStandardMaterial }>> = {
  residential: [
    facadePair("#d8cbb8", "#746d64"),
    facadePair("#d4c7b6", "#6f6960"),
    facadePair("#cfc4b1", "#797268"),
  ],
  commercial: [
    facadePair("#9caab1", "#4f5a5e"),
    facadePair("#a8b2b4", "#50595b"),
    facadePair("#8f9fa7", "#475156"),
  ],
  public: [
    facadePair("#cdbb9f", "#776a59"),
    facadePair("#c8b598", "#716555"),
    facadePair("#d2bea4", "#7a6d5c"),
  ],
  generic: [
    facadePair("#c3c4bb", "#6d706b"),
    facadePair("#babdb5", "#696c67"),
    facadePair("#c8c8be", "#72746f"),
  ],
  unknown: [facadePair("#9da09b", "#757a76")],
  lowDetail: [facadePair("#b4b1a8", "#797770")],
};
const buildingRecords = new Map<string, BuildingRecord>();
const renderDiagnostics = {
  profile: "data" as RenderProfile,
  shadows: true,
  shadowType: 2,
  toneMapping: 0,
  facadeMaterial: "MeshStandardMaterial",
  skyShader: true,
  clusteredTreeCanopy: true,
  visualDetailVisible: false,
  windowInstances: 0,
  windowFrameInstances: 0,
  windowRevealInstances: 0,
  windowGlassVariants: 3,
  windowGlassVariantCounts: [] as number[],
  windowSillInstances: 0,
  windowLintelInstances: 0,
  windowMullionInstances: 0,
  balconyInstances: 0,
  balconyRailInstances: 0,
  balconySideInstances: 0,
  balconyDoorInstances: 0,
  parapetInstances: 0,
  parapetCopingInstances: 0,
  rooftopEquipmentInstances: 0,
  basePanelInstances: 0,
  entranceInstances: 0,
  entranceCanopyInstances: 0,
  entranceStepInstances: 0,
  storefrontInstances: 0,
  acUnitInstances: 0,
  stringCourseInstances: 0,
  stairCoreInstances: 0,
  sunshadeInstances: 0,
  unknownOutlineInstances: 0,
  primaryStreetFacades: 0,
  entranceStreetFacing: 0,
  windowFrameGeometry: "solid_bars",
  wallOpeningMode: "applied_reveal",
  trueWallOpenings: 0,
  trueWallOpeningFacades: 0,
  trueWallOpeningParts: 0,
  facadeHandednessViolations: 0,
  wallTriangleWindingViolations: 0,
  wallTriangleDegenerate: 0,
  facadeWallTriangles: 0,
  frontRoadOutsideCount: 0,
  frontRoadNotOutsideCount: 0,
  buildingRenderMode: "per_building",
  buildingBatchMeshes: 0,
  facadeTemplateKinds: 0,
  facadeTemplateCounts: {} as Record<string, number>,
  lodLevel: "mid" as "near" | "mid" | "far",
  cameraTargetDistance: 0,
  cameraBoundsDistance: 0,
  fineDetailVisible: false,
  coarseDetailVisible: false,
  lodMode: "spatial_chunk_tri_tier",
  activeFineChunks: 0,
  totalFineChunks: 0,
  fineChunkSizeM: FINE_DETAIL_CHUNK_SIZE_M,
  pickProxyMode: "footprint_extrusion_layer1",
  facadePlacementViolations: 0,
  facadeEvidenceStatus: "empty",
  facadeEvidenceLoaded: 0,
  facadeEvidenceAppliedFacades: 0,
  facadeEvidenceSegmentsAnalyzed: 0,
  facadeEvidenceDetailedFallbackFacades: 0,
  facadeEvidenceTotalFacades: 0,
  facadeEvidenceFallbackFacades: 0,
  facadeEvidenceImportedImages: 0,
  facadeEvidenceGradeCounts: { A: 0, B: 0, C: 0, D: 0 } as Record<string, number>,
  facadeEvidenceCoverageRatio: 0,
  facadeEvidenceSurveyConclusion: "not_run",
  environmentType: "outdoor_procedural_sky",
  routeStyle: "data_ribbon",
  streetRouteWidthM: 0.28,
  illustrativeLandscapeVisible: false,
  illustrativeTreeInstances: 0,
  illustrativeTreeForms: 0,
  illustrativeTreeFormCounts: [] as number[],
  illustrativeShrubInstances: 0,
  illustrativeVergeSegments: 0,
  streetSurfaceMode: "data_flat",
  wetOverlayVisible: false,
  wetOverlayPuddles: 0,
  wetOverlayDampPatches: 0,
  wetOverlayWidthM: 0,
  wetOverlayHeightM: 0,
  wetOverlayCanvasWidth: 0,
  wetOverlayCanvasHeight: 0,
  postFxActive: false,
  postFxMode: "forward",
  postFxPipeline: "linear_hdr_msaa4_single_pass",
  postFxPassCalls: 0,
  unknownPreviewPolicy: "data_default_on_street_default_off",
  environmentReflections: true,
  fps: 0,
  drawCalls: 0,
  triangles: 0,
  geometries: 0,
  textures: 0,
  unknownPreviewVisible: true,
  detailCounts: {} as Record<DetailLevel, number>,
};
let renderProfile: RenderProfile = "data";
let dataUnknownPreview = true;
let streetUnknownPreview = false;
let routeDataMesh: THREE.Mesh | undefined;
let routeStreetMesh: THREE.Mesh | undefined;
let illustrativeLandscapeVisible = true;
let roadSurfaceMesh: THREE.Mesh | undefined;
let roadDataMaterial: THREE.Material | undefined;
let roadStreetMaterial: THREE.Material | undefined;
let streetPostFxEnabled = true;
let facadeEvidenceState: FacadeEvidenceState = emptyFacadeEvidenceState();
let localAlignmentPreviewMesh: THREE.Mesh | null = null;
let localAlignmentPreviewActive = false;
const localAlignmentTextureCache = new Map<string, THREE.Texture>();
const hitMeshes: THREE.Mesh[] = [];
const unknownOutlineMaterial = new THREE.LineDashedMaterial({
  color: "#c98b2e",
  dashSize: 1.25,
  gapSize: 0.7,
  transparent: true,
  opacity: 0.95,
});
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

function visualHash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function buildingCategory(props: Record<string, any>): BuildingCategory {
  const type = String(props.building_type ?? "yes").toLowerCase();
  if (/^(residential|apartments|house|detached|dormitory|terrace|bungalow|hut)$/.test(type)) return "residential";
  if (/^(commercial|retail|office|supermarket|kiosk|hotel|industrial|warehouse)$/.test(type)) return "commercial";
  if (/^(school|university|college|kindergarten|hospital|civic|public|government|library|museum|train_station|sports_hall)$/.test(type)) return "public";
  return "generic";
}

function buildingDetailLevel(props: Record<string, any>): DetailLevel {
  if (props.height_source === "unknown") return "minimal";
  if (props.geometry_is_approximate || props.is_supplemental) return "low_detail";
  if (props.height_source === "authorized_source" || props.height_source === "source_height") {
    return Number(props.floors_above_ground) > 0 ? "full" : "generic";
  }
  if (props.height_source === "estimated_from_floors" && Number(props.floors_above_ground) > 0) return "floors_known";
  return "generic";
}

function streetMaterialsFor(category: BuildingCategory, detailLevel: DetailLevel, featureId: string) {
  if (detailLevel === "minimal") return streetPalettes.unknown[0];
  if (detailLevel === "low_detail") return streetPalettes.lowDetail[0];
  const palette = streetPalettes[category];
  return palette[visualHash(featureId) % palette.length];
}

function visualFloorMetrics(props: Record<string, any>, height: number, detailLevel: DetailLevel) {
  const recorded = Number(props.floors_above_ground);
  const hasRecordedFloors = Number.isFinite(recorded) && recorded > 0;
  const floors = detailLevel === "minimal" || detailLevel === "low_detail"
    ? 1
    : hasRecordedFloors
      ? Math.max(1, Math.round(recorded))
      : Math.max(1, Math.min(12, Math.round(height / 3.15)));
  return {
    floors,
    floorHeight: Math.max(2.6, height / floors),
    hasRecordedFloors,
  };
}

function addBuildings(features: SceneFeature[]): void {
  for (const feature of features) {
    const props = feature.properties;
    const featureId = String(props.feature_id);
    const height = Number(props.display_height_m || 9);
    const materialSet = buildingMaterials[(props.height_source as keyof typeof buildingMaterials) || "unknown"] ?? buildingMaterials.unknown;
    const category = buildingCategory(props);
    const detailLevel = buildingDetailLevel(props);
    let streetPair = streetMaterialsFor(category, detailLevel, featureId);
    if (detailLevel !== "minimal" && detailLevel !== "low_detail") {
      const floorMetrics = visualFloorMetrics(props, height, detailLevel);
      const variant = visualHash(featureId) % 3;
      const facadeWall = createFacadeWallMaterial(
        category,
        variant,
        floorMetrics.floorHeight,
        renderer.capabilities.getMaxAnisotropy(),
      );
      streetPair = { roof: streetPair.roof, wall: facadeWall };
    }
    const record: BuildingRecord = { featureId, props, parts: [] };
    for (const [partIndex, rings] of polygonParts(feature.geometry).entries()) {
      const shape = shapeFromRings(rings);
      if (!shape) continue;
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, steps: 1 });
      geometry.rotateX(-Math.PI / 2);
      const facadeUv = geometry.getAttribute("uv");
      if (facadeUv) geometry.setAttribute("uv1", facadeUv.clone());
      const mesh = new THREE.Mesh(geometry, [materialSet.roof, materialSet.wall]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.feature = props;
      mesh.userData.renderProfileMaterial = "data";
      groups.buildings.add(mesh);
      hitMeshes.push(mesh);
      bounds.expandByObject(mesh);
      const trueWallOpenings = detailLevel !== "minimal" && detailLevel !== "low_detail" && rings.length === 1;
      record.parts.push({
        featureId,
        props,
        mesh,
        rings,
        height,
        detailLevel,
        category,
        dataMaterials: [materialSet.roof, materialSet.wall],
        streetMaterials: [streetPair.roof, streetPair.wall],
        trueWallOpenings,
        partIndex,
      });
      buildingBatchBuilder.addPart(
        geometry,
        [materialSet.roof, materialSet.wall],
        [streetPair.roof, streetPair.wall],
        props.height_source === "unknown",
        !trueWallOpenings,
      );
      if (detailLevel === "minimal") {
        const edges = new THREE.EdgesGeometry(geometry, 32);
        const outline = new THREE.LineSegments(edges, unknownOutlineMaterial);
        outline.computeLineDistances();
        outline.renderOrder = 12;
        outline.userData.visualOnly = true;
        outline.userData.buildingFeatureId = featureId;
        record.outline = outline;
        groups.visual_detail.add(outline);
      }
    }
    buildingRecords.set(featureId, record);
    renderDiagnostics.detailCounts[detailLevel] = (renderDiagnostics.detailCounts[detailLevel] ?? 0) + 1;
  }
}

function finalizeBuildingBatches(): void {
  buildingBatches = buildingBatchBuilder.build(groups.building_batches);
  // Source meshes stay available for exact raycasting on layer 1 but cost no draw calls.
  for (const mesh of hitMeshes) mesh.layers.set(1);
  renderDiagnostics.buildingRenderMode = "batched";
  renderDiagnostics.buildingBatchMeshes = buildingBatches.length;
}

function lineParts(geometry: LocalGeometry): number[][][] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

function addRibbons(
  features: SceneFeature[],
  group: THREE.Group,
  defaultWidth: number,
  fixedColor?: string,
): THREE.Mesh | undefined {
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
        geom.setAttribute(
          "uv",
          new THREE.Float32BufferAttribute(pts.flatMap(([east, north]) => [east / 8, north / 8]), 2),
        );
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
      return mesh;
    }
  }
  return undefined;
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

function collectRoadCenterlines(): [number, number][][] {
  const roads: [number, number][][] = [];
  for (const layerName of ["roads", "route_centerline"]) {
    for (const feature of sceneData.layers[layerName] ?? []) {
      for (const line of lineParts(feature.geometry)) {
        if (line.length >= 2) roads.push(line.map(([east, north]) => [Number(east), Number(north)]));
      }
    }
  }
  return roads;
}

function addProceduralVisualDetails(): void {
  groups.visual_detail.userData = {
    visualOnly: true,
    visualOrigin: "procedural_street_profile",
    modifiesAuthoritativeData: false,
  };
  const roadCenterlines = collectRoadCenterlines();
  const coarseDetailGroup = new THREE.Group();
  coarseDetailGroup.name = "visual_detail_coarse";
  const fineDetailGroup = new THREE.Group();
  fineDetailGroup.name = "visual_detail_fine";
  groups.visual_detail.add(coarseDetailGroup, fineDetailGroup);
  coarseFacadeDetails = coarseDetailGroup;
  fineFacadeDetails = fineDetailGroup;
  fineDetailChunks = [];
  const windowMatrices: THREE.Matrix4[] = [];
  const windowVariantMatrices: [THREE.Matrix4[], THREE.Matrix4[], THREE.Matrix4[]] = [[], [], []];
  const frameMatrices: THREE.Matrix4[] = [];
  const revealMatrices: THREE.Matrix4[] = [];
  const sillMatrices: THREE.Matrix4[] = [];
  const lintelMatrices: THREE.Matrix4[] = [];
  const mullionMatrices: THREE.Matrix4[] = [];
  const balconyMatrices: THREE.Matrix4[] = [];
  const balconyRailMatrices: THREE.Matrix4[] = [];
  const balconySideMatrices: THREE.Matrix4[] = [];
  const parapetMatrices: THREE.Matrix4[] = [];
  const parapetCopingMatrices: THREE.Matrix4[] = [];
  const equipmentMatrices: THREE.Matrix4[] = [];
  const basePanelMatrices: THREE.Matrix4[] = [];
  const entranceMatrices: THREE.Matrix4[] = [];
  const canopyMatrices: THREE.Matrix4[] = [];
  const entranceStepMatrices: THREE.Matrix4[] = [];
  const storefrontMatrices: THREE.Matrix4[] = [];
  const acUnitMatrices: THREE.Matrix4[] = [];
  const stringCourseMatrices: THREE.Matrix4[] = [];
  const stairCoreMatrices: THREE.Matrix4[] = [];
  const sunshadeMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const basis = new THREE.Matrix4();
  const maxWindows = 5500;
  const maxBalconies = 1200;
  const maxAcUnits = 700;

  const pushMatrix = (
    target: THREE.Matrix4[],
    east: number,
    north: number,
    y: number,
    width: number,
    height: number,
    depth: number,
    quaternion?: THREE.Quaternion,
  ): void => {
    dummy.position.set(east, y, -north);
    dummy.rotation.set(0, 0, 0);
    if (quaternion) dummy.quaternion.copy(quaternion);
    dummy.scale.set(width, height, depth);
    dummy.updateMatrix();
    target.push(dummy.matrix.clone());
  };
  const addTrueFacadeWall = (
    part: BuildingPart,
    facade: FacadeSegment,
    edgeLength: number,
    openings: FacadeOpening[],
  ): void => {
    const wallGeometry = createFacadeWallGeometry(
      facade.start,
      facade.tangent,
      facade.outward,
      edgeLength,
      part.height,
      openings,
    );
    const audit = auditFacadeWallWinding(wallGeometry);
    renderDiagnostics.facadeWallTriangles += audit.triangles;
    renderDiagnostics.wallTriangleWindingViolations += audit.misoriented;
    renderDiagnostics.wallTriangleDegenerate += audit.degenerate;
    buildingBatchBuilder.addGeometry(
      "street",
      "wall",
      part.streetMaterials[1],
      wallGeometry,
      false,
    );
  };

  for (const record of buildingRecords.values()) {
    for (const part of record.parts) {
      const outer = part.rings[0];
      if (!outer || outer.length < 4) continue;
      const facades = analyzeFacadeOrientations(outer, roadCenterlines);
      const primaryFacade = facades.find((facade) => facade.role === "front");
      if (primaryFacade) part.primaryFacade = primaryFacade;
      if (part.detailLevel === "minimal" || part.detailLevel === "low_detail") continue;
      if (primaryFacade) renderDiagnostics.primaryStreetFacades += 1;
      if (primaryFacade?.roadOnOutwardSide) renderDiagnostics.frontRoadOutsideCount += 1;
      else if (primaryFacade) renderDiagnostics.frontRoadNotOutsideCount += 1;
      for (const facade of facades) {
        if (facadeWorldHandedness(facade) <= 0.999) renderDiagnostics.facadeHandednessViolations += 1;
      }
      const props = part.props;
      const template = getFacadeTemplate(part.category, visualHash(part.featureId) % 3);
      renderDiagnostics.facadeTemplateCounts[template.name] = (renderDiagnostics.facadeTemplateCounts[template.name] ?? 0) + 1;
      const trueOpenings = part.trueWallOpenings;
      if (trueOpenings) {
        renderDiagnostics.trueWallOpeningParts += 1;
        renderDiagnostics.wallOpeningMode = "cutout_grid";
      }
      const glassOffset = trueOpenings ? -0.092 : 0.027;
      const revealOffset = trueOpenings ? -0.045 : 0.073;
      const frameOffset = trueOpenings ? -0.02 : 0.126;
      const mullionOffset = trueOpenings ? -0.045 : 0.145;
      const trimOffset = trueOpenings ? 0.055 : 0.13;
      const acOffset = trueOpenings ? 0.16 : 0.24;
      const { floors, floorHeight, hasRecordedFloors } = visualFloorMetrics(props, part.height, part.detailLevel);
      const hasBase = part.height >= 5.5;
      const baseHeight = hasBase ? Math.min(3.6, Math.max(2.7, part.height * 0.34)) : 0;
      for (const facade of facades) {
        const start = facade.start;
        const tx = facade.tangent[0];
        const ty = facade.tangent[1];
        const nx = facade.outward[0];
        const ny = facade.outward[1];
        const edgeLength = facade.length;
        renderDiagnostics.facadeEvidenceSegmentsAnalyzed += 1;
        const evidenceFacade = findFacadeEvidence(
          facadeEvidenceState,
          part.featureId,
          part.partIndex,
          facade,
        );
        if (evidenceFacade) {
          // Real rectified evidence always wins: skip procedural windows, reveals, frames,
          // entrances, balconies, AC, string courses and stair-core overlays on this facade.
          const evidenceGeometry = createFacadeEvidencePanelGeometry(
            start,
            facade.tangent,
            facade.outward,
            edgeLength,
            part.height,
            evidenceFacade.record.alignment,
            evidenceFacade.record.output_size[0] / Math.max(1, evidenceFacade.record.output_size[1]),
          );
          buildingBatchBuilder.addGeometry(
            "street",
            "wall",
            evidenceFacade.material,
            evidenceGeometry,
            false,
          );
          renderDiagnostics.facadeEvidenceAppliedFacades += 1;
          continue;
        }
        if (edgeLength < 1.8) {
          if (trueOpenings) {
            addTrueFacadeWall(part, facade, edgeLength, []);
          }
          continue;
        }
        const facadeOpenings: FacadeOpening[] = [];
        const isFront = facade.role === "front";
        const isRear = facade.role === "rear";
        const baySpacing = template.baySpacing * (isFront ? 1 : isRear ? 1.12 : 1.3);
        const tangent3 = new THREE.Vector3(tx, 0, -ty);
        const normal3 = new THREE.Vector3(nx, 0, -ny);
        basis.makeBasis(tangent3, yAxis, normal3);
        const facadeQuaternion = new THREE.Quaternion().setFromRotationMatrix(basis);
        const bays = Math.max(1, Math.floor(edgeLength / baySpacing));
        const spacing = edgeLength / bays;
        const entranceRatio = 0.43 + (visualHash(part.featureId) % 15) * 0.01;
        const entranceAlong = edgeLength * entranceRatio;
        const coreBayIndex = isFront && template.stairCore && part.category === "residential" && bays >= 3
          ? Math.min(bays - 1, Math.max(0, Math.floor(entranceAlong / spacing)))
          : -1;
        if (coreBayIndex >= 0 && hasBase) {
          const coreAlong = (coreBayIndex + 0.5) * spacing;
          pushMatrix(
            stairCoreMatrices,
            start[0] + tx * coreAlong + nx * 0.085,
            start[1] + ty * coreAlong + ny * 0.085,
            (part.height + baseHeight) / 2,
            Math.min(1.85, spacing * 0.62),
            part.height - baseHeight,
            0.17,
            facadeQuaternion,
          );
        }
        if (hasBase && floors >= 2 && template.stringCourses) {
          for (let bandFloor = 1; bandFloor < floors; bandFloor++) {
            const bandY = floorHeight * bandFloor;
            if (bandY <= baseHeight + 0.4 || bandY >= part.height - 0.25) continue;
            pushMatrix(
              stringCourseMatrices,
              start[0] + tx * (edgeLength * 0.5) + nx * 0.075,
              start[1] + ty * (edgeLength * 0.5) + ny * 0.075,
              bandY,
              edgeLength + 0.02,
              0.09,
              0.15,
              facadeQuaternion,
            );
          }
        }
        const windowWidth = spacing * template.windowWidthRatio;
        const windowHeight = Math.min(
          template.maxWindowHeight,
          Math.max(0.75, floorHeight * template.windowHeightRatio),
        );
        const startFloor = hasBase ? 1 : 0;
        const balconyBayIndices = new Set<number>();
        if (
          hasRecordedFloors
          && (part.detailLevel === "floors_known" || part.detailLevel === "full")
          && part.category === "residential"
          && floors >= 2
          && edgeLength >= 5.5
          && (isFront || isRear)
        ) {
          for (let bay = 0; bay < bays; bay++) {
            if (bay === coreBayIndex) continue;
            if ((bay + facade.index) % 3 === 0) balconyBayIndices.add(bay);
          }
          if (!balconyBayIndices.size) {
            const fallback = coreBayIndex === 0 ? Math.min(1, bays - 1) : 0;
            if (fallback >= 0 && fallback !== coreBayIndex) balconyBayIndices.add(fallback);
          }
        }
        for (let floor = startFloor; floor < floors && windowMatrices.length < maxWindows; floor++) {
          for (let bay = 0; bay < bays && windowMatrices.length < maxWindows; bay++) {
            if (bay === coreBayIndex) continue;
            if (
              !isFront
              && part.category !== "commercial"
              && part.category !== "public"
              && (bay + facade.index + (isRear ? 1 : 0)) % (isRear ? 4 : 3) === 0
            ) continue;
            const along = (bay + 0.5) * spacing;
            const balconyDoor = balconyBayIndices.has(bay) && floor >= 1;
            if (balconyDoor) renderDiagnostics.balconyDoorInstances += 1;
            const bayWindowHeight = balconyDoor
              ? Math.max(windowHeight, Math.min(2.15, floorHeight * 0.78))
              : windowHeight;
            const centerY = balconyDoor
              ? floorHeight * floor + 0.05 + bayWindowHeight * 0.5
              : floorHeight * (floor + 0.5);
            const glassWidth = windowWidth * 0.82;
            const glassHeight = bayWindowHeight * 0.82;
            const opening: FacadeOpening = {
              start: along - windowWidth * 0.5,
              end: along + windowWidth * 0.5,
              bottom: centerY - bayWindowHeight * 0.5,
              top: centerY + bayWindowHeight * 0.5,
            };
            facadeOpenings.push(opening);
            if (
              opening.start < -1e-6
              || opening.end > edgeLength + 1e-6
              || opening.bottom < -1e-6
              || opening.top > part.height + 1e-6
            ) {
              renderDiagnostics.facadePlacementViolations += 1;
            }
            pushMatrix(
              windowMatrices,
              start[0] + tx * along + nx * glassOffset,
              start[1] + ty * along + ny * glassOffset,
              centerY,
              glassWidth,
              glassHeight,
              0.02,
              facadeQuaternion,
            );
            const variantSeed = visualHash(`${part.featureId}:${facade.index}:${floor}:${bay}:${windowMatrices.length}`) % 10;
            const windowGlassVariant: 0 | 1 | 2 = variantSeed < 5 ? 0 : variantSeed < 8 ? 1 : 2;
            windowVariantMatrices[windowGlassVariant].push(windowMatrices[windowMatrices.length - 1]);
            pushMatrix(
              revealMatrices,
              start[0] + tx * along + nx * revealOffset,
              start[1] + ty * along + ny * revealOffset,
              centerY,
              windowWidth,
              bayWindowHeight,
              1,
              facadeQuaternion,
            );
            pushMatrix(
              frameMatrices,
              start[0] + tx * along + nx * frameOffset,
              start[1] + ty * along + ny * frameOffset,
              centerY,
              windowWidth,
              bayWindowHeight,
              1,
              facadeQuaternion,
            );
            pushMatrix(
              sillMatrices,
              start[0] + tx * along + nx * trimOffset,
              start[1] + ty * along + ny * trimOffset,
              centerY - bayWindowHeight * 0.5 - 0.055,
              windowWidth + 0.18,
              0.075,
              0.16,
              facadeQuaternion,
            );
            pushMatrix(
              lintelMatrices,
              start[0] + tx * along + nx * trimOffset,
              start[1] + ty * along + ny * trimOffset,
              centerY + bayWindowHeight * 0.5 + 0.055,
              windowWidth + 0.18,
              0.075,
              0.16,
              facadeQuaternion,
            );
            if (windowWidth > template.minMullionWidth) {
              pushMatrix(
                mullionMatrices,
                start[0] + tx * along + nx * mullionOffset,
                start[1] + ty * along + ny * mullionOffset,
                centerY,
                0.05,
                bayWindowHeight * 0.74,
                0.05,
                facadeQuaternion,
              );
            }
            if (template.sunshades) {
              pushMatrix(
                sunshadeMatrices,
                start[0] + tx * along + nx * 0.26,
                start[1] + ty * along + ny * 0.26,
                centerY + bayWindowHeight * 0.5 + 0.17,
                spacing * 0.72,
                0.065,
                0.5,
                facadeQuaternion,
              );
            }
            if (
              part.category === "residential"
              && acUnitMatrices.length < maxAcUnits
              && visualHash(`${part.featureId}:${facade.index}:${floor}:${bay}`) % (isFront ? 23 : isRear ? 11 : 14) === 0
            ) {
              const acAlong = along + spacing * 0.31;
              pushMatrix(
                acUnitMatrices,
                start[0] + tx * acAlong + nx * acOffset,
                start[1] + ty * acAlong + ny * acOffset,
                centerY - bayWindowHeight * 0.18,
                0.84,
                0.52,
                0.31,
                facadeQuaternion,
              );
            }
          }
        }
        if (trueOpenings) {
          addTrueFacadeWall(part, facade, edgeLength, facadeOpenings);
          if (facadeOpenings.length) {
            renderDiagnostics.trueWallOpeningFacades += 1;
            renderDiagnostics.trueWallOpenings += facadeOpenings.length;
          }
        }
        if (hasBase) {
          const midEast = start[0] + tx * (edgeLength * 0.5) + nx * 0.075;
          const midNorth = start[1] + ty * (edgeLength * 0.5) + ny * 0.075;
          pushMatrix(basePanelMatrices, midEast, midNorth, baseHeight / 2, edgeLength + 0.04, baseHeight, 0.16, facadeQuaternion);
          if (isFront && primaryFacade === facade && edgeLength >= 4.2) {
            renderDiagnostics.entranceStreetFacing += 1;
            if (part.category === "commercial" || part.category === "public") {
              const shopBays = Math.max(1, Math.floor((edgeLength - 1.2) / 2.8));
              const shopSpacing = (edgeLength - 1.2) / shopBays;
              for (let bay = 0; bay < shopBays; bay++) {
                const along = 0.6 + (bay + 0.5) * shopSpacing;
                pushMatrix(
                  storefrontMatrices,
                  start[0] + tx * along + nx * 0.17,
                  start[1] + ty * along + ny * 0.17,
                  1.45,
                  shopSpacing * 0.8,
                  2.42,
                  0.085,
                  facadeQuaternion,
                );
              }
              pushMatrix(
                canopyMatrices,
                start[0] + tx * (edgeLength * 0.5) + nx * 0.46,
                start[1] + ty * (edgeLength * 0.5) + ny * 0.46,
                2.82,
                Math.min(3.4, edgeLength * 0.62),
                0.16,
                0.98,
                facadeQuaternion,
              );
            } else {
              const along = entranceAlong;
              pushMatrix(
                entranceMatrices,
                start[0] + tx * along + nx * 0.16,
                start[1] + ty * along + ny * 0.16,
                1.2,
                1.65,
                2.4,
                0.17,
                facadeQuaternion,
              );
              pushMatrix(
                canopyMatrices,
                start[0] + tx * along + nx * 0.46,
                start[1] + ty * along + ny * 0.46,
                2.62,
                2.35,
                0.15,
                0.92,
                facadeQuaternion,
              );
              pushMatrix(
                entranceStepMatrices,
                start[0] + tx * along + nx * 0.36,
                start[1] + ty * along + ny * 0.36,
                0.075,
                2.25,
                0.15,
                0.86,
                facadeQuaternion,
              );
            }
          }
        }
        if (balconyBayIndices.size) {
          for (let floor = 1; floor < floors && balconyMatrices.length < maxBalconies; floor++) {
            for (const bay of balconyBayIndices) {
              if (balconyMatrices.length >= maxBalconies) break;
              const along = (bay + 0.5) * spacing;
              const balconyWidth = Math.min(2.0, spacing * 0.72);
              const balconyDepth = 0.84;
              const slabY = floorHeight * floor + 0.12;
              pushMatrix(
                balconyMatrices,
                start[0] + tx * along + nx * balconyDepth * 0.5,
                start[1] + ty * along + ny * balconyDepth * 0.5,
                slabY,
                balconyWidth,
                0.13,
                balconyDepth,
                facadeQuaternion,
              );
              pushMatrix(
                balconyRailMatrices,
                start[0] + tx * along + nx * balconyDepth,
                start[1] + ty * along + ny * balconyDepth,
                slabY + 0.47,
                balconyWidth - 0.08,
                0.82,
                0.055,
                facadeQuaternion,
              );
              for (const side of [-1, 1]) {
                const sideAlong = along + side * (balconyWidth * 0.5 - 0.045);
                pushMatrix(
                  balconySideMatrices,
                  start[0] + tx * sideAlong + nx * balconyDepth * 0.5,
                  start[1] + ty * sideAlong + ny * balconyDepth * 0.5,
                  slabY + 0.47,
                  0.09,
                  0.82,
                  balconyDepth - 0.06,
                  facadeQuaternion,
                );
              }
            }
          }
        }
        if (edgeLength >= 2.0) {
          const east = start[0] + tx * (edgeLength * 0.5) - nx * 0.06;
          const north = start[1] + ty * (edgeLength * 0.5) - ny * 0.06;
          pushMatrix(parapetMatrices, east, north, part.height + 0.16, edgeLength, 0.34, 0.2, facadeQuaternion);
          pushMatrix(
            parapetCopingMatrices,
            start[0] + tx * (edgeLength * 0.5) - nx * 0.05,
            start[1] + ty * (edgeLength * 0.5) - ny * 0.05,
            part.height + 0.365,
            edgeLength + 0.1,
            0.085,
            0.32,
            facadeQuaternion,
          );
        }
      }
      if (part.detailLevel === "full") {
        const bounds2 = outer.reduce(
          (acc, point) => ({
            minX: Math.min(acc.minX, point[0]),
            maxX: Math.max(acc.maxX, point[0]),
            minY: Math.min(acc.minY, point[1]),
            maxY: Math.max(acc.maxY, point[1]),
          }),
          { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
        );
        const cx = (bounds2.minX + bounds2.maxX) / 2;
        const cy = (bounds2.minY + bounds2.maxY) / 2;
        const equipmentWidth = Math.min(4.2, Math.max(1.6, (bounds2.maxX - bounds2.minX) * 0.24));
        const equipmentDepth = Math.min(3.2, Math.max(1.4, (bounds2.maxY - bounds2.minY) * 0.22));
        const equipmentHeight = Math.min(2.4, Math.max(1.2, part.height * 0.12));
        pushMatrix(
          equipmentMatrices,
          cx + equipmentWidth * 0.25,
          cy - equipmentDepth * 0.18,
          part.height + equipmentHeight / 2,
          equipmentWidth,
          equipmentHeight,
          equipmentDepth,
        );
      }
    }
  }

  const addInstances = (
    name: string,
    matrices: THREE.Matrix4[],
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    castShadow: boolean,
    receiveShadow: boolean,
    lod: "coarse" | "fine" = "coarse",
  ): number => {
    if (!matrices.length) {
      geometry.dispose();
      return 0;
    }
    if (lod === "fine") {
      const buckets = new Map<string, THREE.Matrix4[]>();
      const position = new THREE.Vector3();
      for (const matrix of matrices) {
        position.setFromMatrixPosition(matrix);
        const eastCell = Math.floor(position.x / FINE_DETAIL_CHUNK_SIZE_M);
        const northCell = Math.floor(-position.z / FINE_DETAIL_CHUNK_SIZE_M);
        const key = `${eastCell}:${northCell}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = [];
          buckets.set(key, bucket);
        }
        bucket.push(matrix);
        let chunk = fineDetailChunks.find((item) => item.key === key);
        if (!chunk) {
          const group = new THREE.Group();
          group.name = `visual_detail_fine_chunk_${eastCell}_${northCell}`;
          group.userData.visualOnly = true;
          group.userData.visualOrigin = "procedural_street_profile";
          fineDetailGroup.add(group);
          chunk = {
            key,
            group,
            min: new THREE.Vector3(Infinity, Infinity, Infinity),
            max: new THREE.Vector3(-Infinity, -Infinity, -Infinity),
          };
          fineDetailChunks.push(chunk);
        }
        chunk.min.min(position);
        chunk.max.max(position);
      }
      for (const [key, chunkMatrices] of buckets) {
        const chunk = fineDetailChunks.find((item) => item.key === key)!;
        const mesh = new THREE.InstancedMesh(geometry, material, chunkMatrices.length);
        chunkMatrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        mesh.castShadow = castShadow;
        mesh.receiveShadow = receiveShadow;
        mesh.name = `${name}_chunk_${key.replace(":", "_")}`;
        mesh.userData.visualOnly = true;
        mesh.userData.visualOrigin = "procedural_street_profile";
        mesh.userData.lod = "fine";
        mesh.userData.chunkKey = key;
        chunk.group.add(mesh);
      }
      return matrices.length;
    }
    const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
    matrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    mesh.name = name;
    mesh.userData.visualOnly = true;
    mesh.userData.visualOrigin = "procedural_street_profile";
    mesh.userData.lod = lod;
    coarseDetailGroup.add(mesh);
    return matrices.length;
  };

  const windowGlassMaterials: [
    THREE.MeshPhysicalMaterial,
    THREE.MeshPhysicalMaterial,
    THREE.MeshPhysicalMaterial,
  ] = [createWindowGlassMaterial(0), createWindowGlassMaterial(1), createWindowGlassMaterial(2)];
  renderDiagnostics.windowInstances = 0;
  renderDiagnostics.windowGlassVariantCounts = [];
  windowGlassMaterials.forEach((material, variant) => {
    const count = addInstances(
      `procedural_windows_v${variant}`,
      windowVariantMatrices[variant],
      new THREE.PlaneGeometry(1, 1),
      material,
      false,
      false,
      "coarse",
    );
    renderDiagnostics.windowInstances += count;
    renderDiagnostics.windowGlassVariantCounts[variant] = count;
  });
  const windowGlassMaterial = windowGlassMaterials[0];
  renderDiagnostics.windowRevealInstances = addInstances(
    "procedural_window_reveals",
    revealMatrices,
    createWindowRevealGeometry(),
    createWindowRevealMaterial(),
    false,
    true,
    "fine",
  );
  renderDiagnostics.windowFrameInstances = addInstances(
    "procedural_window_frames",
    frameMatrices,
    createWindowFrameGeometry(),
    createWindowFrameMaterial(),
    false,
    true,
    "fine",
  );
  renderDiagnostics.windowSillInstances = addInstances(
    "procedural_window_sills",
    sillMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#b9b4aa", roughness: 0.91, metalness: 0.0 }),
    false,
    true,
    "fine",
  );
  renderDiagnostics.windowLintelInstances = addInstances(
    "procedural_window_lintels",
    lintelMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#b3aea5", roughness: 0.9, metalness: 0.0 }),
    false,
    true,
    "fine",
  );
  renderDiagnostics.windowMullionInstances = addInstances(
    "procedural_window_mullions",
    mullionMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#3d484c", roughness: 0.48, metalness: 0.34 }),
    false,
    false,
    "fine",
  );
  renderDiagnostics.balconyInstances = addInstances(
    "procedural_balconies",
    balconyMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#c4beb2", roughness: 0.9, metalness: 0.0 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.balconyRailInstances = addInstances(
    "procedural_balcony_rails",
    balconyRailMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({
      color: "#8299a1",
      roughness: 0.34,
      metalness: 0.18,
      transparent: true,
      opacity: 0.72,
      envMapIntensity: 0.9,
    }),
    false,
    true,
    "coarse",
  );
  renderDiagnostics.balconySideInstances = addInstances(
    "procedural_balcony_side_panels",
    balconySideMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#c4beb2", roughness: 0.9, metalness: 0.0 }),
    false,
    true,
    "fine",
  );
  renderDiagnostics.parapetInstances = addInstances(
    "procedural_parapets",
    parapetMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#a8a49a", roughness: 0.92, metalness: 0.0 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.parapetCopingInstances = addInstances(
    "procedural_parapet_copings",
    parapetCopingMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#c4c0b5", roughness: 0.86, metalness: 0.0 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.rooftopEquipmentInstances = addInstances(
    "procedural_rooftop_equipment",
    equipmentMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#767d7b", roughness: 0.86, metalness: 0.05 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.basePanelInstances = addInstances(
    "procedural_ground_floor_base",
    basePanelMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#76736b", roughness: 0.9, metalness: 0.015 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.storefrontInstances = addInstances(
    "procedural_storefront_glazing",
    storefrontMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    windowGlassMaterial,
    false,
    true,
    "coarse",
  );
  renderDiagnostics.entranceInstances = addInstances(
    "procedural_residential_entrances",
    entranceMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#3c4b4d", roughness: 0.42, metalness: 0.22, envMapIntensity: 0.8 }),
    false,
    true,
    "coarse",
  );
  renderDiagnostics.entranceCanopyInstances = addInstances(
    "procedural_entrance_canopies",
    canopyMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#687478", roughness: 0.5, metalness: 0.24 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.entranceStepInstances = addInstances(
    "procedural_entrance_steps",
    entranceStepMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#9b988f", roughness: 0.92, metalness: 0.0 }),
    false,
    true,
    "coarse",
  );
  renderDiagnostics.acUnitInstances = addInstances(
    "procedural_residential_ac_units",
    acUnitMatrices,
    createAcUnitGeometry(),
    createAcUnitMaterial(),
    true,
    true,
    "fine",
  );
  renderDiagnostics.stringCourseInstances = addInstances(
    "procedural_floor_string_courses",
    stringCourseMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#b3aea3", roughness: 0.9, metalness: 0.0 }),
    true,
    true,
    "fine",
  );
  renderDiagnostics.stairCoreInstances = addInstances(
    "procedural_stair_elevator_cores",
    stairCoreMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#b7ae9e", roughness: 0.88, metalness: 0.0 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.sunshadeInstances = addInstances(
    "procedural_public_sunshades",
    sunshadeMatrices,
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#9ea7a5", roughness: 0.58, metalness: 0.25 }),
    true,
    true,
    "coarse",
  );
  renderDiagnostics.facadeTemplateKinds = Object.keys(renderDiagnostics.facadeTemplateCounts).length;
  renderDiagnostics.totalFineChunks = fineDetailChunks.length;
  renderDiagnostics.facadeEvidenceDetailedFallbackFacades = Math.max(
    0,
    renderDiagnostics.facadeEvidenceSegmentsAnalyzed - renderDiagnostics.facadeEvidenceAppliedFacades,
  );
  renderDiagnostics.unknownOutlineInstances = [...buildingRecords.values()].filter((record) => record.outline).length;
  groups.visual_detail.visible = false;
}

function updateBuildingBatchVisibility(): void {
  const unknownVisible = currentUnknownPreviewVisible();
  for (const batch of buildingBatches) {
    const materialName = Array.isArray(batch.mesh.material) ? "" : batch.mesh.material.name;
    const hiddenForAlignment = localAlignmentPreviewActive && materialName.startsWith("facade_evidence_");
    batch.mesh.visible = batch.profile === renderProfile
      && (!batch.unknownOnly || unknownVisible)
      && !hiddenForAlignment;
  }
}

function currentUnknownPreviewVisible(): boolean {
  return renderProfile === "data" ? dataUnknownPreview : streetUnknownPreview;
}

function updateRouteVisuals(): void {
  if (routeDataMesh) routeDataMesh.visible = renderProfile === "data";
  if (routeStreetMesh) routeStreetMesh.visible = renderProfile === "street";
  renderDiagnostics.routeStyle = renderProfile === "data" ? "data_ribbon" : "street_thin_line";
}

function updateIllustrativeLandscapeVisibility(): void {
  const visible = renderProfile === "street" && illustrativeLandscapeVisible;
  if (groups.illustrative_landscape) groups.illustrative_landscape.visible = visible;
  renderDiagnostics.illustrativeLandscapeVisible = visible;
}

function updateStreetPostFxState(): void {
  const active = renderProfile === "street" && streetPostFxEnabled;
  renderDiagnostics.postFxActive = active;
  renderDiagnostics.postFxMode = active ? "cinematic_hdr_grade" : "forward";
  renderDiagnostics.postFxPassCalls = active ? streetPostProcessor.postPassCalls : 0;
}

function syncFacadeEvidenceState(state: FacadeEvidenceState): void {
  facadeEvidenceState = state;
  renderDiagnostics.facadeEvidenceStatus = state.status;
  renderDiagnostics.facadeEvidenceLoaded = state.loaded.length;
  const summary = state.manifest?.summary;
  if (summary) {
    renderDiagnostics.facadeEvidenceTotalFacades = Number(summary.facades_total || 0);
    renderDiagnostics.facadeEvidenceFallbackFacades = Number(summary.fallback_facades || 0);
    renderDiagnostics.facadeEvidenceImportedImages = Number(summary.imported_images || 0);
    renderDiagnostics.facadeEvidenceCoverageRatio = Number(summary.coverage_ratio || 0);
    renderDiagnostics.facadeEvidenceGradeCounts = { ...(summary.facade_grade_counts || {}) };
    renderDiagnostics.facadeEvidenceSurveyConclusion = String(summary.public_source_survey_conclusion || "not_run");
  }
  const summaryElement = document.getElementById("facade-evidence-summary");
  if (summaryElement && summary) {
    const grades = summary.facade_grade_counts || {};
    summaryElement.textContent =
      `实景立面证据：${summary.evidence_facades} / ${summary.facades_total}`
      + `（A${grades.A ?? 0} · B${grades.B ?? 0} · C${grades.C ?? 0} · D${grades.D ?? 0}）`
      + ` · 已导入候选 ${summary.imported_images ?? 0}`
      + ` · 程序化回退 ${summary.fallback_facades}`
      + ` · 公开影像调查：${summary.public_source_survey_conclusion || "not_run"}`;
  }
}

type LocalFacadeDescriptor = {
  facade_key: string;
  role: "front" | "rear" | "side";
  length_m: number;
  height_m: number;
  orientation_deg: number;
  outward_east: number;
  outward_north: number;
  part_index: number;
  facade: FacadeSegment;
  part: BuildingPart;
};

function facadeKeyForRole(facade: FacadeSegment, sideIndex: number): string {
  if (facade.role === "front") return "front";
  if (facade.role === "rear") return "rear";
  return `side_${sideIndex + 1}`;
}

function analyzeBuildingFacadesForAlignment(buildingId: string): LocalFacadeDescriptor[] {
  const record = buildingRecords.get(buildingId);
  if (!record) return [];
  const roads = collectRoadCenterlines();
  const result: LocalFacadeDescriptor[] = [];
  for (const part of record.parts) {
    const outer = part.rings[0];
    if (!outer || outer.length < 4) continue;
    const facades = analyzeFacadeOrientations(outer, roads);
    let sideIndex = 0;
    for (const facade of facades) {
      const facadeKey = facadeKeyForRole(facade, sideIndex);
      if (facade.role === "side") sideIndex += 1;
      const orientation = ((Math.atan2(facade.outward[0], facade.outward[1]) * 180) / Math.PI + 360) % 360;
      result.push({
        facade_key: facadeKey,
        role: facade.role,
        length_m: Math.round(facade.length * 100) / 100,
        height_m: Math.round(part.height * 100) / 100,
        orientation_deg: Math.round(orientation * 10) / 10,
        outward_east: facade.outward[0],
        outward_north: facade.outward[1],
        part_index: part.partIndex,
        facade,
        part,
      });
    }
  }
  return result;
}

function clearLocalAlignmentPreview(): void {
  if (localAlignmentPreviewMesh) {
    groups.local_alignment_preview.remove(localAlignmentPreviewMesh);
    localAlignmentPreviewMesh.geometry.dispose();
    const material = localAlignmentPreviewMesh.material;
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material.dispose();
    localAlignmentPreviewMesh = null;
  }
  localAlignmentPreviewActive = false;
  updateBuildingBatchVisibility();
  groups.visual_detail.visible = renderProfile === "street";
  updateFacadeLod();
}

async function setLocalAlignmentPreview(config: {
  enabled?: boolean;
  texture_url?: string;
  building_id?: string;
  part_index?: number;
  facade_key?: string;
  alignment?: FacadeEvidenceAlignment;
  photo_aspect?: number;
}): Promise<Record<string, any>> {
  if (config.enabled === false) {
    clearLocalAlignmentPreview();
    return { ok: true, enabled: false };
  }
  if (!config.texture_url || !config.building_id || !config.facade_key) {
    return { ok: false, error: "texture_url, building_id and facade_key are required" };
  }
  const descriptors = analyzeBuildingFacadesForAlignment(config.building_id);
  const requestedPart = Number.isInteger(config.part_index) ? Number(config.part_index) : 0;
  const target = descriptors.find(
    (item) => item.facade_key === config.facade_key && item.part_index === requestedPart,
  ) ?? descriptors.find((item) => item.facade_key === config.facade_key);
  if (!target) return { ok: false, error: "facade not found for building" };
  clearLocalAlignmentPreview();
  let texture = localAlignmentTextureCache.get(config.texture_url);
  if (!texture) {
    texture = await new THREE.TextureLoader().loadAsync(config.texture_url);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.flipY = true;
    texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    texture.needsUpdate = true;
    localAlignmentTextureCache.set(config.texture_url, texture);
  }
  const material = new THREE.MeshBasicMaterial({
    name: "local_alignment_preview_material",
    map: texture,
    color: "#ffffff",
    side: THREE.DoubleSide,
    toneMapped: true,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
  });
  const photoAspect = Number(config.photo_aspect) > 0
    ? Number(config.photo_aspect)
    : (texture.image?.width && texture.image?.height ? texture.image.width / texture.image.height : 1);
  const geometry = createFacadeEvidencePanelGeometry(
    target.facade.start,
    target.facade.tangent,
    target.facade.outward,
    target.facade.length,
    target.part.height,
    config.alignment,
    photoAspect,
  );
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "local_alignment_preview";
  mesh.renderOrder = 20;
  mesh.userData.visualOnly = true;
  mesh.userData.visualOrigin = "local_alignment_preview";
  mesh.userData.modifiesAuthoritativeData = false;
  groups.local_alignment_preview.add(mesh);
  localAlignmentPreviewMesh = mesh;
  localAlignmentPreviewActive = true;
  if (renderProfile !== "street") setRenderProfile("street");
  else {
    updateBuildingBatchVisibility();
    groups.visual_detail.visible = false;
    updateFacadeLod();
  }
  const midpoint = target.facade.midpoint;
  return {
    ok: true,
    enabled: true,
    building_id: config.building_id,
    part_index: target.part_index,
    facade_key: target.facade_key,
    role: target.role,
    length_m: target.length_m,
    height_m: target.height_m,
    orientation_deg: target.orientation_deg,
    center_east: midpoint[0],
    center_north: midpoint[1],
    outward_east: target.outward_east,
    outward_north: target.outward_north,
  };
}

function listFacadesForBuilding(buildingId: string): Array<Record<string, any>> {
  return analyzeBuildingFacadesForAlignment(buildingId).map((item) => ({
    facade_key: item.facade_key,
    role: item.role,
    length_m: item.length_m,
    height_m: item.height_m,
    orientation_deg: item.orientation_deg,
    outward_east: item.outward_east,
    outward_north: item.outward_north,
    part_index: item.part_index,
  }));
}

function updateFacadeLod(): void {
  const distance = camera.position.distanceTo(controls.target);
  const bx = Math.max(bounds.min.x - camera.position.x, 0, camera.position.x - bounds.max.x);
  const by = Math.max(bounds.min.y - camera.position.y, 0, camera.position.y - bounds.max.y);
  const bz = Math.max(bounds.min.z - camera.position.z, 0, camera.position.z - bounds.max.z);
  const boundsDistance = Math.hypot(bx, by, bz);
  let activeChunks = 0;
  for (const chunk of fineDetailChunks) {
    const dx = Math.max(chunk.min.x - camera.position.x, 0, camera.position.x - chunk.max.x);
    const dy = Math.max(chunk.min.y - camera.position.y, 0, camera.position.y - chunk.max.y);
    const dz = Math.max(chunk.min.z - camera.position.z, 0, camera.position.z - chunk.max.z);
    const chunkDistance = Math.hypot(dx, dy, dz);
    const visible = chunkDistance <= FINE_DETAIL_VISIBLE_DISTANCE_M;
    chunk.group.visible = visible;
    if (visible) activeChunks += 1;
  }
  const level: "near" | "mid" | "far" = activeChunks > 0
    ? "near"
    : boundsDistance <= COARSE_DETAIL_VISIBLE_DISTANCE_M
      ? "mid"
      : "far";
  if (coarseFacadeDetails) coarseFacadeDetails.visible = level !== "far";
  if (fineFacadeDetails) fineFacadeDetails.visible = level === "near";
  renderDiagnostics.cameraTargetDistance = Math.round(distance * 10) / 10;
  renderDiagnostics.cameraBoundsDistance = Math.round(boundsDistance * 10) / 10;
  renderDiagnostics.activeFineChunks = activeChunks;
  renderDiagnostics.totalFineChunks = fineDetailChunks.length;
  renderDiagnostics.lodLevel = level;
  renderDiagnostics.fineDetailVisible = level === "near" && renderProfile === "street" && groups.visual_detail.visible;
  renderDiagnostics.coarseDetailVisible = level !== "far" && renderProfile === "street" && groups.visual_detail.visible;
}

function setRenderProfile(profile: RenderProfile): void {
  renderProfile = profile;
  const unknownVisible = currentUnknownPreviewVisible();
  for (const record of buildingRecords.values()) {
    const isUnknown = record.props.height_source === "unknown";
    for (const part of record.parts) {
      part.mesh.material = profile === "street" ? part.streetMaterials : part.dataMaterials;
      part.mesh.userData.renderProfileMaterial = profile;
      part.mesh.visible = isUnknown ? unknownVisible : true;
    }
    if (record.outline) record.outline.visible = profile === "street" && unknownVisible;
  }
  updateBuildingBatchVisibility();
  groups.visual_detail.visible = profile === "street" && !localAlignmentPreviewActive;
  groups.visual_detail.userData.profile = profile;
  updateRouteVisuals();
  updateIllustrativeLandscapeVisibility();
  ground.material = profile === "street" ? wetStreetSurfaces.ground : groundDataMaterial;
  if (roadSurfaceMesh && roadDataMaterial && roadStreetMaterial) {
    roadSurfaceMesh.material = profile === "street" ? roadStreetMaterial : roadDataMaterial;
  }
  renderDiagnostics.streetSurfaceMode = profile === "street" ? "two_layer_wet_street" : "data_flat";
  groups.wet_ground_overlay.visible = profile === "street";
  renderDiagnostics.wetOverlayVisible = profile === "street";
  updateStreetPostFxState();
  renderDiagnostics.profile = profile;
  renderDiagnostics.visualDetailVisible = profile === "street";
  renderDiagnostics.unknownPreviewVisible = unknownVisible;
  const unknownInput = document.getElementById("show-unknown-preview") as HTMLInputElement | null;
  if (unknownInput) unknownInput.checked = unknownVisible;
  document.body.dataset.renderProfile = profile;
  document.querySelectorAll<HTMLButtonElement>("[data-render-profile]").forEach((button) => {
    const active = button.dataset.renderProfile === profile;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  const note = document.getElementById("render-profile-note");
  if (note) {
    note.textContent = profile === "street"
      ? "街景模式：程序化视觉表现。窗格、阳台、女儿墙、屋顶设备及示意行道树/绿化均为美术细节，不属于测绘数据；未知高度体块默认隐藏，可在下方主动勾选检查。"
      : "数据模式：按高度证据着色，不显示程序化窗格、阳台或屋顶设备。";
  }
  updateFacadeLod();
}

function setUnknownPreviewVisibility(visible: boolean): void {
  if (renderProfile === "data") dataUnknownPreview = visible;
  else streetUnknownPreview = visible;
  applyUnknownPreviewVisibility();
}

function applyUnknownPreviewVisibility(): void {
  const visible = currentUnknownPreviewVisible();
  for (const record of buildingRecords.values()) {
    if (record.props.height_source !== "unknown") continue;
    for (const part of record.parts) part.mesh.visible = visible;
    if (record.outline) record.outline.visible = visible && renderProfile === "street";
  }
  updateBuildingBatchVisibility();
  renderDiagnostics.unknownPreviewVisible = visible;
  const unknownInput = document.getElementById("show-unknown-preview") as HTMLInputElement | null;
  if (unknownInput) unknownInput.checked = visible;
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
  if (renderProfile === "street") {
    const level = buildingDetailLevel(p);
    const message: Record<DetailLevel, string> = {
      minimal: "简化中性体块 + 琥珀虚线边界；未生成楼层或窗格。",
      low_detail: "低细节体量；身份复核/近似轮廓不代表精细测绘。",
      generic: "程序化通用立面与装饰窗格；不代表真实楼层数或立面测绘。",
      floors_known: "按已记录楼层数生成规律窗格；高度仍为估算。",
      full: "按来源高度与楼层生成较完整立面；装饰构件仍非现场测绘。",
    };
    lines.push(`街景模式视觉级别: ${level}`, `视觉说明: ${message[level]}（程序化美术表现，不修改数据属性）`);
  }
  return lines.join("\n");
}

function representativeBuilding(kind: "facade" | "window" | "detail" | "unknown"): BuildingRecord | undefined {
  const records = [...buildingRecords.values()];
  if (kind === "unknown") {
    return records
      .filter((record) => record.props.height_source === "unknown")
      .sort((a, b) => Number(Boolean(b.props.name)) - Number(Boolean(a.props.name)) || b.parts.length - a.parts.length)[0];
  }
  const eligible = records.filter((record) => record.parts.some((part) => part.primaryFacade && (part.detailLevel === "generic" || part.detailLevel === "floors_known" || part.detailLevel === "full")));
  const maxHeight = (record: BuildingRecord): number => Math.max(...record.parts.map((part) => part.height));
  if (kind === "detail") {
    const generic = eligible.filter((record) => record.parts.some((part) => part.detailLevel === "generic"));
    return (generic.length ? generic : eligible).sort((a, b) => maxHeight(b) - maxHeight(a))[0];
  }
  const measured = eligible.filter((record) => record.parts.some((part) => part.detailLevel === "floors_known" || part.detailLevel === "full"));
  return (measured.length ? measured : eligible).sort((a, b) => maxHeight(b) - maxHeight(a))[0];
}

function cameraOnRepresentative(kind: "facade" | "window" | "detail" | "unknown", featureId?: string): boolean {
  const selected = featureId ? buildingRecords.get(featureId) : representativeBuilding(kind);
  if (!selected) return false;
  const part = selected.parts.find((item) => item.primaryFacade && (kind === "unknown" || item.detailLevel !== "minimal" && item.detailLevel !== "low_detail"));
  const facade = part?.primaryFacade;
  if (!part || !facade) {
    const box = new THREE.Box3();
    selected.parts.forEach((item) => box.expandByObject(item.mesh));
    const target = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.z, size.y, 22);
    controls.target.copy(target);
    camera.position.set(target.x + radius, target.y + radius * 0.75, target.z + radius);
    return true;
  }
  const normal = new THREE.Vector3(facade.outward[0], 0, -facade.outward[1]);
  const tangent = new THREE.Vector3(facade.tangent[0], 0, -facade.tangent[1]);
  const facadeMid = threePoint(facade.midpoint, 0);
  if (kind === "window") {
    const metrics = visualFloorMetrics(part.props, part.height, part.detailLevel);
    const startFloor = part.height >= 5.5 ? 1 : 0;
    const alongOffset = facade.length * 0.2;
    const target = facadeMid.clone().addScaledVector(tangent, alongOffset);
    target.y = metrics.floorHeight * (startFloor + 0.5);
    const distance = Math.max(5.2, Math.min(8.5, metrics.floorHeight * 1.85));
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(normal, distance).addScaledVector(tangent, distance * 0.32);
    camera.position.y += 0.35;
    return true;
  }
  const target = facadeMid.clone();
  target.y = kind === "unknown" ? part.height * 0.48 : part.height * 0.5;
  const distance = kind === "detail"
    ? Math.max(18, Math.min(42, part.height * 1.75 + facade.length * 0.42))
    : Math.max(14, Math.min(36, part.height * 1.55 + facade.length * 0.35));
  controls.target.copy(target);
  if (kind === "facade") {
    camera.position.copy(target).addScaledVector(normal, distance).addScaledVector(tangent, distance * 0.06);
    camera.position.y += part.height * 0.06;
  } else if (kind === "detail") {
    camera.position.copy(target).addScaledVector(normal, distance * 0.76).addScaledVector(tangent, distance * 0.72);
    camera.position.y += distance * 0.42;
  } else {
    camera.position.copy(target).addScaledVector(normal, distance * 0.95).addScaledVector(tangent, distance * 0.28);
    camera.position.y += distance * 0.38;
  }
  return true;
}

function setView(kind: string): void {
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const radius = Math.max(size.x, size.z, 300);
  if (kind === "detail" || kind === "facade" || kind === "window") {
    cameraOnRepresentative(kind as "detail" | "facade" | "window");
  } else if (kind === "street") {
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
  camera.near = kind === "street" || kind === "detail" || kind === "facade" || kind === "window" ? 0.08 : 0.5;
  camera.far = 7000;
  camera.updateProjectionMatrix();
  controls.update();
}

const raycaster = new THREE.Raycaster();
raycaster.layers.enable(1);
const pointer = new THREE.Vector2();
let downAt = { x: 0, y: 0 };
canvas.addEventListener("pointerdown", (event) => (downAt = { x: event.clientX, y: event.clientY }));
canvas.addEventListener("pointerup", (event) => {
  if (Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 4) return;
  const rect = canvas.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(hitMeshes, false).find((intersection) => intersection.object.visible);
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
  input.addEventListener("change", () => {
    const name = input.dataset.layer!;
    if (name === "illustrative_landscape") {
      illustrativeLandscapeVisible = input.checked;
      updateIllustrativeLandscapeVisibility();
      return;
    }
    groups[name].visible = input.checked;
    if (name === "route_centerline") updateRouteVisuals();
  });
});
document.querySelectorAll<HTMLButtonElement>("[data-render-profile]").forEach((button) => {
  button.addEventListener("click", () => setRenderProfile(button.dataset.renderProfile === "street" ? "street" : "data"));
});
const unknownPreviewInput = document.getElementById("show-unknown-preview") as HTMLInputElement;
unknownPreviewInput.addEventListener("change", () => setUnknownPreviewVisibility(unknownPreviewInput.checked));
const streetPostFxInput = document.getElementById("street-postfx") as HTMLInputElement;
streetPostFxInput.addEventListener("change", () => {
  streetPostFxEnabled = streetPostFxInput.checked;
  updateStreetPostFxState();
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
  streetPostProcessor.setSize(width, height, renderer.getPixelRatio());
  camera.aspect = width / Math.max(1, height);
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);

let metricsFrames = 0;
let metricsWindowStart = performance.now();
function animate(): void {
  requestAnimationFrame(animate);
  controls.update();
  updateFacadeLod();
  sky.position.copy(camera.position);
  renderer.info.reset();
  if (renderProfile === "street" && streetPostFxEnabled) {
    streetPostProcessor.render(scene, camera, performance.now() / 1000);
  } else {
    renderer.render(scene, camera);
  }
  metricsFrames += 1;
  const now = performance.now();
  if (now - metricsWindowStart >= 600) {
    renderDiagnostics.fps = Math.round((metricsFrames * 1000) / (now - metricsWindowStart));
    renderDiagnostics.drawCalls = renderer.info.render.calls;
    renderDiagnostics.triangles = renderer.info.render.triangles;
    renderDiagnostics.geometries = renderer.info.memory.geometries;
    renderDiagnostics.textures = renderer.info.memory.textures;
    metricsFrames = 0;
    metricsWindowStart = now;
    const metrics = document.getElementById("render-metrics");
    if (metrics) {
      metrics.textContent = `性能指标：${renderDiagnostics.fps} FPS · Draw Calls ${renderDiagnostics.drawCalls} · Triangles ${renderDiagnostics.triangles.toLocaleString()} · Geometries ${renderDiagnostics.geometries} · Textures ${renderDiagnostics.textures}`;
    }
  }
}

async function boot(): Promise<void> {
  sceneData = await fetch("/data/viewer_scene.json").then((response) => response.json());
  const evidenceUrl = (globalThis as unknown as { __wensanFacadeEvidenceUrl?: string }).__wensanFacadeEvidenceUrl
    || "/data/facade_evidence.json";
  syncFacadeEvidenceState(
    await loadFacadeEvidence(renderer.capabilities.getMaxAnisotropy(), evidenceUrl),
  );
  addBuildings(sceneData.layers.buildings);
  addProceduralVisualDetails();
  finalizeBuildingBatches();
  roadSurfaceMesh = addRibbons(sceneData.layers.roads, groups.roads, 10);
  if (roadSurfaceMesh) {
    roadSurfaceMesh.name = "roads_surface";
    roadDataMaterial = roadSurfaceMesh.material as THREE.Material;
    roadStreetMaterial = wetStreetSurfaces.road;
  }
  addGreen(sceneData.layers.green_areas);
  addTrees(sceneData.layers.trees, sceneData.layers.tree_rows);
  routeDataMesh = addRibbons(sceneData.layers.route_centerline, groups.route_centerline, 3.8, "#bd6a4d");
  routeStreetMesh = addRibbons(sceneData.layers.route_centerline, groups.route_centerline, 0.28, "#806f66");
  if (routeDataMesh) routeDataMesh.name = "route_ribbon_data";
  if (routeStreetMesh) routeStreetMesh.name = "route_thin_line_street";
  const routeLines = (sceneData.layers.route_centerline ?? []).flatMap((feature) => lineParts(feature.geometry));
  const localWetness = createLocalWetnessOverlay(
    {
      minEast: bounds.min.x,
      maxEast: bounds.max.x,
      minNorth: -bounds.max.z,
      maxNorth: -bounds.min.z,
    },
    routeLines,
    renderer.capabilities.getMaxAnisotropy(),
    36,
  );
  groups.wet_ground_overlay.add(localWetness.mesh);
  renderDiagnostics.wetOverlayPuddles = localWetness.stats.puddles;
  renderDiagnostics.wetOverlayDampPatches = localWetness.stats.dampPatches;
  renderDiagnostics.wetOverlayWidthM = localWetness.stats.widthM;
  renderDiagnostics.wetOverlayHeightM = localWetness.stats.heightM;
  renderDiagnostics.wetOverlayCanvasWidth = localWetness.stats.canvasWidth;
  renderDiagnostics.wetOverlayCanvasHeight = localWetness.stats.canvasHeight;
  scene.remove(groups.illustrative_landscape);
  const illustrativeLandscape = createIllustrativeStreetLandscape(routeLines, 3.5);
  groups.illustrative_landscape = illustrativeLandscape.group;
  scene.add(groups.illustrative_landscape);
  renderDiagnostics.illustrativeTreeInstances = illustrativeLandscape.stats.treeInstances;
  renderDiagnostics.illustrativeTreeForms = illustrativeLandscape.stats.treeFormCounts.filter((count) => count > 0).length;
  renderDiagnostics.illustrativeTreeFormCounts = [...illustrativeLandscape.stats.treeFormCounts];
  renderDiagnostics.illustrativeShrubInstances = illustrativeLandscape.stats.shrubInstances;
  renderDiagnostics.illustrativeVergeSegments = illustrativeLandscape.stats.vergeSegments;
  addAoi(sceneData.layers.aoi);
  configureSunForSceneBounds();
  sky.position.copy(camera.position);
  reviewCandidates = sceneData.layers.review_candidates ?? [];
  addReviewCandidates(reviewCandidates);
  await loadReviewDecisions();
  renderDiagnostics.toneMapping = renderer.toneMapping;
  renderDiagnostics.shadowType = renderer.shadowMap.type;
  setRenderProfile("data");
  setUnknownPreviewVisibility(unknownPreviewInput.checked);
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
    renderInfo: renderDiagnostics,
    getRenderState() {
      return JSON.parse(JSON.stringify(renderDiagnostics)) as Record<string, any>;
    },
    setRenderProfileForTest(profile: RenderProfile) {
      setRenderProfile(profile);
    },
    setUnknownPreviewForTest(visible: boolean) {
      unknownPreviewInput.checked = visible;
      setUnknownPreviewVisibility(visible);
    },
    focusBuilding(featureId: string, kind: "facade" | "detail" | "window" | "unknown") {
      const focused = cameraOnRepresentative(kind, featureId);
      camera.near = 0.08;
      camera.far = 7000;
      camera.updateProjectionMatrix();
      controls.update();
      return focused;
    },
    focusRepresentative(kind: "facade" | "detail" | "window" | "unknown") {
      const focused = cameraOnRepresentative(kind);
      camera.near = 0.08;
      camera.far = 7000;
      camera.updateProjectionMatrix();
      controls.update();
      return focused;
    },
    async facadeEvidenceAudit() {
      const projection = auditFacadeEvidenceProjection();
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 4;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#9a8c78";
      context.fillRect(0, 0, 8, 4);
      context.fillStyle = "#3f5661";
      context.fillRect(2, 1, 4, 2);
      const record: FacadeEvidenceRecord = {
        binding_id: "binding_audit",
        building_id: "audit_building",
        facade_id: "audit_building:front",
        facade_key: "front",
        part_index: 0,
        grade: "B",
        evidence_method: "manual_rectified",
        verification_status: "reviewed",
        confidence: "high",
        license: "project_owned",
        license_ok: true,
        source_image_id: "img_audit",
        rectification_id: "rect_audit",
        texture: canvas.toDataURL("image/png"),
        texture_sha256: "audit",
        output_size: [8, 4],
        metric_aspect: 2,
        occlusion_ratio: 0,
        orientation_deg: 180,
        outward_east: 0,
        outward_north: -1,
        tangent_east: 1,
        tangent_north: 0,
      };
      const manifest: FacadeEvidenceManifest = {
        schema_version: 1,
        generated_at: new Date().toISOString(),
        summary: {
          buildings_total: 1,
          facades_total: 1,
          evidence_facades: 1,
          fallback_facades: 0,
          coverage_ratio: 1,
          facade_grade_counts: { A: 0, B: 1, C: 0, D: 0 },
          imported_images: 1,
        },
        evidence: [record],
      };
      const accepted = await loadFacadeEvidenceDocument(manifest, 1);
      const rejectedRecord: FacadeEvidenceRecord = {
        ...record,
        binding_id: "binding_audit_rejected",
        license: "all-rights-reserved",
        license_ok: false,
      };
      const rejected = await loadFacadeEvidenceDocument(
        { ...manifest, evidence: [rejectedRecord] },
        1,
      );
      const frontFacade: FacadeSegment = {
        index: 0,
        start: [0, 0],
        end: [10, 0],
        length: 10,
        midpoint: [5, 0],
        tangent: [1, 0],
        outward: [0, -1],
        role: "front",
        distanceToRoad: 4,
        roadAlignment: 1,
        roadOnOutwardSide: true,
        score: 1,
      };
      const matched = findFacadeEvidence(accepted, "audit_building", 0, frontFacade);
      const wrongBuilding = findFacadeEvidence(accepted, "other_building", 0, frontFacade);
      return {
        projectionOk: projection.ok,
        alignedPreviewOk: projection.alignedPreviewOk,
        projectionTriangles: projection.triangles,
        acceptedLoaded: accepted.loaded.length,
        rejectedLoaded: rejected.loaded.length,
        acceptedGate: isFacadeEvidenceUsable(record),
        rejectedGate: !isFacadeEvidenceUsable(rejectedRecord),
        matched: Boolean(matched),
        wrongBuildingRejected: wrongBuilding === null,
        materialHasMap: Boolean(accepted.loaded[0]?.material.map),
        evidenceGrade: accepted.loaded[0]?.material.userData.evidence?.grade ?? null,
      };
    },
    listFacadesForBuilding(buildingId: string) {
      return listFacadesForBuilding(buildingId);
    },
    setLocalAlignmentPreview(config: Parameters<typeof setLocalAlignmentPreview>[0]) {
      return setLocalAlignmentPreview(config);
    },
    clearLocalAlignmentPreview() {
      clearLocalAlignmentPreview();
      return { ok: true };
    },
    facadeGeometryAudit() {
      return auditSyntheticFacadeOrientation();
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
