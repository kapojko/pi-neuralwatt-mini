/**
 * pi-neuralwatt-mini: Pi provider extension for Neuralwatt
 * (https://api.neuralwatt.com), an OpenAI-compatible gateway.
 *
 * It registers the `neuralwatt` provider and nothing else: no quota commands,
 * no flex-mode switching, no settings panels, no TUI components. The model
 * catalog comes from `GET /v1/models`, mapped onto Pi's model definitions and
 * kept as a snapshot so an offline start still has models.
 *
 * Provider protocol:
 *   GET  <base>/v1/models            — catalog (id, metadata.pricing/capabilities/limits/reasoning)
 *   POST <base>/v1/chat/completions  — OpenAI-compatible chat completions
 *
 * Auth: the credential stored by `/login neuralwatt`, else $NEURALWATT_API_KEY,
 * else the anonymous placeholder "-" (pi-ai rejects an empty key; gateways
 * ignore the header for anonymous access).
 */
import {
  createProvider,
  type ApiKeyCredential,
  type Model,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BASELINE_MODELS, type ApiCatalogModel } from "./catalog.generated.ts";

const PROVIDER_ID = "neuralwatt";
const PROVIDER_NAME = "Neuralwatt";
const DEFAULT_BASE_URL = "https://api.neuralwatt.com/v1";
const API_KEY_ENV = "NEURALWATT_API_KEY";
const BASE_URL_ENV = "NEURALWATT_BASE_URL";
/** The anonymous placeholder: pi-ai rejects an empty key before dispatch. */
const ANONYMOUS_KEY = "-";
const REQUEST_TIMEOUT_MS = 15_000;
/** How long a published catalog is used without asking the API again. */
const CATALOG_TTL_MS = 4 * 60 * 60 * 1000;
const REQUEST_HEADERS = { Referer: "https://pi.dev", "X-Title": "pi-neuralwatt-mini" };

// ---------------------------------------------------------------------------
// The catalog as the API sends it (only what this extension reads).
// ---------------------------------------------------------------------------

/** The API's model object: the generated baseline and a live response share this shape. */
type ApiModel = ApiCatalogModel;

/** A chat model as the provider object form takes it: complete, api/provider/baseUrl included. */
type ModelDefinition = Model<"openai-completions">;

const USABLE_TASKS = ["chat", "completions"];

function isUsable(model: ApiModel): model is ApiModel {
  const meta = model.metadata;
  return (
    !!meta &&
    (!meta.capabilities.task || USABLE_TASKS.includes(meta.capabilities.task)) &&
    typeof model.max_model_len === "number" &&
    model.max_model_len > 0
  );
}

/**
 * Pi's thinking levels, enabled only where the model truly supports them.
 * `off` maps to the API's "none" when reasoning is not mandatory, else null;
 * the other levels map by identity. Without a reasoning block: `high` only.
 */
function thinkingLevelMap(reasoning: ApiModel["metadata"]["reasoning"]): Record<string, string | null> {
  const supported = new Set(reasoning?.supported_efforts ?? ["high"]);
  const mandatory = reasoning?.mandatory ?? true;
  const level = (name: string): string | null => (supported.has(name) ? name : null);
  return {
    off: !mandatory && supported.has("none") ? "none" : null,
    minimal: level("minimal"),
    low: level("low"),
    medium: level("medium"),
    high: level("high"),
    xhigh: level("xhigh"),
    max: level("max"),
  };
}

/** `max_output_tokens`, or the context window when the API sets no cap (and for a bogus 0). */
function maxTokens(limit: number | null | undefined, contextWindow: number): number {
  return !limit ? contextWindow : limit;
}

