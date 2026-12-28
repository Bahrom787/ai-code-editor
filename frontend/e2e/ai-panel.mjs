// Opens the assistant in a real browser and checks what the user sees with a local server.
// The answers come from ai-core/testkit (a stand-in, not a model). Screenshots go to $SHOTS.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.BASE ?? "http://localhost:3000";
const shots = process.env.SHOTS ?? "shots";
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch();
const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
const page = await context.newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(String(e)));
const shot = (name) => page.screenshot({ path: `${shots}/${name}.png` });

try {
  const user = await context.request.post("/api/auth/register", { data: { email: "e2e@example.com", password: "password123", name: "Тест" } });
  assert.ok(user.ok(), await user.text());
  const project = await (await context.request.post("/api/projects", { data: { name: "Проверка", template: "python" } })).json();
  await page.goto(`/projects/${project.id}`);

  const picker = page.getByRole("button", { name: "Выбрать модель" });
  await picker.click();
  const menu = page.getByRole("menu");
  await menu.getByText("LM Studio, на вашем компьютере").waitFor();
  await menu.getByText(/Magnitude не отвечает/).waitFor();
  await page.waitForTimeout(400);
  await shot("1-models");
  await menu.getByRole("menuitem", { name: /Stand-in ok/ }).click();
  await page.waitForTimeout(300);

  const ask = async (text) => {
    await page.getByLabel("Сообщение ассистенту").fill(text);
    await page.getByRole("button", { name: "Отправить", exact: true }).click();
  };
  await ask("Объясни main.py");
  await page.getByText("Это ответ тестового сервера, не модели.").waitFor();
  await page.getByText(/6 токенов, 61 в секунду, контекст занят на/).waitFor();
  await page.waitForTimeout(400);
  await shot("2-answer");

  await picker.click();
  await menu.getByRole("menuitem", { name: /Stand-in overflow/ }).click();
  await ask("А теперь?");
  await page.getByText(/не помещается в контекст/).waitFor();
  await picker.click();
  await menu.getByRole("menuitem", { name: /Stand-in down-once/ }).click();
  await ask("Ещё раз");
  await page.getByText("отправлен повторно", { exact: false }).waitFor();
  await page.getByText("Это ответ тестового сервера, не модели.").nth(1).waitFor();
  await page.waitForTimeout(400);
  await shot("3-failures");

  await page.reload();
  await page.getByRole("button", { name: "История чатов" }).click();
  await page.getByRole("menuitem", { name: /Объясни main.py/ }).click();
  await page.getByText(/6 токенов, 61 в секунду/).first().waitFor(); // the figures are kept with the chat
  await context.request.patch("/api/auth/me", { data: { theme: "light" } });
  await page.reload();
  await picker.click();
  await menu.getByText("LM Studio, на вашем компьютере").waitFor();
  await page.waitForTimeout(400);
  await shot("4-light");
  assert.deepEqual(problems, []);
  console.log("ok");
} catch (error) {
  await shot("failure");
  throw error;
} finally {
  await browser.close();
}
