// Generated from contract/*.json by tools/generate.mjs. Do not edit.
/* eslint-disable */
export const providers = {
 "contract": 1,
 "checked": "2026-12-28",
 "aliases": {
  "custom": "openai-compatible",
  "vercel-ai-gateway": "vercel",
  "google": "gemini",
  "dashscope": "qwen"
 },
 "providers": {
  "magnitude": {
   "name": "Magnitude",
   "dialect": "openai",
   "base": "http://127.0.0.1:10100/inference/v1",
   "root": "/inference/v1",
   "key": "optional",
   "place": "local",
   "paid": false,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "top_k",
    "presence_penalty",
    "stop",
    "seed"
   ],
   "effort": "listed",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": "anthropic",
   "docs": "https://docs.magnitude.dev/api/overview"
  },
  "lmstudio": {
   "name": "LM Studio",
   "dialect": "openai",
   "base": "http://127.0.0.1:1234/v1",
   "root": "/v1",
   "key": "optional",
   "place": "local",
   "paid": false,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "top_k",
    "presence_penalty",
    "repeat_penalty",
    "stop",
    "seed"
   ],
   "effort": "reasoning_effort",
   "json": [
    "json_schema"
   ],
   "details": "lmstudio",
   "count": null,
   "docs": "https://lmstudio.ai/docs/developer/rest"
  },
  "ollama": {
   "name": "Ollama",
   "dialect": "openai",
   "base": "http://127.0.0.1:11434/v1",
   "root": "/v1",
   "key": "optional",
   "place": "local",
   "paid": false,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "presence_penalty",
    "stop",
    "seed"
   ],
   "effort": "reasoning_effort",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "ollama",
   "count": null,
   "docs": "https://docs.ollama.com/api/openai-compatibility"
  },
  "openai-compatible": {
   "name": "OpenAI-compatible",
   "dialect": "openai",
   "base": "http://127.0.0.1:8000/v1",
   "root": "/v1",
   "key": "optional",
   "place": "address",
   "paid": false,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "top_k",
    "presence_penalty",
    "repeat_penalty",
    "stop",
    "seed"
   ],
   "effort": "reasoning_effort",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://developers.openai.com/api/reference/resources/chat"
  },
  "openrouter": {
   "name": "OpenRouter",
   "dialect": "openai",
   "base": "https://openrouter.ai/api/v1",
   "root": "/api/v1",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "presence_penalty",
    "stop",
    "seed"
   ],
   "effort": "reasoning",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://openrouter.ai/docs/api/reference/overview"
  },
  "vercel": {
   "name": "Vercel AI Gateway",
   "dialect": "openai",
   "base": "https://ai-gateway.vercel.sh/v1",
   "root": "/v1",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "stop"
   ],
   "effort": "reasoning_effort",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions"
  },
  "openai": {
   "name": "OpenAI",
   "dialect": "openai",
   "base": "https://api.openai.com/v1",
   "root": "/v1",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "max_completion_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "presence_penalty",
    "stop",
    "seed"
   ],
   "effort": "reasoning_effort",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://developers.openai.com/api/reference/resources/chat"
  },
  "anthropic": {
   "name": "Anthropic",
   "dialect": "anthropic",
   "base": "https://api.anthropic.com",
   "root": "",
   "version": "2026-10-21",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "stop"
   ],
   "effort": "output_config",
   "json": [
    "json_schema"
   ],
   "details": "list",
   "count": "anthropic",
   "docs": "https://platform.claude.com/docs/en/api/messages"
  },
  "gemini": {
   "name": "Google Gemini",
   "dialect": "gemini",
   "base": "https://generativelanguage.googleapis.com",
   "root": "",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "maxOutputTokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "stop",
    "seed"
   ],
   "effort": null,
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://ai.google.dev/api/generate-content"
  },
  "deepseek": {
   "name": "DeepSeek",
   "dialect": "openai",
   "base": "https://api.deepseek.com",
   "root": "",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "max_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "stop"
   ],
   "effort": "reasoning_effort",
   "json": [
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://api-docs.deepseek.com/api/create-chat-completion"
  },
  "qwen": {
   "name": "Qwen (Alibaba Model Studio)",
   "dialect": "openai",
   "base": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
   "root": "/compatible-mode/v1",
   "key": "required",
   "place": "cloud",
   "paid": true,
   "maxTokens": "max_completion_tokens",
   "usage": true,
   "sampling": [
    "temperature",
    "top_p",
    "presence_penalty",
    "stop",
    "seed"
   ],
   "effort": "enable_thinking",
   "json": [
    "json_schema",
    "json_object"
   ],
   "details": "list",
   "count": null,
   "docs": "https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions"
  }
 }
} as const

