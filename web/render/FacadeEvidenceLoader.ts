import * as THREE from "three";
import type { FacadeSegment } from "./FacadeOrientationAnalyzer";
import type { FacadeEvidenceAlignment } from "./FacadeTextureProjector";

export type FacadeEvidenceGrade = "A" | "B" | "C";

export type FacadeEvidenceRecord = {
  binding_id: string;
  building_id: string;
  facade_id: string;
  facade_key: string;
  part_index: number;
  grade: FacadeEvidenceGrade;
  evidence_method: string;
  verification_status: string;
  confidence: string;
  license: string;
  license_ok: boolean;
  author?: string | null;
  source_url?: string | null;
  attribution?: string | null;
  authorization_reference?: string | null;
  source_provider?: string | null;
  source_type?: string;
  fusion_id?: string | null;
  source_images?: string[];
  captured_at?: string | null;
  source_image_id: string;
  rectification_id: string;
  texture: string;
  texture_sha256: string;
  output_size: [number, number];
  metric_aspect: number;
  occlusion_ratio: number;
  orientation_deg: number;
  outward_east: number;
  outward_north: number;
  tangent_east: number;
  tangent_north: number;
  alignment?: FacadeEvidenceAlignment | null;
};

export type FacadeEvidenceManifest = {
  schema_version: number;
  generated_at: string;
  aoi_version_id?: string | null;
  policy?: Record<string, unknown>;
  summary: {
    buildings_total: number;
    facades_total: number;
    evidence_facades: number;
    fallback_facades: number;
    coverage_ratio: number;
    facade_grade_counts: Record<string, number>;
    imported_images: number;
    public_source_survey_conclusion?: string | null;
  };
  evidence: FacadeEvidenceRecord[];
};

export type LoadedFacadeEvidence = {
  record: FacadeEvidenceRecord;
  texture: THREE.Texture;
  material: THREE.MeshBasicMaterial;
};

export type FacadeEvidenceState = {
  status: "loaded" | "empty" | "missing" | "error";
  manifest: FacadeEvidenceManifest | null;
  loaded: LoadedFacadeEvidence[];
  error?: string;
};

const ALLOWED_LICENSES = new Set([
  "project_owned",
  "licensed_third_party_derivative",
  "CC0-1.0",
  "CC-BY-4.0",
  "CC-BY-SA-4.0",
]);
const ALLOWED_VERIFICATION = new Set(["reviewed", "verified", "limited_projection"]);

export function isFacadeEvidenceUsable(record: Partial<FacadeEvidenceRecord> | null | undefined): boolean {
  if (!record) return false;
  if (!["A", "B", "C"].includes(String(record.grade))) return false;
  if (record.license_ok !== true) return false;
  if (!ALLOWED_LICENSES.has(String(record.license))) return false;
  if (!ALLOWED_VERIFICATION.has(String(record.verification_status))) return false;
  if (!record.texture || typeof record.texture !== "string") return false;
  if (!(record.texture.startsWith("/data/facade_evidence/") || record.texture.startsWith("data:image/"))) {
    return false;
  }
  return Boolean(record.building_id && record.facade_key && record.binding_id);
}

function emptyManifest(): FacadeEvidenceManifest {
  return {
    schema_version: 1,
    generated_at: new Date(0).toISOString(),
    summary: {
      buildings_total: 0,
      facades_total: 0,
      evidence_facades: 0,
      fallback_facades: 0,
      coverage_ratio: 0,
      facade_grade_counts: { A: 0, B: 0, C: 0, D: 0 },
      imported_images: 0,
      public_source_survey_conclusion: "not_run",
    },
    evidence: [],
  };
}

export function emptyFacadeEvidenceState(status: FacadeEvidenceState["status"] = "empty"): FacadeEvidenceState {
  return { status, manifest: emptyManifest(), loaded: [] };
}

export type LocalAlignmentOverride = {
  building_id: string;
  facade_key: string;
  part_index?: number;
  alignment?: FacadeEvidenceAlignment;
};