function toModelDefinition(model: ApiModel): ModelDefinition {
  const meta = model.metadata;
  const definition: ModelDefinition = {
    id: model.id,
    name: meta.display_name || model.id,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl: baseUrl(),
    reasoning: meta.capabilities.reasoning,
    input: meta.capabilities.vision ? ["text", "image"] : ["text"],
    cost: {
      input: meta.pricing.input_per_million,
      output: meta.pricing.output_per_million,
      cacheRead: meta.pricing.cached_input_per_million ?? 0,
      cacheWrite: meta.pricing.cached_output_per_million ?? 0,
    },
    contextWindow: model.max_model_len,
    maxTokens: maxTokens(meta.limits.max_output_tokens, model.max_model_len),
    // vLLM's OpenAI surface: no developer role, and the output cap is `max_tokens`.
    compat: { supportsDeveloperRole: meta.capabilities.developer_role, maxTokensField: "max_tokens" },
  };
  if (meta.capabilities.reasoning) definition.thinkingLevelMap = thinkingLevelMap(meta.reasoning);
  return definition;
}

/**
 * Stamps a model into a complete `Model<"openai-completions">`.
 *
 * Models reach us in three shapes: our own baseline (complete), our own
 * published catalog (complete), and — when another Neuralwatt provider such as
 * `@aliou/pi-neuralwatt` is (or was) installed — that package's catalog, which
 * is a model *config*: no `api`, no `provider`, no `baseUrl`, and classifier
 * entries among the chat ones. Pi publishes whatever `fetchModels` returns and
 * a model without `provider` crashes its model selector
 * (`a.provider.localeCompare` of undefined), so every model is stamped here,
 * and one that cannot be (no id, no context window, not a chat model) is
 * dropped rather than published.
 */
function stamp(model: unknown): ModelDefinition | undefined {
  if (!model || typeof model !== "object") return undefined;
  const candidate = model as Record<string, unknown>;
  const id = typeof candidate.id === "string" ? candidate.id : undefined;
  if (!id) return undefined;
  if (typeof candidate.type === "string" && candidate.type !== "chat") return undefined;
  const contextWindow =
    typeof candidate.contextWindow === "number" && candidate.contextWindow > 0 ? candidate.contextWindow : 0;
  if (contextWindow === 0) return undefined;

  const cost = (candidate.cost ?? {}) as Partial<ModelDefinition["cost"]>;
  const input =
    Array.isArray(candidate.input) && candidate.input.length > 0
      ? (candidate.input as ModelDefinition["input"])
      : (["text"] as ModelDefinition["input"]);
  return {
    ...(candidate as object),
    id,
    name: typeof candidate.name === "string" && candidate.name ? candidate.name : id,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl: baseUrl(),
    input,
    cost: {
      input: cost.input ?? 0,
      output: cost.output ?? 0,
      cacheRead: cost.cacheRead ?? 0,
      cacheWrite: cost.cacheWrite ?? 0,
    },
    contextWindow,
    maxTokens:
      typeof candidate.maxTokens === "number" && candidate.maxTokens > 0 ? candidate.maxTokens : contextWindow,
  } as ModelDefinition;
}

export function stampModel(model: unknown): ModelDefinition | undefined {
  return stamp(model);
}

/** Stamped models, one per id. */
function stamped(models: readonly unknown[]): ModelDefinition[] {
  const byId = new Map<string, ModelDefinition>();
  for (const model of models) {
    const definition = stamp(model);
    if (definition) byId.set(definition.id, definition);
  }
  return [...byId.values()];
}

// ---------------------------------------------------------------------------
// Auth, base URL
// ---------------------------------------------------------------------------

function baseUrl(): string {
  const configured = process.env[BASE_URL_ENV]?.trim();
  return (configured || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function keyOf(credential: ApiKeyCredential | undefined): string | undefined {
  const stored = credential?.type === "api_key" ? credential.key?.trim() : undefined;
  return stored || process.env[API_KEY_ENV]?.trim() || undefined;
}

function authorizationHeaders(key: string | undefined): Record<string, string> {
  return key && key !== ANONYMOUS_KEY ? { Authorization: `Bearer ${key}` } : {};
}

/** `GET /v1/models`, with the credential the refresh context carries. */
async function fetchCatalog(
  key: string | undefined,
  signal: AbortSignal,
): Promise<ModelDefinition[]> {
  const signalWithDeadline = AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), signal]);
  const response = await fetch(`${baseUrl()}/models`, {
    headers: { ...authorizationHeaders(key), ...REQUEST_HEADERS },
    signal: signalWithDeadline,
  });
  if (!response.ok) {
    throw new Error(`GET ${baseUrl()}/models failed: ${response.status} ${response.statusText}`);
  }
  const body = (await response.json()) as { data?: ApiModel[] };
  if (!Array.isArray(body.data)) throw new Error(`GET ${baseUrl()}/models returned no data array`);
  return body.data.filter(isUsable).map(toModelDefinition);
}