export const messages = {
 "unreachable": {
  "retry": true,
  "ru": "{name} не отвечает. Проверьте, что программа запущена и её сервер включён.",
  "en": "{name} is not answering. Check that it is running and its server is on.",
  "uz": "{name} javob bermayapti. Dastur ishga tushganini va serveri yoqilganini tekshiring."
 },
 "timeout": {
  "retry": false,
  "ru": "{name} не ответил вовремя. Большая модель может ещё загружаться: подождите и повторите.",
  "en": "{name} did not answer in time. A large model may still be loading: wait and try again.",
  "uz": "{name} o‘z vaqtida javob bermadi. Katta model hali yuklanayotgan bo‘lishi mumkin: kuting va qayta urinib ko‘ring."
 },
 "interrupted": {
  "retry": false,
  "ru": "Ответ оборвался. Полученная часть сохранена.",
  "en": "The answer was cut off. The part that arrived is kept.",
  "uz": "Javob uzilib qoldi. Kelgan qismi saqlandi."
 },
 "tls": {
  "retry": false,
  "ru": "Сертификат сервера {name} не прошёл проверку, поэтому запрос не отправлен.",
  "en": "The certificate of {name} was not accepted, so nothing was sent.",
  "uz": "{name} sertifikati tasdiqlanmadi, shuning uchun so‘rov yuborilmadi."
 },
 "unauthorized": {
  "retry": false,
  "ru": "{name} отклонил ключ. Проверьте ключ в настройках.",
  "en": "{name} refused the key. Check the key in the settings.",
  "uz": "{name} kalitni rad etdi. Sozlamalarda kalitni tekshiring."
 },
 "no-credits": {
  "retry": false,
  "ru": "На счёте {name} закончились средства или достигнут лимит расходов.",
  "en": "The {name} account is out of credit or has reached its spending limit.",
  "uz": "{name} hisobida mablag‘ tugagan yoki xarajat chegarasiga yetilgan."
 },
 "rate-limited": {
  "retry": true,
  "ru": "{name} ограничил частоту запросов. Повторите позже.",
  "en": "{name} is limiting requests. Try again later.",
  "uz": "{name} so‘rovlar sonini chekladi. Keyinroq urinib ko‘ring."
 },
 "model-not-found": {
  "retry": false,
  "ru": "У {name} нет модели «{model}». Выберите модель из списка.",
  "en": "{name} has no model “{model}”. Pick one from the list.",
  "uz": "{name} da “{model}” modeli yo‘q. Ro‘yxatdan tanlang."
 },
 "no-model": {
  "retry": false,
  "ru": "Модель не выбрана. Выберите модель для {name}.",
  "en": "No model is chosen. Pick a model for {name}.",
  "uz": "Model tanlanmagan. {name} uchun model tanlang."
 },
 "no-model-loaded": {
  "retry": false,
  "ru": "В {name} не загружена ни одна модель. Загрузите модель и повторите.",
  "en": "No model is loaded in {name}. Load one and try again.",
  "uz": "{name} da birorta ham model yuklanmagan. Modelni yuklab, qayta urinib ko‘ring."
 },
 "out-of-memory": {
  "retry": false,
  "ru": "Модели не хватило памяти. Закройте другие программы с моделями, уменьшите контекст или возьмите меньшую сборку модели.",
  "en": "The model ran out of memory. Close other programs that hold models, use a shorter context or a smaller build of the model.",
  "uz": "Modelga xotira yetmadi. Boshqa modelli dasturlarni yoping, kontekstni kamaytiring yoki kichikroq modelni oling."
 },
 "context-overflow": {
  "retry": false,
  "ru": "Запрос не помещается в контекст модели. Сократите материалы или начните новый чат: история останется.",
  "en": "The request does not fit into the model's context. Send less material or start a new chat: the history is kept.",
  "uz": "So‘rov model kontekstiga sig‘maydi. Materialni qisqartiring yoki yangi suhbat boshlang: tarix saqlanadi."
 },
 "no-vision": {
  "retry": false,
  "ru": "Модель «{model}» не читает изображения. Выберите модель с поддержкой изображений.",
  "en": "The model “{model}” cannot read images. Pick one that can.",
  "uz": "“{model}” modeli rasmlarni o‘qiy olmaydi. Rasmni qo‘llaydigan modelni tanlang."
 },
 "bad-address": {
  "retry": false,
  "ru": "По этому адресу нет API {name}. Проверьте адрес сервера.",
  "en": "There is no {name} API at this address. Check the server address.",
  "uz": "Bu manzilda {name} API yo‘q. Server manzilini tekshiring."
 },
 "bad-request": {
  "retry": false,
  "ru": "{name} не принял запрос.",
  "en": "{name} did not accept the request.",
  "uz": "{name} so‘rovni qabul qilmadi."
 },
 "empty-response": {
  "retry": false,
  "ru": "Модель вернула пустой ответ. Повторите запрос или увеличьте лимит ответа.",
  "en": "The model returned an empty answer. Try again or raise the answer limit.",
  "uz": "Model bo‘sh javob qaytardi. Qayta urinib ko‘ring yoki javob chegarasini oshiring."
 },
 "bad-json": {
  "retry": false,
  "ru": "Модель вернула ответ не в том формате. Повторите запрос.",
  "en": "The model's answer was not in the expected format. Try again.",
  "uz": "Model javobi kutilgan formatda emas. Qayta urinib ko‘ring."
 },
 "server": {
  "retry": true,
  "ru": "На стороне {name} произошла ошибка. Повторите позже.",
  "en": "{name} had an error. Try again later.",
  "uz": "{name} tomonida xatolik yuz berdi. Keyinroq urinib ko‘ring."
 },
 "cancelled": {
  "retry": false,
  "ru": "Остановлено.",
  "en": "Stopped.",
  "uz": "To‘xtatildi."
 },
 "ai-off": {
  "retry": false,
  "ru": "ИИ выключен в настройках.",
  "en": "AI is turned off in the settings.",
  "uz": "Sozlamalarda SI o‘chirilgan."
 },
 "consent": {
  "retry": false,
  "ru": "{name} работает в интернете. Разрешите отправку данных этому сервису и повторите.",
  "en": "{name} runs on the internet. Allow sending data to it and try again.",
  "uz": "{name} internetda ishlaydi. Unga ma’lumot yuborishga ruxsat bering va qayta urinib ko‘ring."
 },
 "secret-found": {
  "retry": false,
  "ru": "В запросе остались данные, похожие на ключ или пароль, поэтому он не отправлен.",
  "en": "The request still holds something that looks like a key or password, so it was not sent.",
  "uz": "So‘rovda kalit yoki parolga o‘xshash ma’lumot qolgan, shuning uchun u yuborilmadi."
 },
 "limit-rate": {
  "retry": false,
  "ru": "Слишком много запросов подряд. Подождите немного.",
  "en": "Too many requests in a row. Wait a little.",
  "uz": "Ketma-ket so‘rovlar juda ko‘p. Biroz kuting."
 },
 "limit-day": {
  "retry": false,
  "ru": "Дневной лимит ИИ исчерпан.",
  "en": "The daily AI limit is used up.",
  "uz": "SI uchun kunlik chegara tugadi."
 },
 "limit-budget": {
  "retry": false,
  "ru": "Запрос выходит за ваш дневной бюджет для {name}.",
  "en": "This request would go over your daily budget for {name}.",
  "uz": "Bu so‘rov {name} uchun kunlik byudjetingizdan oshib ketadi."
 },
 "limit-queue": {
  "retry": false,
  "ru": "Модель занята, очередь заполнена. Повторите позже.",
  "en": "The model is busy and the queue is full. Try again later.",
  "uz": "Model band, navbat to‘lgan. Keyinroq urinib ko‘ring."
 },
 "unknown": {
  "retry": false,
  "ru": "Запрос к {name} не удался.",
  "en": "The request to {name} failed.",
  "uz": "{name} ga so‘rov bajarilmadi."
 }
} as const

