// One file for the person to send back. Words first, figures for the developer last.
import os from 'node:os'
import { windowOf } from '../ts/src/index.ts'
import { speedOf } from './measure.mjs'

const mark = ok => (ok === null || ok === undefined ? 'не проверено' : ok ? 'да' : '**нет**')
const row = c => `| ${c.name} | ${mark(c.ok)} | ${(c.note ?? '').replaceAll('|', '/').replace(/\s+/g, ' ')} |`

export function write(facts, now) {
  const { computer: c } = facts
  const gpu = g => g.map(x => `${x.name}, ${x.total_gb} ГБ, занято ${x.used_gb} ГБ, драйвер ${x.driver}`).join('; ') || 'NVIDIA не найдена'
  const out = [`# Проверка ИИ для шести приложений`, '', now.toLocaleString('ru-RU'), '']
  if (facts.standIn) out.push('**ЭТО ТЕСТОВЫЙ СЕРВЕР, НЕ МОДЕЛЬ. Итоги ниже ничего не говорят о настоящем ИИ.**', '')
  out.push(`Компьютер: ${c?.cpu}, ${c?.ram_gb} ГБ памяти, ${c?.os}. Видеокарта: ${gpu(c?.gpu ?? [])}.`, '')
  out.push(`Программы: ${facts.servers.map(s => `${s.name} ${s.state === 'online' ? `работает, моделей ${s.models}` : `не проверена (${s.error ?? s.state})`}`).join('; ')}.`, '')
  if (!facts.results.length) out.push('Ни одна модель не проверена.', '')
  for (const r of facts.results) {
    out.push(`## ${r.server}: ${r.model.id}`, '', `Сборка ${r.model.quantization ?? 'не сообщается'}, контекст ${windowOf(r.model) ?? 'не сообщается'}. Видеопамять с моделью: ${gpu(r.loaded?.gpu ?? [])}.`, '')
    out.push('| Проверка | Прошла | Подробно |', '| --- | --- | --- |', ...[...r.base, ...r.privacy].map(row), '')
    for (const a of r.apps) out.push(`### ${a.name}${a.pr ? ` (${a.pr})` : ''}`, '', `Что проверено: ${a.how}.`, '', '| Проверка | Прошла | Подробно |', '| --- | --- | --- |', ...a.checks.map(row), '')
  }
  out.push('## Конфиденциальность', '', `Комплект отправил ${facts.requests} запросов${facts.elsewhere ? ` на адрес, который вы указали` : ', все на этот компьютер'}. Попыток обратиться в интернет: ${facts.refused.length}. Пароль и ключ в проверках выдуманные.`, '')
  out.push('## Что этой проверкой не доказано', '', '- Окна приложений, вход, базы данных и Docker: они не запускались.', '- Обрыв связи посреди ответа и нехватка памяти: их проверяют автоматические тесты на тестовом сервере.', '- LIFEOS: проверена только способность модели, не код приложения.', '- Распознавание речи в AI IELTS и сервисы в интернете.', '')
  const slim = facts.results.map(r => ({ ...r, base: r.base.map(b => ({ ...b, speed: speedOf(b) })) }))
  out.push('## Для разработчика', '', '```json', JSON.stringify({ ...facts, results: slim }), '```', '')
  return out.join('\n')
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Nothing that names the person or their network stays, wherever it came from (a model's path, say). */
export function clean(text, keys = []) {
  const home = os.homedir()
  const user = os.userInfo().username
  const own = Object.values(os.networkInterfaces()).flat().filter(i => i && !i.internal).map(i => i.address)
  const hide = [
    ...keys.filter(Boolean).map(k => [k, '[ключ]']),
    ...[home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')].map(p => [p, '[папка пользователя]']),
    ...own.map(a => [a, '[адрес]']),
    ...(user.length > 2 ? [[user, '[пользователь]']] : []),
    [os.hostname(), '[компьютер]'],
  ]
  for (const [what, instead] of hide) if (what && what.length > 2) text = text.replace(new RegExp(`(?<![\\p{L}\\d])${escape(what)}(?![\\p{L}\\d])`, 'giu'), instead)
  return text
}
