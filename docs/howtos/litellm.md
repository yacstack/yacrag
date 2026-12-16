---
title: Connect a LiteLLM proxy
summary: Point yacRag at a LiteLLM proxy for chat and embeddings, with its own virtual key, choose the chat models offered in the chat, and check that it works.
tags: [yacrag, howto, litellm, llm, embeddings]
language: en
---

# Connect a LiteLLM proxy

This guide connects an instance to a LiteLLM proxy, so chat answers, keywords, summaries, OCR and embeddings run through models you manage in one place.

yacRag speaks the OpenAI API format. LiteLLM offers it for every model it serves, so the platform needs no LiteLLM-specific setting.

## Before you start

- A LiteLLM proxy reachable from the stack, here `https://litellm.example.de`, and admin access to it (UI or master key).
- In LiteLLM at least one chat model and one embedding model. For OCR of images also a model that reads images.
- Admin access to the instance's environment (`.env` or Coolify).
- For a new instance: decide the embedding model before the first start. Its vector size is fixed at the first migration.

## Steps

### 1. Create a virtual key for the platform

Create one key for the instance in LiteLLM (UI → Virtual Keys, or the LiteLLM API) and allow only the models the platform needs:

```bash
curl -X POST https://litellm.example.de/key/generate \
  -H "Authorization: Bearer <LiteLLM master key>" \
  -H "Content-Type: application/json" \
  -d '{"key_alias": "yacrag", "models": ["<chat model>", "<embedding model>"]}'
```

- Add every chat model people should be able to pick, the embedding model and the vision model if you use OCR.
- A budget or rate limit on the key limits the whole instance.
- To see chat and embedding costs apart, create two keys and use one for `LLM_API_KEY`, the other for `EMBEDDING_API_KEY`.

The platform sends every request with this key. It does not tell LiteLLM which person asked. Keys per workspace or per person are planned, not built (README, "LLM keys (planned)").

### 2. Choose the embedding model and its size

`EMBEDDING_DIMENSIONS` must equal the number of values the model returns. The platform does not ask the model for a smaller size; a vector of another length makes the document fail.

| Example model            | `EMBEDDING_DIMENSIONS` |
| ------------------------ | ---------------------- |
| `text-embedding-3-small` | 1536                   |
| `text-embedding-3-large` | 3072                   |

The allowed range is 2 to 4000. The value is fixed at the first migration; a later change stops the start. Check the size of your model in its documentation.

### 3. Set the environment

Use the model names as LiteLLM publishes them (`model_name` in the LiteLLM config):

```bash
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://litellm.example.de/v1
LLM_API_KEY=<virtual key>
LLM_MODEL=<chat model>

EMBEDDING_PROVIDER=openai-compatible
EMBEDDING_BASE_URL=https://litellm.example.de/v1
EMBEDDING_API_KEY=<virtual key>
EMBEDDING_MODEL=<embedding model>
EMBEDDING_DIMENSIONS=1536

# Optional: OCR and image descriptions
OCR_PROVIDER=vision
VISION_MODEL=<model that reads images>
```

What each model is used for:

| Variable          | Used for                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LLM_MODEL`       | Default chat model until an admin picks another; always used for rewriting follow-up questions, keywords, summaries, document types and analytics categories |
| `EMBEDDING_MODEL` | Every chunk at ingest and every search query                                                                                                                 |
| `VISION_MODEL`    | OCR and image descriptions; empty means `LLM_MODEL`                                                                                                          |

Notes:

- Set `LLM_BASE_URL` and `EMBEDDING_BASE_URL`. Without them `openai-compatible` falls back to `http://localhost:11434/v1`.
- `OCR_PROVIDER=vision` has no effect while `LLM_PROVIDER=none`.
- Scanned PDFs without a text layer are not OCRed; only image files are.

### 4. Restart the stack

```bash
docker compose up -d --force-recreate api worker mcp web
```

In Coolify: redeploy.

### 5. Choose the chat models

Administration → Settings → Chat models (tenant admins):

1. The list comes from `GET {LLM_BASE_URL}/models`, read at most every 5 minutes. Embedding, rerank, speech, image and moderation models are left out by name.
2. "Offer every chat model of the provider" on: the chat offers every model of the list, including models added to LiteLLM later. Off: tick the models to offer.
3. Choose the default model for new chats. Empty means `LLM_MODEL`.
4. Save.

