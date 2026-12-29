# Комплект проверки настоящих моделей

`check-ai.cmd` это один файл: короткое начало для Windows и программа на JavaScript. Он собран из этой папки, библиотеки `ts/` и кода двух приложений из фиксированных коммитов ([sources.json](sources.json)).

- `main.mjs` ход проверки, `measure.mjs` общие измерения, `apps.mjs` задачи приложений, `report.mjs` отчёт, `spy.mjs` не пускает запросы никуда, кроме этого компьютера.
- `requests.json` запросы, которые собрал код AI Code Editor, itLearn и AI IELTS. Обновить: `python record.py --itlearn <папка> --ielts <папка>`.
- Собрать: `npm install --no-save esbuild@0.28.2 zod@4.6.7`, затем `node build.mjs --aether <папка PROJECT-DARK> --grow <папка upgrademyself>`. CI сверяет файл с исходниками.

`testkit/actor.mjs` играет хорошую и плохую модель. Так тесты показывают, что проверки умеют и проходить, и не проходить. О настоящих моделях это не говорит ничего.
