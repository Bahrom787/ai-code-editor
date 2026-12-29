# Отчёт о проверках

28.12.2026, [PR №4](https://github.com/Bahrom787/ai-code-editor/pull/4) и PR трёх приложений.

**Все автоматические проверки ниже идут с тестовым сервером `testkit/stand-in-server.mjs`. Он отвечает заготовленными словами, модели в нём нет.** Они подтверждают, что код правильно отправляет запросы и переживает сбои. О качестве и скорости настоящего ИИ они не говорят ничего.

## Автоматические

| Что | Где идёт | Итог |
| --- | --- | --- |
| Библиотека на Python, два HTTP-клиента | GitHub, Linux и Windows | 187 прошли |
| Библиотека на TypeScript | GitHub, Linux и Windows | 141 прошли |
| Бэкенд AI Code Editor | GitHub, Linux, PostgreSQL | 27 прошли, 2 пропущены (им нужен запущенный runner песочницы) |
| Фронтенд: типы, линтер, сборка | GitHub | прошло |
| Ассистент AI Code Editor в браузере, четыре снимка экрана | GitHub, Linux, Chromium | прошло, снимки просмотрены в тёмной и светлой теме |
| AI IELTS, [PR №2](https://github.com/Bahrom787/ai-IELTS/pull/2): бэкенд, фронтенд | GitHub, Linux | 61 прошли, сборка прошла; экраны не просматривались |
| itLearn, [PR №4](https://github.com/Bahrom787/itlearn/pull/4): бэкенд, песочница, фронтенд | GitHub, Linux | 48 и 17 прошли, сборка прошла; экраны не просматривались |
| UpgradeMyself, [PR №15](https://github.com/Bahrom787/upgrademyself/pull/15): модули, сценарии в браузере | GitHub, Linux, Chromium | 264 теста и 119 сценариев прошли; экраны не просматривались |
| Комплект `check-ai.cmd`: хорошая и плохая роль тестового сервера, отказ принять его за модель | GitHub, Windows | запуск из архива прошёл; хорошая роль проходит все проверки, плохая проваливает больше десяти |

Что требует раздел 15 и где это проверено:

| Требование | Тест |
| --- | --- |
| Успешный запрос, шесть видов серверов | `test_every_api_answers` |
| Поток | примеры `cases/streams.json`, кусками по 1, 7 и 10 000 символов |
| Сбой провайдера, неверный ключ, нет модели | `test_failures_have_one_code_each`, `test_wrong_key_and_no_server` |
| Долгое ожидание | `test_timeouts` |
| Обрыв посреди ответа | `test_partial_answer_is_delivered_before_the_failure` |
| Переполнение контекста | `test_context_is_fitted_and_said`, `test_what_cannot_fit_is_refused_not_cut` |
| Отмена | `test_stop_closes_the_connection_and_frees_the_queue`, `test_cancelled_task` |
| Лимиты, 429 | `test_user_limits`, `test_retries_are_few_and_wait_as_told`, `test_budget_…` |
| Приватность | `test_consent_key_and_secrets`, `test_permission_…`, `cases/secrets.json` |
| Маршруты | `test_a_question_never_leaves_the_computer_without_permission` и соседние |
| Прежние настройки | `test_models_list`, `test_chat_ollama`, `cases/addresses.json` |

## Не проверено

- LM Studio, Magnitude, Qwen3 и Qwen4 на вашем ПК: ответы, скорость, память, длинные разговоры, несколько приложений сразу. Для этого `check-ai.cmd` и список в [LOCAL_AI_SETUP.md](LOCAL_AI_SETUP.md).
- Настоящие ответы облачных сервисов: ключей в тестах нет.
- Доступ из Docker Desktop на Windows к LM Studio и Magnitude.
