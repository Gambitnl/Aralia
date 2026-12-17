/**
 * ============================================================================
 * COLAB GPU FACTORY — OLLAMA LORA / GGUF MODEL MANIFEST & PROFILE RESOLVER
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * Parses and validates `aralia-colab-llm-manifest-v1` JSON manifests exported
 * by Track 2 (`02_conversational_ai_lora_and_eval.ipynb`), resolves per-TaskType
 * sampling overrides aligned with `DEFAULT_TASK_PROFILES`, and generates ready-
 * to-import Ollama `Modelfile` definitions from the Colab export metadata.
 *
 * WHY IT EXISTS:
 * QLoRA fine-tuning + GGUF quantization happens in Google Colab on L4/A100
 * GPUs. Keeping a strict schema boundary here lets players or devs drop in a
 * quantized GGUF + manifest without drifting away from Aralia's single-model
 * routing rules (`taskProfiles.ts`) or `json` structured-output requirements.
 *
 * HOW IT CONNECTS:
 * - Aligns with: `DEFAULT_TASK_PROFILES` in `./taskProfiles.ts`
 * - Types from: `TaskProfile` / `TaskType` in `../../types/ollama.ts`
 * ============================================================================
 */

import type { TaskProfile, TaskType } from '../../types/ollama';
import { DEFAULT_TASK_PROFILES } from './taskProfiles';

export const COLAB_OLLAMA_MANIFEST_SCHEMA = 'aralia-colab-llm-manifest-v1';

export type ColabTaskCategory = TaskProfile['category'];

const ALLOWED_CATEGORIES = new Set<ColabTaskCategory>([
  'dialogue',
  'prose',
  'judgment',
  'utility',
]);

const KNOWN_TASK_TYPES = new Set<string>(Object.keys(DEFAULT_TASK_PROFILES));

export interface ColabOllamaModelEntry {
  ollamaTag: string;
  baseModel: string;
  quantization: string;
  ggufFilename?: string;
  category: ColabTaskCategory;
  taskTypes: TaskType[];
  systemPrompt?: string;
  params: {
    temperature: number;
    topP: number;
    repeatPenalty: number;
    numCtx: number;
    numPredict: number;
  };
  evalMetrics?: {
    jsonCompliance?: number;
    averageLatencyMs?: number;
    loreFaithfulness?: number;
  };
}

export interface ColabOllamaModelManifest {
  schemaVersion: typeof COLAB_OLLAMA_MANIFEST_SCHEMA;
  generatedAt?: string;
  gpuTier?: string;
  models: ColabOllamaModelEntry[];
}

// ============================================================================
// Parsing & Validation
// ============================================================================

/**
 * Validates a Track 2 Colab LLM export manifest before registering GGUF models
 * or deriving Ollama task-profile overrides.
 */
