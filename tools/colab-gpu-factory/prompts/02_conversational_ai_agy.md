# Antigravity CLI (`agy`) Prompt — Track 2: Conversational AI LoRA, Eval & GGUF Export (Colab L4 / A100)

Paste this prompt into Google Colab's Antigravity CLI (`Ctrl+Shift+P -> Antigravity CLI`, or Terminal -> `agy`):

```text
Inspect /content/02_conversational_ai_lora_and_eval.ipynb on this Colab L4/A100 GPU runtime.
We are fine-tuning a lightweight RPG dialogue/prose/JSON model for Aralia's Ollama backend (`src/services/ollama/taskProfiles.ts`).

Tasks:
1. Inspect `nvidia-smi` and set quantization/sequence length for L4 (24GB -> 7B/8B QLoRA 4-bit) or A100 (40-80GB -> up to 14B QLoRA).
2. Train an Unsloth/TRL QLoRA adapter on Aralia's dialogue, lore prose, and structured JSON datasets (banter, npc_dialogue, opening_situation, fact_extraction, harvest_loot).
3. Run the evaluation harness against held-out prompts checking:
   - Strict JSON schema validity for `format: "json"` tasks
   - World-memory faithfulness on `npc_dialogue` (no hallucinated businesses/NPCs outside supplied town state)
   - Average token latency
4. Merge LoRA weights and export quantized GGUF (`Q4_K_M` and `Q8_0`) plus an Ollama `Modelfile` using Aralia's presets (dialogue temp 0.8 / top_p 0.9 / repeat_penalty 1.08 / num_ctx 4096; structured temp 0.2 / top_p 0.8 / repeat_penalty 1.05).
5. Write `aralia_llm_manifest.json` (`schemaVersion: "aralia-colab-llm-manifest-v1"`) to Google Drive and print exact eval pass rates.
```
