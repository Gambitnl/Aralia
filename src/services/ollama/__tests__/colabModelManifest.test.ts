/**
 * ============================================================================
 * UNIT TESTS FOR COLAB OLLAMA MODEL MANIFEST & PROFILE RESOLVER
 * ============================================================================
 *
 * WHAT THIS FILE TESTS:
 * - Validating `aralia-colab-llm-manifest-v1` manifests from Colab Track 2.
 * - Preserving structured `'json'` format flags from `DEFAULT_TASK_PROFILES`
 *   when resolving per-`TaskType` overrides.
 * - Generating valid Ollama `Modelfile` scripts from exported GGUF entries.
 * - Rejecting bad schemaVersion, unknown TaskTypes, and incomplete params.
 * ============================================================================
 */

import { describe, expect, it } from 'vitest';
import {
  COLAB_OLLAMA_MANIFEST_SCHEMA,
  buildOllamaModelfile,
  parseColabModelManifest,
  resolveColabTaskProfileOverrides,
} from '../colabModelManifest';

const SAMPLE_MANIFEST = {
  schemaVersion: COLAB_OLLAMA_MANIFEST_SCHEMA,
  generatedAt: '2026-12-15T12:00:00Z',
  gpuTier: 'L4-24GB',
  models: [
    {
      ollamaTag: 'aralia-dialogue-qwen7b:q4_k_m',
      baseModel: 'Qwen/Qwen2.5-7B-Instruct',
      quantization: 'Q4_K_M',
      ggufFilename: 'aralia-dialogue-qwen7b-q4_k_m.gguf',
      category: 'dialogue',
      taskTypes: ['npc_dialogue', 'companion_banter'],
      systemPrompt: 'Stay strictly grounded in the supplied town facts.',
      params: {
        temperature: 0.38,
        topP: 0.9,
        repeatPenalty: 1.08,
        numCtx: 4096,
        numPredict: 110,
      },
      evalMetrics: {
        jsonCompliance: 0.97,
        averageLatencyMs: 215,
        loreFaithfulness: 0.95,
      },
    },
    {
      ollamaTag: 'aralia-structured-qwen7b:q8_0',
      baseModel: 'Qwen/Qwen2.5-7B-Instruct',
      quantization: 'Q8_0',
      category: 'utility',
      taskTypes: ['fact_extraction', 'harvest_loot'],
      params: {
        temperature: 0.2,
        topP: 0.8,
        repeatPenalty: 1.05,
        numCtx: 4096,
        numPredict: 256,
      },
    },
  ],
};

describe('colabModelManifest', () => {
  it('parses valid manifests and resolves TaskProfile overrides preserving JSON mode', () => {
    const manifest = parseColabModelManifest(SAMPLE_MANIFEST);
    expect(manifest.models).toHaveLength(2);

    const overrides = resolveColabTaskProfileOverrides(manifest);
    expect(overrides.npc_dialogue?.params.temperature).toBe(0.38);
    expect(overrides.npc_dialogue?.format).toBeUndefined();
    // companion_banter keeps its canonical format: 'json' from taskProfiles.ts
    expect(overrides.companion_banter?.format).toBe('json');
    expect(overrides.fact_extraction?.format).toBe('json');
    expect(overrides.harvest_loot?.params.numPredict).toBe(256);

    const modelfile = buildOllamaModelfile(manifest.models[0], {
      ggufPath: '/models/aralia-dialogue.gguf',
    });
    expect(modelfile).toContain('FROM /models/aralia-dialogue.gguf');
    expect(modelfile).toContain('PARAMETER temperature 0.38');
    expect(modelfile).toContain('SYSTEM """Stay strictly grounded in the supplied town facts."""');
  });

  it('rejects bad schema versions, unknown TaskTypes, and incomplete params', () => {
    expect(() =>
      parseColabModelManifest({ ...SAMPLE_MANIFEST, schemaVersion: 'wrong-v0' }),
    ).toThrow(/schemaVersion/);

    expect(() =>
      parseColabModelManifest({
        ...SAMPLE_MANIFEST,
        models: [{ ...SAMPLE_MANIFEST.models[0], taskTypes: ['invented_task'] }],
      }),
    ).toThrow(/unknown TaskType/);

    expect(() =>
      parseColabModelManifest({
        ...SAMPLE_MANIFEST,
        models: [{ ...SAMPLE_MANIFEST.models[0], params: { temperature: 0.5 } }],
      }),
    ).toThrow(/incomplete sampling params/);
  });
});