export const classify = {
 "codes": {
  "memory_shortage": "out-of-memory",
  "insufficient_memory": "out-of-memory",
  "device_lost": "server",
  "model_not_installed": "model-not-found",
  "model_not_found": "model-not-found",
  "context_length_exceeded": "context-overflow",
  "request_too_large": "context-overflow",
  "insufficient_quota": "no-credits",
  "billing_error": "no-credits",
  "invalid_api_key": "unauthorized",
  "authentication_error": "unauthorized",
  "rate_limit_exceeded": "rate-limited",
  "rate_limit_error": "rate-limited",
  "overloaded_error": "server"
 },
 "text": [
  [
   "out-of-memory",
   "out of memory|insufficient (?:memory|vram)|not enough (?:memory|vram)|failed to allocate|unable to allocate|cudamalloc"
  ],
  [
   "context-overflow",
   "context (?:length|window|size)|n_ctx|maximum context|too many tokens|exceeds? the (?:context|maximum)|prompt is too long|context overflow"
  ],
  [
   "no-vision",
   "(?:does(?: not|n't)|do(?: not|n't)|cannot|can't) (?:support|accept|process|handle|read) (?:any )?(?:image|picture|vision|visual|multi-?modal)|(?:image|vision|multi-?modal)s?(?: input| content)?(?:s)? (?:is|are) not supported|mmproj|not a (?:multi-?modal|vision) model|no endpoints found that support image"
  ],
  [
   "no-model-loaded",
   "no models? (?:is |are )?loaded|load a model"
  ],
  [
   "model-not-found",
   "model[^.]{0,80}(?:not found|does not exist|not available|unknown)|no model (?:with|named|found)|invalid model"
  ],
  [
   "no-credits",
   "insufficient (?:credits|funds|balance|quota)|spend(?:ing)? limit|credit balance"
  ]
 ],
 "status": {
  "401": "unauthorized",
  "402": "no-credits",
  "403": "unauthorized",
  "404": "model-not-found",
  "408": "timeout",
  "413": "context-overflow",
  "421": "bad-address",
  "429": "rate-limited"
 }
} as const

