/**
 * Downloads the pretrained Apache-2.0 Neural Deformable Optimizer (NeDO) checkpoint
 * from `github.com/zhojyu/nedo` (`checkpoints/2026-12-05.pt`) and converts its
 * 24 PyTorch Float32 tensors into a compact browser-ready binary file
 * (`public/models/cloth/nedo_weights_9d.bin`).
 *
 * Why a separate binary file: browsers cannot natively parse Python `pickle`
 * metadata inside `.pt` archives without shipping Python/PyTorch. PyTorch stores
 * each tensor's raw IEEE-754 little-endian Float32 buffer uncompressed inside a
 * standard ZIP container (`archive/data/0` .. `archive/data/23`), so this script
 * extracts and verifies those exact 113,574 floats with a 16-byte header.
 *
 * Called manually via: `node scripts/export-nedo-weights.mjs`
 * Outputs: `public/models/cloth/nedo_weights_9d.bin`
 */

import fs from 'node:fs';
import path from 'node:path';

// ============================================================================
// CONFIGURATION & TENSOR LAYOUT SPECIFICATION
// ============================================================================
// Expected tensor lengths in exact pickle storage order (`archive/data/0..23`)
// matching `LearnedOptimizer(width=96, depth=1, initial_scale=1e-4)` in
// `nedo/nn/network.py`. Every length is verified before writing output so a
// silent upstream architecture change cannot corrupt browser inference.
// ============================================================================

const CHECKPOINT_URL = 'https://raw.githubusercontent.com/zhojyu/nedo/main/checkpoints/2026-12-05.pt';
const OUTPUT_PATH = path.resolve('public/models/cloth/nedo_weights_9d.bin');

const EXPECTED_TENSORS = [
  { name: 'input_encoder.0.weight', floats: 96 * 9 },
  { name: 'input_encoder.0.bias', floats: 96 },
  { name: 'input_encoder.2.weight', floats: 96 * 96 },
  { name: 'input_encoder.2.bias', floats: 96 },
  { name: 'blocks.0.norm1.weight', floats: 96 },
  { name: 'blocks.0.norm1.bias', floats: 96 },
  { name: 'blocks.0.projection.weight', floats: 96 * 96 },
  { name: 'blocks.0.projection.bias', floats: 96 },
  { name: 'blocks.0.norm2.weight', floats: 96 },
  { name: 'blocks.0.norm2.bias', floats: 96 },
  { name: 'blocks.0.mlp.0.weight', floats: 384 * 96 },
  { name: 'blocks.0.mlp.0.bias', floats: 384 },
  { name: 'blocks.0.mlp.2.weight', floats: 96 * 384 },
  { name: 'blocks.0.mlp.2.bias', floats: 96 },
  { name: 'output_norm.weight', floats: 96 },
  { name: 'output_norm.bias', floats: 96 },
  { name: 'direction_head.0.weight', floats: 96 * 96 },
  { name: 'direction_head.0.bias', floats: 96 },
  { name: 'direction_head.2.weight', floats: 3 * 96 },
  { name: 'direction_head.2.bias', floats: 3 },
  { name: 'scale_head.0.weight', floats: 96 * 96 },
  { name: 'scale_head.0.bias', floats: 96 },
  { name: 'scale_head.2.weight', floats: 3 * 96 },
  { name: 'scale_head.2.bias', floats: 3 },
];

// ============================================================================
// ZIP ARCHIVE PARSER FOR PYTORCH `.pt` CONTAINERS
// ============================================================================
// PyTorch writes ZIP64-free uncompressed (`STORE`) entries and records true
// byte sizes in the central directory at the end of the archive. Reading the
// central directory guarantees exact offsets even when data descriptors are used.
// ============================================================================

function parseZipEntries(buf) {
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocdOff = buf.lastIndexOf(eocdSig);
  if (eocdOff < 0) {
    throw new Error('Could not find ZIP End-of-Central-Directory record in checkpoint');
  }

  const entryCount = buf.readUInt16LE(eocdOff + 10);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  const entries = new Map();

  let p = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error(`Invalid central directory header signature at offset ${p}`);
    }
    const compressionMethod = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localHeaderOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');

    // Local file headers can have a different extra-field length than central directory headers.
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const data = buf.subarray(dataStart, dataStart + compressedSize);

    entries.set(name, { compressionMethod, compressedSize, uncompressedSize, data });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

// ============================================================================
// MAIN EXTRACTION & BINARY WRITER
// ============================================================================

async function main() {
  console.log(`Fetching pretrained NeDO checkpoint from ${CHECKPOINT_URL}...`);
  const resp = await fetch(CHECKPOINT_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch checkpoint: HTTP ${resp.status} ${resp.statusText}`);
  }
  const zipBuf = Buffer.from(await resp.arrayBuffer());
  console.log(`Downloaded ${zipBuf.length.toLocaleString()} bytes.`);

  const entries = parseZipEntries(zipBuf);
  const byteOrder = entries.get('archive/byteorder')?.data?.toString('utf8')?.trim();
  if (byteOrder && byteOrder !== 'little') {
    throw new Error(`Unsupported PyTorch archive byteorder: ${byteOrder}`);
  }

  const totalFloats = EXPECTED_TENSORS.reduce((acc, t) => acc + t.floats, 0);
  const outBuf = Buffer.alloc(16 + totalFloats * 4);

  // Write the 16-byte header: ASCII 'NEDO', format version 1, width 96, depth 1.
  outBuf.write('NEDO', 0, 'ascii');
  outBuf.writeUInt32LE(1, 4);
  outBuf.writeUInt32LE(96, 8);
  outBuf.writeUInt32LE(1, 12);

  let floatCursor = 0;
  for (let i = 0; i < EXPECTED_TENSORS.length; i++) {
    const spec = EXPECTED_TENSORS[i];
    const key = `archive/data/${i}`;
    const entry = entries.get(key);
    if (!entry) {
      throw new Error(`Missing tensor entry ${key} (${spec.name}) in checkpoint archive`);
    }
    if (entry.compressionMethod !== 0) {
      throw new Error(`Tensor ${key} uses compression method ${entry.compressionMethod}; expected STORE (0)`);
    }
    const expectedBytes = spec.floats * 4;
    if (entry.uncompressedSize !== expectedBytes || entry.data.length !== expectedBytes) {
      throw new Error(
        `Tensor ${key} (${spec.name}) size mismatch: expected ${expectedBytes} bytes, got ${entry.uncompressedSize}`,
      );
    }

    // Validate every float before writing so NaNs or infinities fail immediately.
    for (let j = 0; j < spec.floats; j++) {
      const val = entry.data.readFloatLE(j * 4);
      if (!Number.isFinite(val)) {
        throw new Error(`Non-finite float at ${key}[${j}] (${spec.name})`);
      }
      outBuf.writeFloatLE(val, 16 + (floatCursor + j) * 4);
    }
    floatCursor += spec.floats;
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, outBuf);
  console.log(
    `Exported ${EXPECTED_TENSORS.length} tensors (${totalFloats.toLocaleString()} floats, ${outBuf.length.toLocaleString()} bytes) -> ${OUTPUT_PATH}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
