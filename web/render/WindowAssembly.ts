import * as THREE from "three";

/**
 * Unit window reveal liner: 0.10 m depth from the outer lip to the inner opening.
 * V1 applies this shell to the solid facade rather than cutting a boolean hole in the wall:
 * outer opening 1×1, inner opening 0.82×0.82, glass recessed 9.9 cm behind the outer lip.
 */
export function createWindowRevealGeometry(): THREE.BufferGeometry {
  const outer = 0.5;
  const inner = 0.41;
  const frontZ = 0.05;
  const backZ = -0.05;
  const positions = [
    -outer, -outer, frontZ,
    outer, -outer, frontZ,
    outer, outer, frontZ,
    -outer, outer, frontZ,
    -inner, -inner, backZ,
    inner, -inner, backZ,
    inner, inner, backZ,
    -inner, inner, backZ,
  ];
  const indices: number[] = [];
  for (let side = 0; side < 4; side++) {
    const next = (side + 1) % 4;
    indices.push(side, next, 4 + next, side, 4 + next, 4 + side);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function createWindowRevealMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: "#545a58",
    roughness: 0.93,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
}

export function createWindowFrameMaterial(): THREE.MeshStandardMaterial {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d")!;
  context.clearRect(0, 0, 64, 64);
  context.fillStyle = "#364146";
  context.fillRect(0, 0, 64, 64);
  context.clearRect(8, 8, 48, 48);
  context.strokeStyle = "rgba(222,230,231,.34)";
  context.lineWidth = 1.5;
  context.strokeRect(1, 1, 62, 62);
  context.strokeStyle = "rgba(15,20,22,.42)";
  context.strokeRect(8, 8, 48, 48);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({
    map,
    roughness: 0.48,
    metalness: 0.3,
    transparent: true,
    alphaTest: 0.25,
    side: THREE.DoubleSide,
  });
}

export function createWindowGlassMaterial(): THREE.MeshPhysicalMaterial {
  // Architectural glass is a dielectric, not a metal. Clearcoat plus PMREM environment
  // reflection gives visible highlights while keeping metalness at zero.
  return new THREE.MeshPhysicalMaterial({
    color: "#6f909e",
    roughness: 0.13,
    metalness: 0.0,
    clearcoat: 0.62,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.55,
    ior: 1.5,
    reflectivity: 0.62,
    emissive: "#13232b",
    emissiveIntensity: 0.045,
    side: THREE.DoubleSide,
  });
}