People pick the model in the chat composer when more than one is offered. Only the answer uses the chosen model; the other tasks keep `LLM_MODEL`.

LiteLLM answers `/models` with the models the key may use, so the list follows the key's allowed models.

### 6. Re-embed after changing the embedding model

Only when you change `EMBEDDING_MODEL` on an instance that already has documents:

- Same vector size: vectors of the old model are never reused, but documents are embedded again only when they are processed again. To process everything now, a tenant admin starts Administration → Keywords → "Re-tag everything". This runs a forced sync of every source, so it also costs keyword and summary calls.
- Different vector size: the instance does not start. Keep the old model, or set up a new schema and index again.

## Open WebUI in front of the same LiteLLM

If Open WebUI uses the same LiteLLM, LiteLLM sees only Open WebUI's key and cannot tell people apart. There are two options, neither decided nor tested yet:

- **User headers:** Open WebUI forwards the person's e-mail as a header (`ENABLE_FORWARD_USER_INFO_HEADERS=true`, header `X-OpenWebUI-User-Email`), and LiteLLM books usage on that end user (`general_settings.user_header_name`). One shared key stays.
- **Virtual key per person:** an Open WebUI function looks up or creates the person's key in LiteLLM and sends the request with it. Allows models and budgets per person, but needs own code and an admin key in Open WebUI.

This concerns Open WebUI's own chat. The platform's requests always run on the platform's key.

## Check

1. The key sees its models:

   ```bash
   curl https://litellm.example.de/v1/models -H "Authorization: Bearer <virtual key>"
   ```

2. Administration → Settings → Chat models lists the models; the chat composer shows the model picker.
3. A chat answer is generated text with `[n]` citations. It no longer starts with "Kein Sprachmodell konfiguriert".
4. After a sync, open a document: the chunks card shows "Embedding <model>" (workspace admins). New documents get keywords and a summary.
5. LiteLLM's usage view shows requests on the key alias `yacrag`.

## Troubleshooting

| Symptom                                                                                | Cause                                                     | Fix                                                                                 |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Start fails with `EMBEDDING_PROVIDER=hash is for development only`                     | `hash` on `staging` or `productive`                       | Set `EMBEDDING_PROVIDER=openai-compatible` and the `EMBEDDING_*` values             |
| Documents fail with `Embedding model returned N dimensions, EMBEDDING_DIMENSIONS is M` | Size does not match the model                             | On a new instance fix `EMBEDDING_DIMENSIONS`; else use a model with the stored size |
| Instance does not start after changing `EMBEDDING_DIMENSIONS`                          | The size is fixed at the first migration                  | Restore the old value                                                               |
| Chat models list shows only `LLM_MODEL`                                                | `/models` failed (log `llm.models_failed`)                | Check `LLM_BASE_URL` (with `/v1`), the key and the network path to LiteLLM          |
| Chat answers `422 model_unavailable`                                                   | Model no longer offered                                   | Tick it under Settings → Chat models, or pick another                               |
| Chat answers with passages only                                                        | `LLM_PROVIDER=none`                                       | Set `LLM_PROVIDER=openai-compatible`                                                |
| Chat shows an error after the sources                                                  | LiteLLM refused the call (key, model not allowed, budget) | Read the LiteLLM log for the key; allow the model on the key                        |
| Images get no text                                                                     | `OCR_PROVIDER` not `vision`, or model cannot read images  | Set `OCR_PROVIDER=vision` and a vision-capable `VISION_MODEL`                       |
| Search works on keywords only; log `search.embed_failed`                               | Embedding call failed at query time                       | Check `EMBEDDING_*` and the embedding model in LiteLLM                              |

## See also

- [Configuration: AI providers](../kb/03-configuration.md#ai-providers)
- [Chat, research and drafts: choosing the model](../kb/08-chat-research-drafts.md#choosing-the-model)
- [Ingest pipeline: embeddings](../kb/05-ingest-pipeline.md#embeddings)
- [Search](../kb/07-search.md)
- [Search and answers (RAG)](rag.md)