// ---------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------

function createNeuralwattProvider() {
  return createProvider({
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    baseUrl: baseUrl(),
    headers: REQUEST_HEADERS,
    models: stamped(BASELINE_MODELS.filter(isUsable).map(toModelDefinition)),
    api: openAICompletionsApi(),
    auth: {
      apiKey: {
        name: `${PROVIDER_NAME} API key`,
        login: async (interaction) => {
          const key = (
            await interaction.prompt({ type: "secret", message: "Enter Neuralwatt API key" })
          )?.trim();
          if (!key) throw new Error("An API key is required");
          // Fail the login rather than store a key that does not work.
          await fetchCatalog(key, interaction.signal);
          interaction.notify({ type: "info", message: `${PROVIDER_NAME} configured. Models are available now.` });
          return { type: "api_key", key } satisfies ApiKeyCredential;
        },
        check: async ({ credential, signal }) => {
          signal.throwIfAborted();
          if (keyOf(credential as ApiKeyCredential | undefined)) {
            return { type: "api_key", source: "stored credential" };
          }
          // Anonymous: the gateway serves a public catalog, so the provider is usable without a key.
          return { type: "api_key", source: "anonymous" };
        },
        resolve: async ({ credential, signal }) => {
          signal.throwIfAborted();
          const key = keyOf(credential as ApiKeyCredential | undefined);
          return {
            auth: { apiKey: key ?? ANONYMOUS_KEY },
            source: key ? (credential ? "stored credential" : API_KEY_ENV) : "anonymous",
          };
        },
      },
    },
    /**
     * Pi calls this when provider models are refreshed. createProvider has
     * already restored the published catalog into `context.stored`; what this
     * returns replaces it, transactionally. Nothing is fetched before the
     * published catalog is `CATALOG_TTL_MS` old, so a refresh costs a network
     * round trip at most once per TTL (or when Pi is told to force one).
     */
    fetchModels: async (context) => {
      context.signal.throwIfAborted();
      // (Whatever the store holds is re-stamped: another Neuralwatt package may have written it.)
      const stored = stamped(Array.isArray(context.stored?.models) ? context.stored.models : []);
      const publishedAt = context.stored?.checkedAt ?? 0;
      if (stored.length > 0 && !context.force && Date.now() - publishedAt < CATALOG_TTL_MS) {
        return stored;
      }
      if (!context.allowNetwork) return stored;
      try {
        const key = context.credential?.type === "api_key" ? context.credential.key : undefined;
        const models = stamped(await fetchCatalog(key, context.signal));
        return models.length > 0 ? models : stored;
      } catch (error) {
        if (context.signal.aborted) throw error;
        return stored; // (Offline, or the API is down: keep what we had.)
      }
    },
  });
}

export default function neuralwattMini(pi: ExtensionAPI): void {
  pi.registerProvider(createNeuralwattProvider());

  /**
   * Keep the catalog current without costing a start: the refresh runs in the
   * background, only when this session uses a Neuralwatt model, and
   * `fetchModels` skips the network while the published catalog is fresh.
   */
  pi.on("session_start", (_event, ctx) => {
    if (ctx.model?.provider !== PROVIDER_ID) return;
    void ctx.modelRegistry
      .refresh({ providers: [PROVIDER_ID], allowNetwork: true, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      .catch(() => undefined);
  });
}