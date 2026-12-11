import assert from "node:assert/strict";
import { test } from "node:test";
import { stampModel } from "../extensions/neuralwatt-mini/index.ts";

/** A complete model, as this extension publishes it. */
const complete = {
	id: "nw-small",
	name: "Neuralwatt Small",
	api: "openai-completions",
	provider: "neuralwatt",
	baseUrl: "https://api.neuralwatt.com/v1",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
	contextWindow: 262128,
	maxTokens: 131072,
};

test("a complete model keeps its values", () => {
	const model = stampModel(complete);
	assert.equal(model?.provider, "neuralwatt");
	assert.equal(model?.api, "openai-completions");
	assert.equal(model?.name, "Neuralwatt Small");
	assert.deepEqual(model?.cost, { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 });
	assert.equal(model?.maxTokens, 131072);
});

/** What @aliou/pi-neuralwatt persists: a model config, without api/provider/baseUrl. */
const asAnotherPackageStoresIt = {
	id: "qwen-3.8-27b",
	name: "Qwen 3.8 27B",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 0.45, output: 3.2, cacheRead: 0.25, cacheWrite: 0 },
	contextWindow: 262128,
	maxTokens: 131072,
	compat: { supportsDeveloperRole: false, maxTokensField: "max_tokens" },
	thinkingLevelMap: { off: "none", high: null },
	reasoningContract: { supported_efforts: ["medium", "none"] },
};

test("a config from another Neuralwatt package is stamped, never published as it is", () => {
	const model = stampModel(asAnotherPackageStoresIt);
	// (A model without `provider` crashes Pi's model selector: a.provider.localeCompare.)
	assert.equal(model?.provider, "neuralwatt");
	assert.equal(model?.api, "openai-completions");
	assert.equal(model?.baseUrl, "https://api.neuralwatt.com/v1");
	assert.equal(model?.name, "Qwen 3.8 27B");
	// What the other package recorded is kept.
	assert.deepEqual(model?.thinkingLevelMap, { off: "none", high: null });
	assert.equal(model?.reasoning, true);
});

test("a model without a name falls back to its id", () => {
	const model = stampModel({ id: "glm-5.3", contextWindow: 1000 });
	assert.equal(model?.name, "glm-5.3");
	assert.equal(model?.maxTokens, 1000, "maxTokens defaults to the context window");
	assert.deepEqual(model?.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("classifier and image models are dropped", () => {
	assert.equal(stampModel({ ...complete, id: "bison-1", type: "classifier" }), undefined);
	assert.equal(stampModel({ ...complete, id: "an-image", type: "image" }), undefined);
	assert.notEqual(stampModel({ ...complete, type: "chat" }), undefined);
});

test("unusable entries are dropped", () => {
	assert.equal(stampModel(undefined), undefined);
	assert.equal(stampModel(null), undefined);
	assert.equal(stampModel("qwen-3.8-27b"), undefined);
	assert.equal(stampModel({ contextWindow: 1000 }), undefined, "no id");
	assert.equal(stampModel({ id: "no-window" }), undefined, "no context window");
	assert.equal(stampModel({ id: "zero-window", contextWindow: 0 }), undefined);
});