export function applyLocalAlignmentOverrides(
  document: FacadeEvidenceManifest,
  overrides: Record<string, LocalAlignmentOverride> | null | undefined,
): FacadeEvidenceManifest {
  if (!overrides) return document;
  return {
    ...document,
    evidence: (document.evidence ?? []).map((record) => {
      const override = overrides[record.binding_id];
      if (!override || !override.building_id || !override.facade_key) return record;
      return {
        ...record,
        building_id: override.building_id,
        facade_key: override.facade_key,
        part_index: Number.isInteger(override.part_index) ? Number(override.part_index) : record.part_index,
        alignment: override.alignment ?? record.alignment,
      };
    }),
  };
}

function createEvidenceMaterial(
  texture: THREE.Texture,
  anisotropy: number,
  record: FacadeEvidenceRecord,
): THREE.MeshBasicMaterial {
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.flipY = true;
  texture.anisotropy = Math.min(8, Math.max(1, anisotropy));
  texture.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({
    name: `facade_evidence_${record.building_id}_${record.facade_key}`,
    map: texture,
    color: "#ffffff",
    side: THREE.FrontSide,
    toneMapped: true,
  });
  material.userData.evidence = {
    bindingId: record.binding_id,
    grade: record.grade,
    license: record.license,
    sourceImageId: record.source_image_id,
    verificationStatus: record.verification_status,
    visualOnly: false,
    modifiesAuthoritativeData: false,
  };
  return material;
}

/**
 * Pure document loader, separated from fetch so browser tests can exercise the same license
 * gate and texture/material construction with an in-memory evidence document.
 */
export async function loadFacadeEvidenceDocument(
  document: FacadeEvidenceManifest,
  anisotropy: number,
  textureLoader: THREE.TextureLoader = new THREE.TextureLoader(),
): Promise<FacadeEvidenceState> {
  const loaded: LoadedFacadeEvidence[] = [];
  for (const record of document.evidence ?? []) {
    if (!isFacadeEvidenceUsable(record)) continue;
    try {
      const texture = await textureLoader.loadAsync(record.texture);
      const material = createEvidenceMaterial(texture, anisotropy, record);
      loaded.push({ record, texture, material });
    } catch (error) {
      console.warn(`Facade evidence texture failed to load: ${record.texture}`, error);
    }
  }
  return {
    status: loaded.length ? "loaded" : "empty",
    manifest: document,
    loaded,
  };
}

export async function loadFacadeEvidence(
  anisotropy: number,
  url = "/data/facade_evidence.json",
): Promise<FacadeEvidenceState> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return emptyFacadeEvidenceState("missing");
    const document = (await response.json()) as FacadeEvidenceManifest;
    let overridden = document;
    try {
      const local = await fetch("/__wensan_local_alignments", { cache: "no-store" });
      if (local.ok) {
        const payload = (await local.json()) as {
          alignments?: Record<string, { building_id?: string; facade_key?: string; part_index?: number; alignment?: FacadeEvidenceAlignment }>;
        };
        overridden = applyLocalAlignmentOverrides(
          document,
          payload.alignments as Record<string, LocalAlignmentOverride> | undefined,
        );
      }
    } catch {
      // Static production hosting has no local alignment endpoint; manifest remains authoritative.
    }
    return await loadFacadeEvidenceDocument(overridden, anisotropy);
  } catch (error) {
    const state = emptyFacadeEvidenceState("error");
    state.error = String(error);
    return state;
  }
}

function outwardDot(record: FacadeEvidenceRecord, facade: FacadeSegment): number {
  return record.outward_east * facade.outward[0] + record.outward_north * facade.outward[1];
}

/**
 * Evidence lookup is intentionally conservative: front/rear match by role; side_N must also
 * match outward normal within ~14 degrees. A/B/C photos always take precedence over procedural
 * windows/balconies/AC on that facade.
 */
export function findFacadeEvidence(
  state: FacadeEvidenceState,
  buildingId: string,
  partIndex: number,
  facade: FacadeSegment,
): LoadedFacadeEvidence | null {
  for (const item of state.loaded) {
    const record = item.record;
    if (record.building_id !== buildingId) continue;
    if (Number(record.part_index ?? 0) !== partIndex) continue;
    if (record.facade_key === "front" && facade.role === "front") return item;
    if (record.facade_key === "rear" && facade.role === "rear") return item;
    if (record.facade_key.startsWith("side_") && facade.role === "side" && outwardDot(record, facade) >= 0.97) {
      return item;
    }
  }
  return null;
}
