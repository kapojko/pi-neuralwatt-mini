# pi-neuralwatt-mini

The [Neuralwatt](https://api.neuralwatt.com) model provider for Pi, and nothing else.

A drop-in replacement for the provider part of [`@aliou/pi-neuralwatt`](https://github.com/aliou/pi-neuralwatt): same provider id
(`neuralwatt`), same base URL, same credential, so an existing `/login neuralwatt` and any `neuralwatt/<model>` choice keep working.
What it leaves out is everything that costs startup time and that a lean setup does not need: quota tabs and history, flex-mode
switching, settings panels, quota warnings, the classifier models.

Measured on Pi-Bolt 1.4.1 (Windows, JIT off), extension load per start (`pi-bolt --help`, medians of 11):

| | added per start |
|---|---:|
| `@aliou/pi-neuralwatt` 0.22.0 (4 entry points, ~250 modules) | +208 ms |
| its provider entry alone | +85 ms |
| **this extension** (24 model catalog baseline included) | **+7 ms** |

How: the provider is registered through `createProvider` from `@earendil-works/pi-ai`; the catalog ships as a generated baseline
(`catalog.generated.ts`), because Pi reads provider models from its models store rather than over the network, and a refresh
replaces it only when Pi refreshes with network access.

## Install

```sh
pi install git:github.com/kapojko/pi-neuralwatt-mini

# and, if the full package is installed, remove it — both register the provider id `neuralwatt`
pi remove npm:@aliou/pi-neuralwatt
```

Then `/login neuralwatt` if you have no stored credential for it, or set `NEURALWATT_API_KEY`. A `neuralwatt` credential already
stored in `auth.json` is picked up as it is.

## What it does

- Registers `neuralwatt`: `https://api.neuralwatt.com/v1`, OpenAI-compatible chat completions (`openai-completions`).
- Auth resolution: the stored credential, then `NEURALWATT_API_KEY`, then the anonymous placeholder `-` (Neuralwatt serves a
  public catalog, and its gateway ignores the header for anonymous access).
- Catalog: shipped as a generated baseline from `GET /v1/models` — `display_name`, the vision and reasoning capabilities,
  per-million pricing, `max_model_len` as the context window, `metadata.limits.max_output_tokens` as the output cap, and a
  thinking-level map built from `reasoning.supported_efforts` (identity; `off` is offered only when reasoning is not mandatory).
  Models that are deprecated, priced TBD, or not chat/completions are left out (24 of 27 at the time of writing).
- The catalog refreshes itself: when a session starts on a Neuralwatt model, a background refresh fetches the live catalog and
  publishes it to Pi's models store. Nothing is fetched while that store is younger than 4 hours, and a failed or offline
  refresh keeps the previous catalog. Models are therefore available on a fresh install and offline.

## Keeping the catalog current

```sh
NEURALWATT_API_KEY=nw-... node scripts/generate-catalog.mjs   # rewrites catalog.generated.ts
```

The shipped baseline only matters on a fresh install (and offline) — the background refresh normally takes over within a
session. Regenerate it when the public catalog changes, so a fresh install starts with up-to-date models.

## Differences from `@aliou/pi-neuralwatt`

- No `/quotas`, no flex-mode, no quota warnings — use the web console.
- No decision/classifier models (`typesafe-system-one`), so `classify()` falls back to Pi's default behaviour.
- No model-specific `threshold`/chat-template overrides (the full package tunes e.g. `Qwen3.8-27B`'s thinking format). If a
  reasoning model stops exposing its thinking controls, that is the place to look; open an issue with the model id.
- The base URL can be overridden with `NEURALWATT_BASE_URL` (a gateway that speaks the same API).

Running both at once is not supported (they register the same provider id), and there is a trap if you switch **from** the full
package: Pi's models store then still holds the catalog it wrote, and that catalog is model *configs* — no `api`, no `provider`,
no `baseUrl`, classifier entries among the chat ones — because it stamps them at `getModels()` time. Pi publishes whatever
`fetchModels` returns, and a model without `provider` crashes its model selector (`a.provider.localeCompare`). This extension
stamps every model it publishes, so switching over repairs such an entry on the first session; 1.0.0 did not, and that was the
crash fixed in 0.1.1.

## Development

```sh
npm install --ignore-scripts
npm run check
```

## License

MIT