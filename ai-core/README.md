# ai-core

Общая библиотека экосистемы для работы с языковыми моделями: LM Studio, Magnitude, Ollama, OpenRouter, Vercel AI Gateway, OpenAI, Anthropic, Gemini, DeepSeek, Qwen и любой сервер в стиле OpenAI. Python и TypeScript, один контракт, без зависимостей и без отдельного сервера.

- [Архитектура и план](docs/AI_GATEWAY_ARCHITECTURE.md)
- [Провайдеры](docs/AI_PROVIDER_SPEC.md), [приватность](docs/AI_PRIVACY_MODEL.md), [маршруты](docs/AI_ROUTING_SPEC.md), [контекст](docs/AI_CONTEXT_MANAGEMENT.md)
- [Локальный ИИ на ПК](docs/LOCAL_AI_SETUP.md), [LM Studio](docs/LM_STUDIO_SETUP.md), [Magnitude](docs/MAGNITUDE_INTEGRATION.md)
- [Измерения](docs/AI_BENCHMARKS.md), [проверки](docs/AI_TEST_REPORT.md), [отчёт Phase 2](docs/PHASE_2_REPORT.md)

## Проверить свои модели на Windows

[Скачайте архив](https://github.com/Bahrom787/ai-code-editor/raw/phase2/ai-core/ai-core/check-ai.zip), откройте его и дважды щёлкните `check-ai.cmd`. Проверка ничего не ставит и пишет один отчёт. Подробнее: [LOCAL_AI_SETUP.md](docs/LOCAL_AI_SETUP.md). Из чего собран файл: [kit](kit/README.md).

## Использование

```python
from ai_core import ChatRequest, Connection, Gateway, Message
from ai_core.httpx_transport import HttpxTransport

gateway = Gateway(HttpxTransport())
conn = Connection("lmstudio", model="qwen/qwen3-30b-a3b-2507")
async for event in gateway.stream(ChatRequest(conn, [Message("user", "Привет")])):
    if event.kind == "text":
        print(event.text, end="")
```

```ts
import { Gateway, connection, fetchTransport } from './ai-core/index.ts'

const gateway = new Gateway(fetchTransport())
const conn = connection({ kind: 'magnitude', model: 'magnitudedev/Qwen4-35B-A3B-Magnitude' })
for await (const event of gateway.stream({ connection: conn, messages: [{ role: 'user', content: 'Привет' }] })) if (event.kind === 'text') process.stdout.write(event.text)
```

## Изменить библиотеку

```bash
node ai-core/tools/generate.mjs                          # после правки contract/*.json
node --test ai-core/ts/test/*.test.ts
cd ai-core/python && python -m pytest                    # нужен pytest, httpx по желанию
node ai-core/tools/sync.mjs python backend/app/ai_core   # обновить копию в приложении
```

Поднимите `VERSION`, когда меняется поведение.
