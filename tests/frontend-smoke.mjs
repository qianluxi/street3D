// Run while the P1 viewer is live:
//   node wensan3d/tests/frontend-smoke.mjs http://127.0.0.1:5425/
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const url = process.argv[2] ?? "http://127.0.0.1:5425/";
const visualQaDir = fileURLToPath(new URL("../reports/visual_qa/", import.meta.url));
if (process.env.WENSAN_REVIEW_FILE) {
  const scene = JSON.parse(await readFile(fileURLToPath(new URL("../web/public/data/viewer_scene.json", import.meta.url)), "utf-8"));
  const candidate = scene.layers.review_candidates[0].properties;
  const historicalKey = `${scene.aoi_version_id}::${candidate.osm_feature_id}::historical-cmab-id`;
  const seeded = {
    schema_version: 2,
    updated_at: "2026-01-01T00:00:00.000Z",
    decisions: {
      [historicalKey]: {
        aoi_version_id: scene.aoi_version_id,
        osm_feature_id: candidate.osm_feature_id,
        cmab_id: "historical-cmab-id",
        candidate_height_m: 99,
        osm_height_m: null,
        iou: 0.3,
        centre_distance_m: 20,
        decision: "accepted",
        decided_at: "2026-01-01T00:00:00.000Z",
        note: "historical decision for a different CMAB ID",
      },
    },
  };
  await mkdir(path.dirname(process.env.WENSAN_REVIEW_FILE), { recursive: true });
  await writeFile(process.env.WENSAN_REVIEW_FILE, JSON.stringify(seeded), "utf-8");
}
const launchOptions = {
  headless: true,
  args: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=d3d11"],
};
if (process.env.CHROME_CHANNEL) launchOptions.channel = process.env.CHROME_CHANNEL;
else if (!process.env.CI) launchOptions.channel = "chrome";
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.setDefaultTimeout(60000);
page.setDefaultNavigationTimeout(60000);
const issues = [];
page.on("pageerror", (error) => issues.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") issues.push(message.text());
});
await page.goto(url, { waitUntil: "networkidle" });
await page.waitForFunction(() => window.__wensan3d?.buildingCount > 0, undefined, { timeout: 30000 });
await page.waitForTimeout(500);
const stats = await page.locator("#stats .stat").allTextContents();
const baiduDisabled = await page.locator("#baidu-mode").isDisabled();
const report = await page.evaluate(() => fetch("/data/data_quality_report.json").then((response) => response.json()));
const facadeEvidenceManifest = await page.evaluate(() => fetch("/data/facade_evidence.json", { cache: "no-store" }).then((response) => response.json()));
const expectedEvidenceCount = facadeEvidenceManifest.evidence?.length ?? 0;
const expectedEvidenceLoadedStatus = expectedEvidenceCount > 0 ? "loaded" : "empty";
const expectedEvidenceFallback = Number(facadeEvidenceManifest.summary?.fallback_facades ?? 0);
const expectedEvidenceImported = Number(facadeEvidenceManifest.summary?.imported_images ?? 0);
const sourceCounts = await page.evaluate(() => window.__wensan3d.buildingSourceCounts);
const buildingCounts = await page.evaluate(() => ({
  features: window.__wensan3d.buildingCount,
  meshes: window.__wensan3d.buildingMeshCount,
}));
const renderInfo = await page.evaluate(() => window.__wensan3d.renderInfo);
const facadeEvidenceSummaryText = (await page.locator("#facade-evidence-summary").textContent()) ?? "";
const treeInstanceCount = await page.evaluate(() => window.__wensan3d.treeInstanceCount);
const cmabProperty = await page.evaluate(() => window.__wensan3d.cmabPropertyText());
const supplementalProperty = await page.evaluate(() => window.__wensan3d.cmabPropertyText("cmab_supplement_29115"));
const compositeProperty = await page.evaluate(() => window.__wensan3d.cmabPropertyText("cmab_supplement_29111_29114"));
const reviewCount = await page.evaluate(() => window.__wensan3d.reviewCandidateCount);
await page.locator("#review-mode").click();
await page.waitForTimeout(100);
const reviewStateInitial = await page.evaluate(() => window.__wensan3d.reviewState());
const reviewTextInitial = (await page.locator("#review-details").textContent()) ?? "";
const reviewProgressInitial = (await page.locator("#review-progress").textContent()) ?? "";
const identity0 = {
  aoi: reviewStateInitial.aoiVersionId,
  osm: reviewStateInitial.candidate.osm_feature_id,
  cmab: reviewStateInitial.candidate.cmab_id,
  key: reviewStateInitial.currentDecisionKey,
};
await page.locator("#review-accept").click();
await page.waitForFunction(() => window.__wensan3d.reviewState().currentDecisionCount >= 1 && window.__wensan3d.reviewState().index === 1);
const acceptStatus = (await page.locator("#review-status").textContent()) ?? "";
const afterAccept = await page.evaluate(() => fetch("/__wensan_review", { cache: "no-store" }).then((response) => response.json()));
const savedAccepted = afterAccept.document?.decisions?.[identity0.key];
const identity1 = await page.evaluate(() => {
  const state = window.__wensan3d.reviewState();
  return {
    aoi: state.aoiVersionId,
    osm: state.candidate.osm_feature_id,
    cmab: state.candidate.cmab_id,
    key: state.currentDecisionKey,
  };
});
await page.locator("#review-reject").click();
await page.waitForFunction(() => window.__wensan3d.reviewState().currentDecisionCount >= 2 && window.__wensan3d.reviewState().index === 2);
const rejectStatus = (await page.locator("#review-status").textContent()) ?? "";
const identity2 = await page.evaluate(() => {
  const state = window.__wensan3d.reviewState();
  return {
    aoi: state.aoiVersionId,
    osm: state.candidate.osm_feature_id,
    cmab: state.candidate.cmab_id,
    key: state.currentDecisionKey,
  };
});
await page.locator("#review-pending").click();
await page.waitForFunction(() => window.__wensan3d.reviewState().currentDecisionCount >= 3);
const pendingStatus = (await page.locator("#review-status").textContent()) ?? "";
const beforeReload = await page.evaluate(() => fetch("/__wensan_review", { cache: "no-store" }).then((response) => response.json()));
await page.reload({ waitUntil: "networkidle" });
await page.waitForFunction(() => window.__wensan3d?.buildingCount > 0, undefined, { timeout: 30000 });
await page.locator("#review-mode").click();
await page.waitForTimeout(100);
const reviewStateReloaded = await page.evaluate(() => window.__wensan3d.reviewState());
const reviewTextReloaded = (await page.locator("#review-details").textContent()) ?? "";
const reviewProgressReloaded = (await page.locator("#review-progress").textContent()) ?? "";
await page.locator("#review-locate").click();
await page.waitForTimeout(100);
await page.locator("#review-mode").click();
const persistedOk =
  reviewStateInitial.decisionCount === 1 &&
  reviewStateInitial.currentDecisionCount === 0 &&
  reviewStateInitial.staleDecisionCount === 1 &&
  savedAccepted?.decision === "accepted" &&
  savedAccepted?.aoi_version_id === identity0.aoi &&
  savedAccepted?.osm_feature_id === identity0.osm &&
  savedAccepted?.cmab_id === identity0.cmab &&
  acceptStatus.includes("已确认匹配关系：已写入") &&
  rejectStatus.includes("已排除该候选：已写入") &&
  pendingStatus.includes("继续待定：已写入") &&
  beforeReload.ok === true &&
  Object.keys(beforeReload.document.decisions).length === 4 &&
  beforeReload.document.decisions[identity0.key]?.decision === "accepted" &&
  beforeReload.document.decisions[identity1.key]?.decision === "rejected" &&
  beforeReload.document.decisions[identity2.key]?.decision === "pending" &&
  reviewStateReloaded.decisionCount === 4 &&
  reviewStateReloaded.currentDecisionCount === 3 &&
  reviewStateReloaded.staleDecisionCount === 1 &&
  reviewStateReloaded.currentDecision?.decision === "accepted" &&
  reviewStateReloaded.currentDecision?.cmab_id === identity0.cmab &&
  reviewTextReloaded.includes("当前判定: 已确认匹配关系（未回填高度）") &&
  reviewProgressReloaded.includes("已确认 1") &&
  reviewProgressReloaded.includes("已排除 1") &&
  reviewProgressReloaded.includes("待定 45") &&
  reviewProgressReloaded.includes("历史版本记录 1");