export const secrets = {
 "marker": "[скрыто: похоже на секрет]",
 "rules": [
  {
   "kind": "private-key",
   "re": "-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_-])sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_\\-]{20,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{30,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{30,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9])xox[abpors]-[A-Za-z0-9-]{10,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_\\-]{35}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9])hf_[A-Za-z0-9]{30,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_])vck_[A-Za-z0-9]{20,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9])(?:sk|rk)_live_[0-9A-Za-z]{20,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}"
  },
  {
   "kind": "token",
   "re": "(?<![A-Za-z0-9_:])\\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])"
  },
  {
   "kind": "token",
   "re": "(bearer\\s+)([A-Za-z0-9._~+/=-]{20,})",
   "i": true,
   "secret": 2
  },
  {
   "kind": "password",
   "re": "(?<![A-Za-z0-9])((?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis|amqp)(?:\\+[a-z0-9]+)?://[^\\s:/@]+:)([^\\s@/]+)(?=@)",
   "i": true,
   "secret": 2
  },
  {
   "kind": "password",
   "re": "((?<![A-Za-z0-9_])[A-Za-z0-9_.-]*(?:secret|password|passwd|token|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*[\"']?\\s*[:=]\\s*[\"'])([^\"'\\s]{8,})(?=[\"'])",
   "i": true,
   "secret": 2,
   "scope": "name"
  },
  {
   "kind": "password",
   "re": "((?:^|\\n)[ \\t]*(?:export[ \\t]+)?[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*[ \\t]*=[ \\t]*)([^\\s\"'#()]{8,})(?=[ \\t]*(?:\\r?\\n|$))",
   "secret": 2,
   "scope": "name"
  },
  {
   "kind": "password",
   "re": "((?<![A-Za-zА-Яа-яЁё0-9_])(?:пароль|parol|password|passcode)\\s*[:=]\\s*)([^\\s\"'()]{4,})",
   "i": true,
   "secret": 2,
   "scope": "text"
  },
  {
   "kind": "card",
   "re": "(?<![\\d.])\\d(?:[ -]?\\d){12,18}(?![\\d.])",
   "check": "luhn",
   "scope": "text"
  },
  {
   "kind": "iban",
   "re": "(?<![A-Za-z0-9])[A-Z]{2}\\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,4})?(?![A-Za-z0-9])",
   "check": "iban",
   "scope": "text"
  }
 ],
 "files": {
  "secret": [
   ".env",
   ".env.*",
   "*.env",
   ".envrc",
   "*.pem",
   "*.key",
   "*.p12",
   "*.pfx",
   "*.jks",
   "*.keystore",
   "*.kdbx",
   "id_rsa*",
   "id_dsa*",
   "id_ecdsa*",
   "id_ed25519*",
   ".npmrc",
   ".pypirc",
   ".netrc",
   ".git-credentials",
   ".dockercfg",
   "credentials",
   "credentials.json",
   "credentials.*.json",
   "service-account*.json",
   "secrets.*",
   "secret.*",
   "*.secret",
   "*.secrets"
  ],
  "safe": [
   ".env.example",
   ".env.sample",
   ".env.template",
   ".env.dist",
   "example.env"
  ]
 }
} as const