export function parseColabModelManifest(input: unknown): ColabOllamaModelManifest {
  if (!input || typeof input !== 'object') {
    throw new Error('colabModelManifest: manifest must be an object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.schemaVersion !== COLAB_OLLAMA_MANIFEST_SCHEMA) {
    throw new Error(
      `colabModelManifest: invalid schemaVersion "${String(obj.schemaVersion)}" (expected "${COLAB_OLLAMA_MANIFEST_SCHEMA}")`,
    );
  }
  if (!Array.isArray(obj.models) || obj.models.length === 0) {
    throw new Error('colabModelManifest: manifest must contain a non-empty models array');
  }

  const parsedModels: ColabOllamaModelEntry[] = obj.models.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new Error(`colabModelManifest: models[${idx}] must be an object`);
    }
    const entry = raw as Record<string, unknown>;
    if (typeof entry.ollamaTag !== 'string' || !entry.ollamaTag.trim()) {
      throw new Error(`colabModelManifest: models[${idx}] missing non-empty ollamaTag`);
    }
    if (typeof entry.baseModel !== 'string' || !entry.baseModel.trim()) {
      throw new Error(`colabModelManifest: models[${idx}] missing baseModel`);
    }
    if (typeof entry.quantization !== 'string' || !entry.quantization.trim()) {
      throw new Error(`colabModelManifest: models[${idx}] missing quantization`);
    }
    if (!ALLOWED_CATEGORIES.has(entry.category as ColabTaskCategory)) {
      throw new Error(
        `colabModelManifest: models[${idx}] unsupported category "${String(entry.category)}"`,
      );
    }
    if (!Array.isArray(entry.taskTypes) || entry.taskTypes.length === 0) {
      throw new Error(`colabModelManifest: models[${idx}] must list at least one TaskType`);
    }
    for (const taskType of entry.taskTypes) {
      if (typeof taskType !== 'string' || !KNOWN_TASK_TYPES.has(taskType)) {
        throw new Error(
          `colabModelManifest: models[${idx}] unknown TaskType "${String(taskType)}"`,
        );
      }
    }

    const params = entry.params as Record<string, unknown> | undefined;
    if (
      !params ||
      typeof params.temperature !== 'number' ||
      !Number.isFinite(params.temperature) ||
      typeof params.topP !== 'number' ||
      !Number.isFinite(params.topP) ||
      typeof params.repeatPenalty !== 'number' ||
      !Number.isFinite(params.repeatPenalty) ||
      typeof params.numCtx !== 'number' ||
      !Number.isFinite(params.numCtx) ||
      typeof params.numPredict !== 'number' ||
      !Number.isFinite(params.numPredict)
    ) {
      throw new Error(`colabModelManifest: models[${idx}] has incomplete sampling params`);
    }

    const evalMetrics =
      entry.evalMetrics && typeof entry.evalMetrics === 'object'
        ? (entry.evalMetrics as ColabOllamaModelEntry['evalMetrics'])
        : undefined;

    return {
      ollamaTag: entry.ollamaTag.trim(),
      baseModel: entry.baseModel.trim(),
      quantization: entry.quantization.trim(),
      ggufFilename:
        typeof entry.ggufFilename === 'string' && entry.ggufFilename.trim()
          ? entry.ggufFilename.trim()
          : undefined,
      category: entry.category as ColabTaskCategory,
      taskTypes: [...(entry.taskTypes as TaskType[])],
      systemPrompt:
        typeof entry.systemPrompt === 'string' && entry.systemPrompt.trim()
          ? entry.systemPrompt
          : undefined,
      params: {
        temperature: params.temperature,
        topP: params.topP,
        repeatPenalty: params.repeatPenalty,
        numCtx: Math.round(params.numCtx),
        numPredict: Math.round(params.numPredict),
      },
      evalMetrics,
    };
  });

  return {
    schemaVersion: COLAB_OLLAMA_MANIFEST_SCHEMA,
    generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : undefined,
    gpuTier: typeof obj.gpuTier === 'string' ? obj.gpuTier : undefined,
    models: parsedModels,
  };
}

// ============================================================================
// Task Profile Overrides & Ollama Modelfile Builder
// ============================================================================

/**
 * Produces per-`TaskType` `TaskProfile` overrides derived from a Colab manifest,
 * preserving each base task's `format` (such as `'json'`) from
 * `DEFAULT_TASK_PROFILES`.
 */
export function resolveColabTaskProfileOverrides(
  manifest: ColabOllamaModelManifest,
): Partial<Record<TaskType, TaskProfile>> {
  const overrides: Partial<Record<TaskType, TaskProfile>> = {};
  for (const model of manifest.models) {
    for (const taskType of model.taskTypes) {
      const baseProfile = DEFAULT_TASK_PROFILES[taskType];
      overrides[taskType] = {
        taskType,
        category: model.category,
        format: baseProfile?.format,
        params: {
          temperature: model.params.temperature,
          topP: model.params.topP,
          repeatPenalty: model.params.repeatPenalty,
          numCtx: model.params.numCtx,
          numPredict: model.params.numPredict,
        },
      };
    }
  }
  return overrides;
}

/**
 * Builds an Ollama `Modelfile` from a validated Colab GGUF model entry so the
 * exported weights can be registered with `ollama create <ollamaTag> -f Modelfile`.
 */
export function buildOllamaModelfile(
  entry: ColabOllamaModelEntry,
  options: { ggufPath?: string } = {},
): string {
  const ggufTarget = options.ggufPath ?? entry.ggufFilename ?? `./${entry.ollamaTag.replace(/[:/]/g, '_')}.gguf`;
  const lines = [
    `FROM ${ggufTarget}`,
    `PARAMETER temperature ${entry.params.temperature}`,
    `PARAMETER top_p ${entry.params.topP}`,
    `PARAMETER repeat_penalty ${entry.params.repeatPenalty}`,
    `PARAMETER num_ctx ${entry.params.numCtx}`,
    `PARAMETER num_predict ${entry.params.numPredict}`,
  ];
  if (entry.systemPrompt) {
    const escaped = entry.systemPrompt.replace(/"""/g, '\\"\\"\\"');
    lines.push(`SYSTEM """${escaped}"""`);
  }
  return `${lines.join('\n')}\n`;
}