await mkdir(visualQaDir, { recursive: true });
await page.locator('button[data-view="bird"]').click();
await page.waitForTimeout(450);
const dataModeBirdPath = path.join(visualQaDir, "01_data_mode_bird.png");
await page.screenshot({ path: dataModeBirdPath });
const dataModeState = await page.evaluate(() => window.__wensan3d.getRenderState());
const dataRouteVisibility = await page.evaluate(() => {
  const group = window.__wensan3d.groups.route_centerline;
  return {
    data: Boolean(group.getObjectByName("route_ribbon_data")?.visible),
    street: Boolean(group.getObjectByName("route_thin_line_street")?.visible),
  };
});
await page.locator('[data-render-profile="street"]').click();
await page.waitForTimeout(750);
let streetModeState = await page.evaluate(() => window.__wensan3d.getRenderState());
const fpsSamples = [];
for (let sample = 0; sample < 5; sample++) {
  await page.waitForTimeout(650);
  const sampleState = await page.evaluate(() => window.__wensan3d.getRenderState());
  fpsSamples.push(sampleState.fps);
  streetModeState = sampleState;
}
const sortedFpsSamples = [...fpsSamples].sort((a, b) => a - b);
const medianFps = sortedFpsSamples[Math.floor(sortedFpsSamples.length / 2)];
const streetRouteVisibility = await page.evaluate(() => {
  const group = window.__wensan3d.groups.route_centerline;
  return {
    data: Boolean(group.getObjectByName("route_ribbon_data")?.visible),
    street: Boolean(group.getObjectByName("route_thin_line_street")?.visible),
  };
});
const renderProfileNote = (await page.locator("#render-profile-note").textContent()) ?? "";
const renderMetricsText = (await page.locator("#render-metrics").textContent()) ?? "";
const streetModeBirdPath = path.join(visualQaDir, "02_street_mode_bird.png");
await page.screenshot({ path: streetModeBirdPath });
await page.locator('button[data-view="detail"]').click();
await page.waitForTimeout(450);
const streetModeDetailPath = path.join(visualQaDir, "03_street_mode_detail.png");
await page.screenshot({ path: streetModeDetailPath });
await page.locator('button[data-view="facade"]').click();
await page.waitForTimeout(400);
const facadeFrontPath = path.join(visualQaDir, "05_street_facade_front.png");
await page.screenshot({ path: facadeFrontPath });
await page.locator('button[data-view="window"]').click();
await page.waitForTimeout(750);
const nearWindowState = await page.evaluate(() => window.__wensan3d.getRenderState());
const windowCloseupPath = path.join(visualQaDir, "06_window_closeup.png");
await page.screenshot({ path: windowCloseupPath });
const facadeGeometryAudit = await page.evaluate(() => window.__wensan3d.facadeGeometryAudit());
const facadeEvidenceAudit = await page.evaluate(() => window.__wensan3d.facadeEvidenceAudit());
const localAlignmentAudit = await page.evaluate(async () => {
  const api = window.__wensan3d;
  const buildingId = "osm_building_way_29174231";
  const facades = api.listFacadesForBuilding(buildingId);
  const canvas = document.createElement("canvas");
  canvas.width = 8;
  canvas.height = 4;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#a68668";
  ctx.fillRect(0, 0, 8, 4);
  ctx.fillStyle = "#3c5662";
  ctx.fillRect(2, 1, 4, 2);
  const result = await api.setLocalAlignmentPreview({
    enabled: true,
    texture_url: canvas.toDataURL("image/png"),
    building_id: buildingId,
    part_index: 0,
    facade_key: "front",
    alignment: { flip_u: true, photo_scale_u: 0.8, photo_scale_v: 0.9, outward_offset_m: 0.25, wall_trim_u0: 0.05, wall_trim_u1: 0.95 },
    photo_aspect: 1.5,
  });
  const previewBeforeClear = api.groups.local_alignment_preview.children.length;
  api.clearLocalAlignmentPreview();
  const previewAfterClear = api.groups.local_alignment_preview.children.length;
  return {
    facadeCount: facades.length,
    frontPresent: facades.some((f) => f.facade_key === "front"),
    ok: result.ok === true,
    previewFacade: result.facade_key,
    previewLength: result.length_m,
    previewBeforeClear,
    previewAfterClear,
  };
});
await page.locator("#show-unknown-preview").check();
await page.waitForTimeout(140);
const unknownInspectionState = await page.evaluate(() => window.__wensan3d.getRenderState());
const unknownFocused = await page.evaluate(() => window.__wensan3d.focusRepresentative("unknown"));
await page.waitForTimeout(350);
const unknownSimplifiedPath = path.join(visualQaDir, "07_unknown_simplified.png");
await page.screenshot({ path: unknownSimplifiedPath });
await page.locator("#show-unknown-preview").uncheck();
await page.waitForTimeout(100);
await page.locator('button[data-view="street"]').click();
await page.waitForTimeout(350);
const streetModeStreetPath = path.join(visualQaDir, "04_street_mode_street.png");
await page.screenshot({ path: streetModeStreetPath });
const midCameraSet = await page.evaluate(() => {
  const api = window.__wensan3d;
  const target = api.controls.target.clone();
  api.camera.position.set(target.x, target.y + 360, target.z + 20);
  api.controls.update();
  return true;
});
await page.waitForTimeout(750);
const midLodState = await page.evaluate(() => window.__wensan3d.getRenderState());
await page.locator('button[data-view="bird"]').click();
await page.waitForTimeout(400);
const streetUnknownDefaultState = await page.evaluate(() => window.__wensan3d.getRenderState());
const streetUnknownDefaultHiddenMeshes = await page.evaluate(
  () => window.__wensan3d.groups.buildings.children.filter((mesh) => !mesh.visible).length,
);
const visibleBatchesBeforeUnknownInspection = await page.evaluate(
  () => window.__wensan3d.groups.building_batches.children.filter((mesh) => mesh.visible).length,
);
await page.locator("#show-unknown-preview").check();
await page.waitForTimeout(120);
const hiddenUnknownMeshesRestored = await page.evaluate(() => window.__wensan3d.groups.buildings.children.filter((mesh) => !mesh.visible).length);
const visibleBatchesUnknownOn = await page.evaluate(
  () => window.__wensan3d.groups.building_batches.children.filter((mesh) => mesh.visible).length,
);
const unknownOnState = await page.evaluate(() => window.__wensan3d.getRenderState());
await page.locator("#show-unknown-preview").uncheck();
await page.waitForTimeout(120);
const hiddenUnknownMeshes = await page.evaluate(() => window.__wensan3d.groups.buildings.children.filter((mesh) => !mesh.visible).length);
const visibleBatchesUnknownOff = await page.evaluate(
  () => window.__wensan3d.groups.building_batches.children.filter((mesh) => mesh.visible).length,
);
const unknownOffState = await page.evaluate(() => window.__wensan3d.getRenderState());
await page.locator('[data-render-profile="data"]').click();
await page.waitForTimeout(120);
const dataModeRestoredState = await page.evaluate(() => window.__wensan3d.getRenderState());
const hiddenUnknownInData = await page.evaluate(
  () => window.__wensan3d.groups.buildings.children.filter((mesh) => !mesh.visible).length,
);
await page.locator('[data-render-profile="street"]').click();
await page.waitForTimeout(120);
const streetModeRestoredState = await page.evaluate(() => window.__wensan3d.getRenderState());
const hiddenUnknownStreetRestored = await page.evaluate(
  () => window.__wensan3d.groups.buildings.children.filter((mesh) => !mesh.visible).length,
);
await page.locator("#street-postfx").uncheck();
await page.waitForTimeout(120);
const postFxOffState = await page.evaluate(() => window.__wensan3d.getRenderState());
await page.locator("#street-postfx").check();
await page.waitForTimeout(120);
const postFxOnState = await page.evaluate(() => window.__wensan3d.getRenderState());
const sourceCountsAfterProfiles = await page.evaluate(() => window.__wensan3d.buildingSourceCounts);
const dataModeImage = await readFile(dataModeBirdPath);
const streetModeImage = await readFile(streetModeBirdPath);
const visualDetailMeta = await page.evaluate(() => window.__wensan3d.groups.visual_detail.userData);
const illustrativeMeta = await page.evaluate(() => window.__wensan3d.groups.illustrative_landscape.userData);
const visualProfileOk =
  dataModeState.profile === "data" &&
  dataModeState.visualDetailVisible === false &&
  dataModeState.windowInstances > 0 &&
  dataModeState.windowInstances <= 5500 &&
  dataModeState.windowFrameInstances === dataModeState.windowInstances &&
  dataModeState.windowRevealInstances === dataModeState.windowInstances &&
  dataModeState.windowSillInstances === dataModeState.windowInstances &&
  dataModeState.windowLintelInstances === dataModeState.windowInstances &&
  dataModeState.windowMullionInstances > 0 &&
  dataModeState.windowMullionInstances <= dataModeState.windowInstances &&
  dataModeState.windowGlassVariants === 3 &&
  dataModeState.windowGlassVariantCounts.length === 3 &&
  dataModeState.windowGlassVariantCounts.every((count) => count > 0) &&
  dataModeState.windowGlassVariantCounts.reduce((sum, count) => sum + count, 0) === dataModeState.windowInstances &&
  dataModeState.balconyInstances > 0 &&
  dataModeState.balconyRailInstances === dataModeState.balconyInstances &&
  dataModeState.balconySideInstances === dataModeState.balconyInstances * 2 &&
  dataModeState.balconyDoorInstances === dataModeState.balconyInstances &&
  dataModeState.parapetInstances > 0 &&
  dataModeState.parapetCopingInstances === dataModeState.parapetInstances &&
  dataModeState.basePanelInstances > 0 &&
  dataModeState.entranceInstances > 0 &&
  dataModeState.entranceCanopyInstances > 0 &&
  dataModeState.entranceStepInstances === dataModeState.entranceInstances &&
  dataModeState.acUnitInstances > 0 &&
  dataModeState.stringCourseInstances > 0 &&
  dataModeState.stairCoreInstances > 0 &&
  dataModeState.facadeTemplateKinds >= 6 &&
  dataModeState.windowFrameGeometry === "solid_bars" &&
  dataModeState.wallOpeningMode === "cutout_grid" &&
  dataModeState.trueWallOpenings === dataModeState.windowInstances &&
  dataModeState.trueWallOpeningFacades > 0 &&
  dataModeState.trueWallOpeningParts >= 40 &&
  dataModeState.pickProxyMode === "footprint_extrusion_layer1" &&
  dataModeState.facadePlacementViolations === 0 &&
  dataModeState.facadeHandednessViolations === 0 &&
  dataModeState.wallTriangleWindingViolations === 0 &&
  dataModeState.wallTriangleDegenerate === 0 &&
  dataModeState.facadeWallTriangles > 0 &&
  dataModeState.frontRoadOutsideCount > 0 &&
  facadeGeometryAudit.ok === true &&
  facadeGeometryAudit.handednessViolations === 0 &&
  facadeGeometryAudit.windingViolations === 0 &&
  facadeGeometryAudit.frontOutwardMatch === true &&
  facadeGeometryAudit.equivalentTangentMatch === true &&
  facadeGeometryAudit.minBasisDeterminant > 0.999 &&
  facadeGeometryAudit.ccwFrontRoadOutside === true &&
  facadeGeometryAudit.cwFrontRoadOutside === true &&
  dataModeState.facadeEvidenceStatus === expectedEvidenceLoadedStatus &&
  dataModeState.facadeEvidenceLoaded === expectedEvidenceCount &&
  dataModeState.facadeEvidenceAppliedFacades === expectedEvidenceCount &&
  dataModeState.facadeEvidenceSegmentsAnalyzed > 0 &&
  dataModeState.facadeEvidenceDetailedFallbackFacades === dataModeState.facadeEvidenceSegmentsAnalyzed - dataModeState.facadeEvidenceAppliedFacades &&
  dataModeState.facadeEvidenceTotalFacades === 759 &&
  dataModeState.facadeEvidenceFallbackFacades === expectedEvidenceFallback &&
  dataModeState.facadeEvidenceImportedImages === expectedEvidenceImported &&
  dataModeState.facadeEvidenceCoverageRatio === Number(facadeEvidenceManifest.summary?.coverage_ratio ?? 0) &&
  dataModeState.facadeEvidenceGradeCounts.A === Number(facadeEvidenceManifest.summary?.facade_grade_counts?.A ?? 0) &&
  dataModeState.facadeEvidenceGradeCounts.B === Number(facadeEvidenceManifest.summary?.facade_grade_counts?.B ?? 0) &&
  dataModeState.facadeEvidenceGradeCounts.C === Number(facadeEvidenceManifest.summary?.facade_grade_counts?.C ?? 0) &&
  dataModeState.facadeEvidenceGradeCounts.D === Number(facadeEvidenceManifest.summary?.facade_grade_counts?.D ?? 0) &&
  dataModeState.facadeEvidenceSurveyConclusion === String(facadeEvidenceManifest.summary?.public_source_survey_conclusion ?? "not_run") &&
  facadeEvidenceSummaryText.includes(`${expectedEvidenceCount} / 759`) &&
  facadeEvidenceSummaryText.includes(`已导入候选 ${expectedEvidenceImported}`) &&
  facadeEvidenceSummaryText.includes(`程序化回退 ${expectedEvidenceFallback}`) &&
  facadeEvidenceAudit.projectionOk === true &&
  facadeEvidenceAudit.alignedPreviewOk === true &&
  facadeEvidenceAudit.acceptedLoaded === 1 &&
  facadeEvidenceAudit.rejectedLoaded === 0 &&
  facadeEvidenceAudit.acceptedGate === true &&
  facadeEvidenceAudit.rejectedGate === true &&
  facadeEvidenceAudit.matched === true &&
  facadeEvidenceAudit.wrongBuildingRejected === true &&
  facadeEvidenceAudit.materialHasMap === true &&
  facadeEvidenceAudit.evidenceGrade === "B" &&
  localAlignmentAudit.facadeCount >= 4 &&
  localAlignmentAudit.frontPresent === true &&
  localAlignmentAudit.ok === true &&
  localAlignmentAudit.previewFacade === "front" &&
  localAlignmentAudit.previewLength > 0 &&
  localAlignmentAudit.previewBeforeClear === 1 &&
  localAlignmentAudit.previewAfterClear === 0 &&
  dataModeState.buildingRenderMode === "batched" &&
  dataModeState.buildingBatchMeshes >= 8 &&
  dataModeState.buildingBatchMeshes <= 60 &&
  dataModeState.primaryStreetFacades > 0 &&
  dataModeState.entranceStreetFacing === dataModeState.entranceInstances &&
  dataModeState.environmentReflections === true &&
  dataModeState.environmentType === "outdoor_procedural_sky" &&
  dataModeState.postFxActive === false &&
  dataModeState.postFxMode === "forward" &&
  dataModeState.postFxPassCalls === 0 &&
  dataModeState.postFxPipeline === "linear_hdr_msaa4_single_pass" &&
  dataModeState.streetSurfaceMode === "data_flat" &&
  dataModeState.wetOverlayVisible === false &&
  dataModeState.wetOverlayPuddles >= 4 &&
  dataModeState.wetOverlayPuddles <= 32 &&
  dataModeState.wetOverlayDampPatches > 0 &&
  dataModeState.wetOverlayWidthM > 200 &&
  dataModeState.wetOverlayWidthM < 1100 &&
  dataModeState.wetOverlayHeightM > 150 &&
  dataModeState.wetOverlayHeightM < 900 &&
  dataModeState.wetOverlayCanvasWidth === 1024 &&
  dataModeState.routeStyle === "data_ribbon" &&
  dataRouteVisibility.data === true &&
  dataRouteVisibility.street === false &&
  dataModeState.illustrativeLandscapeVisible === false &&
  dataModeState.illustrativeTreeInstances > 0 &&
  dataModeState.illustrativeTreeForms === 3 &&
  dataModeState.illustrativeTreeFormCounts.length === 3 &&
  dataModeState.illustrativeTreeFormCounts.every((count) => count > 0) &&
  dataModeState.illustrativeTreeFormCounts.reduce((sum, count) => sum + count, 0) === dataModeState.illustrativeTreeInstances &&
  dataModeState.illustrativeShrubInstances > 0 &&
  dataModeState.illustrativeVergeSegments > 0 &&
  dataModeState.unknownPreviewVisible === true &&
  dataModeState.unknownOutlineInstances === 59 &&
  dataModeState.detailCounts.minimal === 59 &&
  dataModeState.detailCounts.low_detail === 6 &&
  dataModeState.detailCounts.floors_known === 1 &&
  dataModeState.detailCounts.generic === 39 &&
  streetModeState.profile === "street" &&
  streetModeState.visualDetailVisible === true &&
  streetModeState.unknownPreviewVisible === false &&
  streetModeState.routeStyle === "street_thin_line" &&
  streetRouteVisibility.data === false &&
  streetRouteVisibility.street === true &&
  streetModeState.illustrativeLandscapeVisible === true &&
  unknownInspectionState.unknownPreviewVisible === true &&
  streetModeState.postFxActive === true &&
  streetModeState.postFxMode === "cinematic_hdr_grade" &&
  streetModeState.postFxPassCalls === 1 &&
  streetModeState.streetSurfaceMode === "two_layer_wet_street" &&
  streetModeState.wetOverlayVisible === true &&
  postFxOffState.postFxActive === false &&
  postFxOffState.postFxMode === "forward" &&
  postFxOffState.streetSurfaceMode === "two_layer_wet_street" &&
  postFxOnState.postFxActive === true &&
  postFxOnState.postFxPassCalls === 1 &&
  streetModeState.shadows === true &&
  streetModeState.drawCalls > 0 &&
  streetModeState.drawCalls < 250 &&
  streetModeState.triangles > 0 &&
  streetModeState.lodLevel === "far" &&
  streetModeState.coarseDetailVisible === false &&
  streetModeState.fineDetailVisible === false &&
  streetModeState.lodMode === "spatial_chunk_tri_tier" &&
  streetModeState.totalFineChunks >= 2 &&
  streetModeState.activeFineChunks === 0 &&
  nearWindowState.lodLevel === "near" &&
  nearWindowState.coarseDetailVisible === true &&
  nearWindowState.fineDetailVisible === true &&
  nearWindowState.activeFineChunks > 0 &&
  nearWindowState.activeFineChunks < nearWindowState.totalFineChunks &&
  nearWindowState.drawCalls > 0 &&
  nearWindowState.drawCalls < 250 &&
  nearWindowState.triangles > 0 &&
  midCameraSet === true &&
  midLodState.lodLevel === "mid" &&
  midLodState.coarseDetailVisible === true &&
  midLodState.fineDetailVisible === false &&
  midLodState.activeFineChunks === 0 &&
  midLodState.drawCalls > 0 &&
  midLodState.drawCalls < 250 &&
  fpsSamples.length === 5 &&
  fpsSamples.every((value) => Number.isFinite(value) && value > 0) &&
  medianFps > 0 &&
  renderProfileNote.includes("程序化视觉表现") &&
  renderMetricsText.startsWith("性能指标：") &&
  !renderMetricsText.includes("等待") &&
  streetUnknownDefaultHiddenMeshes === 59 &&
  streetUnknownDefaultState.unknownPreviewVisible === false &&
  hiddenUnknownMeshes === 59 &&
  visibleBatchesUnknownOff === visibleBatchesBeforeUnknownInspection &&
  visibleBatchesUnknownOn === visibleBatchesBeforeUnknownInspection + 2 &&
  unknownOffState.unknownPreviewVisible === false &&
  hiddenUnknownMeshesRestored === 0 &&
  unknownOnState.unknownPreviewVisible === true &&
  dataModeRestoredState.profile === "data" &&
  dataModeRestoredState.visualDetailVisible === false &&
  dataModeRestoredState.unknownPreviewVisible === true &&
  dataModeRestoredState.illustrativeLandscapeVisible === false &&
  dataModeRestoredState.streetSurfaceMode === "data_flat" &&
  dataModeRestoredState.wetOverlayVisible === false &&
  dataModeRestoredState.postFxActive === false &&
  hiddenUnknownInData === 0 &&
  streetModeRestoredState.profile === "street" &&
  streetModeRestoredState.visualDetailVisible === true &&
  streetModeRestoredState.unknownPreviewVisible === false &&
  streetModeRestoredState.illustrativeLandscapeVisible === true &&
  streetModeRestoredState.streetSurfaceMode === "two_layer_wet_street" &&
  streetModeRestoredState.wetOverlayVisible === true &&
  streetModeRestoredState.postFxActive === true &&
  hiddenUnknownStreetRestored === 59 &&
  unknownFocused === true &&
  JSON.stringify(sourceCountsAfterProfiles) === JSON.stringify(sourceCounts) &&
  visualDetailMeta.visualOnly === true &&
  visualDetailMeta.visualOrigin === "procedural_street_profile" &&
  visualDetailMeta.modifiesAuthoritativeData === false &&
  illustrativeMeta.visualOnly === true &&
  illustrativeMeta.visualOrigin === "procedural_illustrative_landscape" &&
  illustrativeMeta.modifiesAuthoritativeData === false &&
  illustrativeMeta.notSurveyed === true &&
  !dataModeImage.equals(streetModeImage);

