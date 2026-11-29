# JARVIS — AI provider evaluation (design note, 0.9.0)

Status: **design only.** No new provider is implemented, no new paid call exists, and the AI budget (D-024: USD 100
lifetime, reserve-before-spend in `gizer/ai_budget.py`) is unchanged. Any provider change needs an owner decision in
`docs/DECISIONS.md`, model ids and prices verified against the provider (D-027), and the same budget controller.

## What JARVIS needs from a model provider
1. Tool use with a JSON schema per tool and a multi-round loop (at most 6 rounds per turn), driven by our own code.
2. Streaming text to the browser.
3. Exact, provider-reported token usage per request, so `ai_budget.settle()` can reconcile the reservation.
4. A way to turn off client retries and server-side fallbacks (D-025): every billable request must be reserved first.
5. Optional image input (owner-attached screenshots).
6. Keys only in the server `.env`; nothing in the browser, database or logs.

## Candidates

| Provider | Status here | Fit | Notes |
|---|---|---|---|
| Anthropic (Messages API) | **In use** (D-024, D-025, D-027). Real API VERIFIED on Server M 2026-11-26 | Meets 1–6. Usage per request is reported; SDK retries are disabled (`max_retries=0`); no fallback is configured | Prices and model ids are configuration, checked against the live model list before first use |
| OpenAI (Chat Completions / Responses API) | Not evaluated against a live key | Has tool calling, streaming, usage reporting and image input in its public documentation (NOT VERIFIED here) | Would need its own price table and model-id verification; different tool-call message shapes. A second paid provider doubles the attack surface for keys and the work to keep cost accounting exact |
| Google Gemini API | Not evaluated against a live key | Function calling, streaming and usage metadata are documented (NOT VERIFIED here) | Same considerations as OpenAI; free-tier terms may allow provider use of prompts, which conflicts with treating research data as private (terms not reviewed) |
| Ollama (local model on Server M) | **Does not fit** | See below | No per-token cost, but no capacity |

### Why a useful local model does not fit on Server M
Server M has about **3.8 GB of RAM** and its **swap was full** when last inspected (owner report), while it already
runs PostgreSQL, the API, worker, scheduler, live process, web server and other projects (D-032 notes releases built
on the server pushed other projects into swap). A model that follows a multi-tool JSON schema reliably is in practice
a 7–8 billion parameter instruction model or larger; at 4-bit quantisation its weights alone are roughly 4–5 GB before
the context cache, which exceeds the machine's total memory. Smaller (1–3 B) models fit in memory but would compete
with the database for the same RAM and are unreliable at structured tool calling, so answers would degrade silently.
CPU-only inference would also take tens of seconds per answer. These sizes are typical published figures, not
measurements on Server M. A local model becomes reasonable only on separate hardware with enough memory, by owner
decision. (D-035 reached the same conclusion for local embeddings.)

## Recommendation
Keep Anthropic as the only provider. Do not add a second paid provider: the budget controller, price table and
verification would have to be duplicated for no capability JARVIS lacks today. Revisit if the owner wants a
fallback for availability, with the cost accounting below in place first.

## Provider-independent interface (sketch, not implemented)
The loop in `gizer/jarvis.py` would depend on this interface instead of the Anthropic SDK directly. Every adapter
must report usage exactly or refuse to run.

```python
class ModelProvider(Protocol):
    name: str                                     # "anthropic"

    def verify_models(self) -> set[str]: ...      # ids from the provider's live model list (D-027)
    def price(self, model: str) -> Price: ...     # configured, verified price; missing price -> refuse

    def stream_turn(self, *, model: str, system: str, tools: list[ToolSchema], messages: list[Message],
                    max_tokens: int, timeout_s: float) -> Iterator[TextDelta | ToolCall | Final]:
        """One request, no retries, no server-side fallback. Final carries stop_reason and Usage
        (input, output, cache read, cache write tokens) exactly as the provider reported them."""
```

* `Message`, `ToolSchema` and `ToolCall` are our own neutral shapes; each adapter converts to and from its API.
* The caller keeps today's order: `ai_budget.reserve(max_cost)` → `stream_turn` → `ai_budget.settle(usage)`;
  an adapter that cannot report usage is not allowed.
* Tools stay in `jarvis_tools.py` and run in our process whatever the provider; no provider-hosted tools, code
  execution or browsing.
* Tests would use the existing scripted fake. A scripted-provider test does not prove live behaviour.