export const routing = {
 "categories": {
  "quick": {
   "needs": []
  },
  "algebra": {
   "needs": []
  },
  "geometry": {
   "needs": []
  },
  "physics": {
   "needs": []
  },
  "sat_math": {
   "needs": []
  },
  "sat_english": {
   "needs": []
  },
  "ielts": {
   "needs": []
  },
  "chinese": {
   "needs": []
  },
  "programming": {
   "needs": []
  },
  "refactoring": {
   "needs": []
  },
  "documents": {
   "needs": []
  },
  "research": {
   "needs": []
  },
  "planning": {
   "needs": []
  }
 },
 "rules": [
  [
   "sat_math",
   "(?<![A-Za-z])SAT(?![A-Za-z])[^.\\n]{0,60}(?:[Mm]ath|MATH|[Aa]lgebra|[Gg]eometry|[Мм]атем|[Аа]лгебр|[Гг]еометр|[Mm]atemat)|(?:[Mm]ath|[Мм]атем|[Mm]atemat)[^.\\n]{0,30}(?<![A-Za-z])SAT(?![A-Za-z])|(?<![A-Za-z])sat math",
   "case"
  ],
  [
   "sat_english",
   "(?<![A-Za-z])SAT(?![A-Za-z])[^.\\n]{0,60}(?:[Ee]nglish|[Rr]eading|[Ww]riting|[Gg]rammar|[Vv]erbal|[Аа]нглийск|[Чч]тени|[Гг]рамматик|[Ii]ngliz)|(?:[Ee]nglish|[Rr]eading|[Аа]нглийск|[Чч]тени)[^.\\n]{0,30}(?<![A-Za-z])SAT(?![A-Za-z])|(?<![A-Za-z])sat (?:english|reading|writing)",
   "case"
  ],
  [
   "ielts",
   "(?<![a-z])ielts(?![a-z])|айелтс|band score"
  ],
  [
   "chinese",
   "[\\u4e00-\\u9fff]{2,}|(?<![a-z])(?:hsk|pinyin|mandarin)(?![a-z])|китайск|иероглиф|пиньинь|xitoy"
  ],
  [
   "refactoring",
   "рефактор|(?<![a-z])refactor|улучши(?:те)? (?:этот |мой )?код|clean up (?:this |my )?code|kodni yaxshila"
  ],
  [
   "programming",
   "```|(?<![a-z])(?:def|function|class|const|import|select|public static)\\s+[a-z_*{(]|traceback|stack trace|(?<![a-z])(?:python|javascript|typescript|java|c\\+\\+|sql|html|css|git|docker|regex|api)(?![a-z])|программ(?:а|у|ы|ир)|(?<![а-яё])код(?:а|е|ом|у)?(?![а-яё])|функци[юяи][^.\\n]{0,20}(?:код|python|js)|dasturla|скрипт"
  ],
  [
   "geometry",
   "треугольн|окружност|(?<![а-яё])угл(?:а|ы|ов|у|ом)(?![а-яё])|(?<![а-яё])угол(?![а-яё])|радиус|площад|периметр|параллелограм|трапеци|гипотенуз|триангл|(?<![a-z])(?:triangle|circle|angle|radius|perimeter|polygon|hypotenuse|trapezoid)s?(?![a-z])|uchburchak|aylana|burchak"
  ],
  [
   "physics",
   "физик|скорост|ускорени|ньютон|(?<![а-яё])сил[аыуе](?![а-яё])|напряжени|сопротивлени|импульс|(?<![a-z])(?:physics|velocity|acceleration|newton|momentum|voltage|kinetic|joules?)(?![a-z])|fizika|tezlik|tezlanish"
  ],
  [
   "algebra",
   "уравнени|неравенств|многочлен|логарифм|(?<![а-яё])корень|дискриминант|упрост|разлож(?:и|ить)[^.\\n]{0,20}множител|(?<![a-z])(?:equation|inequality|polynomial|logarithm|factor|simplify|solve for|quadratic)(?![a-z])|tenglama|tengsizlik|soddalashtir|[a-z]\\s*\\^\\s*\\d|\\d\\s*[a-z]\\s*[+\\-]\\s*\\d+\\s*="
  ],
  [
   "research",
   "исследован|сравни(?:те)?[^.\\n]{0,40}(?:подход|вариант|источник)|обзор литератур|(?<![a-z])(?:research|literature review|compare approaches|sources on)(?![a-z])|tadqiqot"
  ],
  [
   "planning",
   "составь(?:те)? план|распланир|расписани|план (?:на|дня|недел)|(?<![a-z])(?:plan my|schedule|to-?do list|weekly plan)(?![a-z])|reja tuz|kun tartibi"
  ]
 ]
} as const