await page.locator('input[data-layer="roads"]').click();
await page.locator('button[data-view="street"]').click();
await page.waitForTimeout(200);
await page.locator('button[data-view="bird"]').click();
await page.waitForTimeout(400);
const rect = await page.locator("#view").boundingBox();
const points = await page.evaluate(() => window.__wensan3d.buildingScreenPoints());
let propertyPanel = "";
for (const point of points.slice(0, 40)) {
  await page.mouse.click(rect.x + point.x, rect.y + point.y);
  await page.waitForTimeout(35);
  propertyPanel = (await page.locator("#properties").textContent()) ?? "";
  if (propertyPanel.includes("Building ID")) break;
}
await page.screenshot({ path: fileURLToPath(new URL("../reports/viewer_screenshot.png", import.meta.url)) });
let baiduState = "disabled-no-ak";
let baiduInitial = null;
let baiduCmabOnly = null;
let baiduOpacity = null;
let baiduOutlineOnly = null;
let baiduRoadsOff = null;
let baiduSummary = "";
if (!baiduDisabled) {
  let alertText = "";
  page.once("dialog", async (dialog) => {
    alertText = dialog.message();
    await dialog.dismiss();
  });
  await page.locator("#baidu-mode").click();
  await page.waitForFunction(
    () => typeof window.BMapGL !== "undefined" &&
      document.querySelectorAll("#baidu-map canvas").length > 0 &&
      window.__wensan3dBaidu?.getState().buildingOverlays > 0,
    undefined,
    { timeout: 30000 },
  );
  const visible = await page.locator("#baidu-map").evaluate((element) => element.classList.contains("visible"));
  baiduInitial = await page.evaluate(() => window.__wensan3dBaidu.getState());
  baiduSummary = (await page.locator("#baidu-summary").textContent()) ?? "";
  await page.locator("#baidu-overlay-opacity").evaluate((element) => {
    element.value = "0.65";
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForTimeout(100);
  baiduOpacity = await page.evaluate(() => window.__wensan3dBaidu.getState());
  await page.locator("#baidu-cmab-only").click();
  await page.waitForTimeout(100);
  baiduCmabOnly = await page.evaluate(() => window.__wensan3dBaidu.getState());
  await page.locator("#baidu-color-height").click();
  await page.waitForTimeout(100);
  baiduOutlineOnly = await page.evaluate(() => window.__wensan3dBaidu.getState());
  await page.locator("#baidu-roads-visible").click();
  await page.waitForTimeout(100);
  baiduRoadsOff = await page.evaluate(() => window.__wensan3dBaidu.getState());
  const interactiveOk =
    baiduInitial.buildingFeatures === report.counts.buildings &&
    baiduInitial.cmabBuildings === report.height.cmab_ml_estimated &&
    baiduInitial.buildingOverlays === baiduInitial.buildingPolygons &&
    baiduInitial.roadOverlays >= baiduInitial.roadFeatures &&
    baiduInitial.routeOverlays === 1 &&
    Math.abs(baiduInitial.viewCenterWgs84[0] - 120.105) < 0.01 &&
    Math.abs(baiduInitial.viewCenterWgs84[1] - 30.278) < 0.015 &&
    baiduInitial.initialZoom >= 14 &&
    baiduInitial.initialZoom <= 18 &&
    baiduOpacity.overlayOpacity === 0.65 &&
    baiduCmabOnly.buildingOverlays === baiduInitial.cmabPolygons &&
    baiduCmabOnly.buildingOverlays >= report.height.cmab_ml_estimated &&
    baiduOutlineOnly.colorByHeight === false &&
    baiduRoadsOff.roadOverlays === 0;
  baiduState = visible && !alertText && interactiveOk ? "loaded" : `failed:${alertText || "interactive-controls"}`;
  await page.locator("#offline-mode").click();
}
await browser.close();
const ok =
  stats.length >= 8 &&
  buildingCounts.features === report.counts.buildings &&
  renderInfo.shadows === true &&
  renderInfo.facadeMaterial === "MeshStandardMaterial" &&
  renderInfo.windowFrameGeometry === "solid_bars" &&
  renderInfo.buildingRenderMode === "batched" &&
  renderInfo.buildingBatchMeshes >= 8 &&
  renderInfo.buildingBatchMeshes <= 60 &&
  renderInfo.skyShader === true &&
  renderInfo.clusteredTreeCanopy === true &&
  renderInfo.environmentType === "outdoor_procedural_sky" &&
  renderInfo.illustrativeTreeInstances > 0 &&
  renderInfo.illustrativeTreeForms === 3 &&
  renderInfo.illustrativeShrubInstances > 0 &&
  renderInfo.unknownPreviewPolicy === "data_default_on_street_default_off" &&
  renderInfo.postFxPipeline === "linear_hdr_msaa4_single_pass" &&
  treeInstanceCount === report.counts.trees &&
  report.height.cmab_ml_estimated > 0 &&
  sourceCounts.CMAB === report.height.cmab_ml_estimated &&
  stats.some((item) => item.includes("CMAB估算")) &&
  cmabProperty.includes("高度可信度: B 级") &&
  cmabProperty.includes("高度许可: CC-BY-4.0") &&
  supplementalProperty.includes("名称: 金都新城25幢") &&
  supplementalProperty.includes("补充轮廓: OSM 缺失") &&
  supplementalProperty.includes("未导出百度几何或高度") &&
  compositeProperty.includes("名称: 金都新城23幢") &&
  compositeProperty.includes("凸包近似合成") &&
  compositeProperty.includes("面积加权平均（C级") &&
  visualProfileOk &&
  reviewCount === report.height.cmab_manual_review &&
  persistedOk &&
  propertyPanel.includes("Building ID") &&
  (baiduDisabled || baiduState === "loaded") &&
  issues.length === 0;
console.log(JSON.stringify({
  ok,
  stats,
  buildingCounts,
  renderInfo,
  treeInstanceCount,
  visualProfileOk,
  visualDiagnostics: {
    dataProfile: dataModeState.profile,
    streetProfile: streetModeState.profile,
    visualDetailVisible: streetModeState.visualDetailVisible,
    windowInstances: streetModeState.windowInstances,
    windowFrameInstances: streetModeState.windowFrameInstances,
    windowRevealInstances: streetModeState.windowRevealInstances,
    windowSillInstances: streetModeState.windowSillInstances,
    windowLintelInstances: streetModeState.windowLintelInstances,
    windowMullionInstances: streetModeState.windowMullionInstances,
    windowGlassVariants: streetModeState.windowGlassVariants,
    windowGlassVariantCounts: streetModeState.windowGlassVariantCounts,
    balconyInstances: streetModeState.balconyInstances,
    balconyRailInstances: streetModeState.balconyRailInstances,
    balconySideInstances: streetModeState.balconySideInstances,
    balconyDoorInstances: streetModeState.balconyDoorInstances,
    parapetInstances: streetModeState.parapetInstances,
    parapetCopingInstances: streetModeState.parapetCopingInstances,
    rooftopEquipmentInstances: streetModeState.rooftopEquipmentInstances,
    basePanelInstances: streetModeState.basePanelInstances,
    entranceInstances: streetModeState.entranceInstances,
    entranceCanopyInstances: streetModeState.entranceCanopyInstances,
    entranceStepInstances: streetModeState.entranceStepInstances,
    storefrontInstances: streetModeState.storefrontInstances,
    acUnitInstances: streetModeState.acUnitInstances,
    stringCourseInstances: streetModeState.stringCourseInstances,
    stairCoreInstances: streetModeState.stairCoreInstances,
    sunshadeInstances: streetModeState.sunshadeInstances,
    primaryStreetFacades: streetModeState.primaryStreetFacades,
    entranceStreetFacing: streetModeState.entranceStreetFacing,
    windowFrameGeometry: streetModeState.windowFrameGeometry,
    wallOpeningMode: streetModeState.wallOpeningMode,
    trueWallOpenings: streetModeState.trueWallOpenings,
    trueWallOpeningFacades: streetModeState.trueWallOpeningFacades,
    trueWallOpeningParts: streetModeState.trueWallOpeningParts,
    pickProxyMode: streetModeState.pickProxyMode,
    facadePlacementViolations: streetModeState.facadePlacementViolations,
    facadeHandednessViolations: streetModeState.facadeHandednessViolations,
    wallTriangleWindingViolations: streetModeState.wallTriangleWindingViolations,
    wallTriangleDegenerate: streetModeState.wallTriangleDegenerate,
    facadeWallTriangles: streetModeState.facadeWallTriangles,
    frontRoadOutsideCount: streetModeState.frontRoadOutsideCount,
    frontRoadNotOutsideCount: streetModeState.frontRoadNotOutsideCount,
    facadeGeometryAudit,
    facadeEvidence: {
      status: dataModeState.facadeEvidenceStatus,
      loaded: dataModeState.facadeEvidenceLoaded,
      appliedFacades: dataModeState.facadeEvidenceAppliedFacades,
      segmentsAnalyzed: dataModeState.facadeEvidenceSegmentsAnalyzed,
      detailedFallbackFacades: dataModeState.facadeEvidenceDetailedFallbackFacades,
      totalFacades: dataModeState.facadeEvidenceTotalFacades,
      fallbackFacades: dataModeState.facadeEvidenceFallbackFacades,
      importedImages: dataModeState.facadeEvidenceImportedImages,
      coverageRatio: dataModeState.facadeEvidenceCoverageRatio,
      gradeCounts: dataModeState.facadeEvidenceGradeCounts,
      surveyConclusion: dataModeState.facadeEvidenceSurveyConclusion,
      summaryText: facadeEvidenceSummaryText,
      audit: facadeEvidenceAudit,
      localAlignmentAudit,
    },
    buildingRenderMode: streetModeState.buildingRenderMode,
    buildingBatchMeshes: streetModeState.buildingBatchMeshes,
    facadeTemplateKinds: streetModeState.facadeTemplateKinds,
    facadeTemplateCounts: streetModeState.facadeTemplateCounts,
    environmentReflections: streetModeState.environmentReflections,
    environmentType: streetModeState.environmentType,
    postFxPipeline: streetModeState.postFxPipeline,
    dataPostFxActive: dataModeState.postFxActive,
    streetPostFxActive: streetModeState.postFxActive,
    streetPostFxMode: streetModeState.postFxMode,
    streetPostFxPassCalls: streetModeState.postFxPassCalls,
    postFxOffState: {
      active: postFxOffState.postFxActive,
      mode: postFxOffState.postFxMode,
      passCalls: postFxOffState.postFxPassCalls,
    },
    postFxOnState: {
      active: postFxOnState.postFxActive,
      mode: postFxOnState.postFxMode,
      passCalls: postFxOnState.postFxPassCalls,
    },
    dataSurfaceMode: dataModeState.streetSurfaceMode,
    streetSurfaceMode: streetModeState.streetSurfaceMode,
    wetOverlayVisible: streetModeState.wetOverlayVisible,
    wetOverlayPuddles: streetModeState.wetOverlayPuddles,
    wetOverlayDampPatches: streetModeState.wetOverlayDampPatches,
    wetOverlayWidthM: streetModeState.wetOverlayWidthM,
    wetOverlayHeightM: streetModeState.wetOverlayHeightM,
    wetOverlayCanvasWidth: streetModeState.wetOverlayCanvasWidth,
    wetOverlayCanvasHeight: streetModeState.wetOverlayCanvasHeight,
    routeStyle: streetModeState.routeStyle,
    streetRouteWidthM: streetModeState.streetRouteWidthM,
    dataRouteVisibility,
    streetRouteVisibility,
    illustrativeLandscapeVisible: streetModeState.illustrativeLandscapeVisible,
    illustrativeTreeInstances: streetModeState.illustrativeTreeInstances,
    illustrativeTreeForms: streetModeState.illustrativeTreeForms,
    illustrativeTreeFormCounts: streetModeState.illustrativeTreeFormCounts,
    illustrativeShrubInstances: streetModeState.illustrativeShrubInstances,
    illustrativeVergeSegments: streetModeState.illustrativeVergeSegments,
    illustrativeMeta,
    unknownPreviewPolicy: streetModeState.unknownPreviewPolicy,
    unknownOutlineInstances: streetModeState.unknownOutlineInstances,
    detailCounts: streetModeState.detailCounts,
    fps: streetModeState.fps,
    fpsSamples,
    medianFps,
    drawCalls: streetModeState.drawCalls,
    triangles: streetModeState.triangles,
    lodLevel: streetModeState.lodLevel,
    coarseDetailVisible: streetModeState.coarseDetailVisible,
    fineDetailVisible: streetModeState.fineDetailVisible,
    lodMode: streetModeState.lodMode,
    activeFineChunks: streetModeState.activeFineChunks,
    totalFineChunks: streetModeState.totalFineChunks,
    fineChunkSizeM: streetModeState.fineChunkSizeM,
    nearWindow: {
      lodLevel: nearWindowState.lodLevel,
      coarseDetailVisible: nearWindowState.coarseDetailVisible,
      fineDetailVisible: nearWindowState.fineDetailVisible,
      cameraTargetDistance: nearWindowState.cameraTargetDistance,
      drawCalls: nearWindowState.drawCalls,
      triangles: nearWindowState.triangles,
      geometries: nearWindowState.geometries,
      textures: nearWindowState.textures,
      activeFineChunks: nearWindowState.activeFineChunks,
      totalFineChunks: nearWindowState.totalFineChunks,
    },
    midLod: {
      lodLevel: midLodState.lodLevel,
      coarseDetailVisible: midLodState.coarseDetailVisible,
      fineDetailVisible: midLodState.fineDetailVisible,
      cameraBoundsDistance: midLodState.cameraBoundsDistance,
      activeFineChunks: midLodState.activeFineChunks,
      drawCalls: midLodState.drawCalls,
      triangles: midLodState.triangles,
    },
    streetUnknownDefaultHiddenMeshes,
    streetUnknownDefaultVisible: streetUnknownDefaultState.unknownPreviewVisible,
    unknownInspectionVisible: unknownInspectionState.unknownPreviewVisible,
    visibleBatchesBeforeUnknownInspection,
    visibleBatchesUnknownOff,
    visibleBatchesUnknownOn,
    unknownPreviewVisible: streetModeState.unknownPreviewVisible,
    hiddenUnknownMeshes,
    hiddenUnknownMeshesRestored,
    hiddenUnknownInData,
    hiddenUnknownStreetRestored,
    profileNote: renderProfileNote,
    metrics: renderMetricsText,
    screenshotsDiffer: !dataModeImage.equals(streetModeImage),
    visualDetailMeta,
    screenshots: [
      "reports/visual_qa/01_data_mode_bird.png",
      "reports/visual_qa/02_street_mode_bird.png",
      "reports/visual_qa/03_street_mode_detail.png",
      "reports/visual_qa/04_street_mode_street.png",
      "reports/visual_qa/05_street_facade_front.png",
      "reports/visual_qa/06_window_closeup.png",
      "reports/visual_qa/07_unknown_simplified.png",
    ],
  },
  sourceCounts,
  cmabFromReport: report.height.cmab_ml_estimated,
  supplementalFromReport: report.height.cmab_identity_reviewed_supplements,
  reviewCount,
  reviewProgressInitial,
  reviewStateInitial: {
    aoiVersionId: reviewStateInitial.aoiVersionId,
    decisionCount: reviewStateInitial.decisionCount,
    currentDecisionCount: reviewStateInitial.currentDecisionCount,
  },
  reviewTextInitial: reviewTextInitial.slice(0, 420),
  reviewPersistence: {
    persistedOk,
    acceptStatus,
    rejectStatus,
    pendingStatus,
    savedAccepted,
    decisionsBeforeReload: Object.keys(beforeReload.document?.decisions ?? {}).length,
    afterReload: {
      decisionCount: reviewStateReloaded.decisionCount,
      currentDecisionCount: reviewStateReloaded.currentDecisionCount,
      staleDecisionCount: reviewStateReloaded.staleDecisionCount,
      currentDecision: reviewStateReloaded.currentDecision,
    },
    progressAfterReload: reviewProgressReloaded,
    textAfterReload: reviewTextReloaded.slice(0, 420),
  },
  baiduDisabled,
  baiduState,
  baiduInitial,
  baiduSummary,
  baiduCmabOnly,
  baiduOpacity,
  baiduOutlineOnly,
  baiduRoadsOff,
  propertyPanel: propertyPanel.slice(0, 280),
  cmabProperty: cmabProperty.slice(0, 520),
  supplementalProperty: supplementalProperty.slice(0, 620),
  compositeProperty: compositeProperty.slice(0, 760),
  issues,
}, null, 2));
if (!ok) process.exit(1);
