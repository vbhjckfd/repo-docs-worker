# repo-docs-worker

[English](README.md) · **Українська**

Cloudflare Worker, який підтримує документацію публічного GitHub-репозиторію в актуальному стані. Репозиторій підключається через GitHub App, і після кожного пушу в гілку за замовчуванням Worker пише Markdown-документацію для кожного зміненого файлу з кодом у `docs/<шлях>.md` та пушить її назад одним комітом.

- Робочий інстанс: https://repo-docs.vbhjckfd.workers.dev
- GitHub App: [RepoDocsGenerator](https://github.com/apps/repodocsgenerator)
- Приклад результату: [sunlight-tracker/docs](https://github.com/vbhjckfd/sunlight-tracker/tree/main/docs)

## Зміст

- [Як це працює](#як-це-працює)
- [Що запускає генерацію](#що-запускає-генерацію)
- [Що генерується](#що-генерується)
- [Використання готового інстансу](#використання-готового-інстансу)
- [Розгортання власного інстансу](#розгортання-власного-інстансу)
- [Конфігурація](#конфігурація)
- [Розробка](#розробка)
- [Експлуатація](#експлуатація)
- [Обмеження](#обмеження)
- [Безпека](#безпека)
- [Типові проблеми](#типові-проблеми)
- [Структура проєкту](#структура-проєкту)

## Як це працює

```
GitHub push ──► POST /webhook ──► Черга "repo-docs-jobs" ──► обробник черги
                 перевірка HMAC        (по одній задачі)        │
                 правила пропуску                               ├─ токен інсталяції (JWT GitHub App)
                 мала задача в чергу                            ├─ читання змінених файлів на коміті
                 відповідь 202                                  ├─ Workers AI: один документ на файл
                                                                ├─ одне дерево + коміт через Git Data API
                                                                └─ fast-forward гілки
```

1. **Підключення.** Сторінка `/` має кнопку «Connect a GitHub repo», яка відкриває екран встановлення App. Ви обираєте, до яких репозиторіїв App матиме доступ.
2. **Вебхук.** GitHub надсилає подію `push` на `/webhook`. Worker звіряє HMAC із заголовка `X-Hub-Signature-256` із секретом вебхука й відхиляє непідписані запити з кодом `401`.
3. **Фільтр.** Правила пропуску (нижче) відкидають пуші, для яких документація не потрібна, зокрема власні коміти бота.
4. **Черга.** GitHub чекає відповіді не довше 10 секунд, а генерація триває довше, тож вебхук лише кладе в чергу невелику задачу (`installationId`, репозиторій, гілка, SHA коміту, змінені й видалені шляхи) і повертає `202`. Повний payload пушу в чергу не йде, бо може перевищити ліміт повідомлення 128 КБ.
5. **Генерація.** Обробник черги підписує короткоживучий JWT приватним ключем App, обмінює його на токен інсталяції, читає кожен змінений файл на запушеному коміті й просить Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) написати Markdown-документацію.
6. **Коміт.** Усі нові, оновлені та видалені файли документації потрапляють в одне дерево й один коміт поверх запушеного, після чого гілка переводиться на нього через fast-forward (`force: false`).

Обробник працює з `max_concurrency = 1`, тому два пуші ніколи не змагаються за одну гілку.

## Що запускає генерацію

Пуш обробляється, лише якщо виконуються **всі** умови:

| Умова | Інакше відповідь |
|---|---|
| Пуш зроблений не `<app-slug>[bot]`, і повідомлення head-коміту не містить `[docs-bot]` | `own commit` |
| Гілку не видалено | `branch deleted` |
| Ref — гілка за замовчуванням репозиторію | `not default branch` |
| Репозиторій публічний | `private repo` |
| Додано, змінено або видалено хоча б один файл з кодом поза `docs/` | `no source changes` |

Файли з кодом визначаються за розширенням: `js mjs cjs jsx ts tsx py go rb java kt rs php cs c cc cpp h hpp swift scala sh`.

Коміти пушу відтворюються по черзі: файл, доданий і потім видалений у тому самому пуші, вважається видаленим, і навпаки.

Причина пропуску повертається в тілі відповіді вебхука, тож її видно в налаштуваннях App у розділі **Advanced → Recent Deliveries**.

## Що генерується

- Для кожного файлу `path/to/file.ext` створюється `docs/path/to/file.ext.md`.
- Документ містить короткий опис призначення, публічні функції, класи чи команди з параметрами, значеннями, що повертаються, і побічними ефектами, а також приклад використання, якщо він очевидний.
- Коли файл з кодом видаляють, його документ теж видаляється (якщо існує).
- Повідомлення коміту: `docs: update for <short-sha> [docs-bot] [skip ci]`. `[docs-bot]` захищає від циклу, а `[skip ci]` не дає коміту з документацією запускати ваш CI.
- Автор: `<app-slug>[bot]`.

Документація перегенеровується лише для файлів, змінених у пуші. Документи незмінених файлів лишаються як є.

## Використання готового інстансу

1. Відкрийте https://repo-docs.vbhjckfd.workers.dev і натисніть **Connect a GitHub repo**.
2. Оберіть **Only select repositories** і вкажіть один або кілька **публічних** репозиторіїв.
3. Запуште зміну у файлі з кодом у гілку за замовчуванням. Коміт із документацією з'явиться приблизно за хвилину.

Щоб відключити, відкрийте на GitHub **Settings → Applications → Installed GitHub Apps → RepoDocsGenerator** і видаліть App або приберіть репозиторій зі списку.

## Розгортання власного інстансу

Потрібно: Node.js 22 (`.nvmrc`), акаунт Cloudflare (безкоштовний план Workers покриває Workers, Queues і Workers AI у межах їхніх безкоштовних лімітів) і акаунт GitHub.

### 1. Розгорніть Worker

```bash
git clone https://github.com/vbhjckfd/repo-docs-worker.git
cd repo-docs-worker
nvm use
npm install
npx wrangler login
npx wrangler queues create repo-docs-jobs
npx wrangler deploy
```

Запам'ятайте URL з кінця виводу, наприклад `https://repo-docs.<ваш-субдомен>.workers.dev`.

### 2. Створіть секрет вебхука

```bash
(umask 077; openssl rand -hex 32 > .webhook-secret)
npx wrangler secret put GITHUB_WEBHOOK_SECRET < .webhook-secret
```

### 3. Зареєструйте GitHub App

Відкрийте https://github.com/settings/apps/new і заповніть:

| Поле | Значення |
|---|---|
| Homepage URL | URL вашого Worker |
| Callback URL / Redirect URI | порожньо |
| Request user authorization (OAuth) during installation | вимкнено |
| Enable Device Flow | вимкнено |
| Setup URL | порожньо |
| Webhook → Active | увімкнено |
| Webhook URL | `<URL Worker>/webhook` |
| Webhook secret | вміст `.webhook-secret` |
| Repository permissions → Contents | Read and write |
| Repository permissions → Metadata | Read-only (за замовчуванням) |
| Subscribe to events | Push |
| Where can this GitHub App be installed | Any account (або лише ваш акаунт) |

Після створення запишіть **App ID** і slug з адреси `https://github.com/apps/<slug>`.

### 4. Додайте приватний ключ

На сторінці App відкрийте **Credentials → Key pairs → New key** (у старому інтерфейсі **Generate a private key**). GitHub завантажить PEM у форматі PKCS#1, а WebCrypto у Workers потребує PKCS#8, тож сконвертуйте його один раз:

```bash
mv ~/Downloads/<slug>.*.private-key.pem app.private-key.pem
(umask 077; openssl pkcs8 -topk8 -nocrypt -in app.private-key.pem -out app.pkcs8.pem)
npx wrangler secret put GITHUB_APP_PRIVATE_KEY < app.pkcs8.pem
```

`*.pem` і `.webhook-secret` додано в `.gitignore`.

### 5. Вкажіть дані App і розгорніть повторно

Відредагуйте `wrangler.toml`:

```toml
[vars]
GITHUB_APP_SLUG = "<slug>"
GITHUB_APP_ID = "<app id>"
```

```bash
npx wrangler deploy
```

### 6. Встановіть і перевірте

Відкрийте URL Worker, натисніть **Connect**, оберіть публічний репозиторій і запуште зміну в код у гілку за замовчуванням. Стежте за процесом через `npx wrangler tail`.

## Конфігурація

| Назва | Тип | Де | Призначення |
|---|---|---|---|
| `GITHUB_APP_SLUG` | змінна | `wrangler.toml` | Посилання на встановлення й розпізнавання власних пушів бота |
| `GITHUB_APP_ID` | змінна | `wrangler.toml` | Issuer у JWT для автентифікації як App |
| `GITHUB_WEBHOOK_SECRET` | секрет | `wrangler secret put` | Перевірка підписів вебхуків |
| `GITHUB_APP_PRIVATE_KEY` | секрет | `wrangler secret put` | PEM у форматі PKCS#8 для підпису JWT App |
| `AI` | binding | `wrangler.toml` `[ai]` | Workers AI |
| `JOBS` | binding | `wrangler.toml`, producer черги | Черга `repo-docs-jobs` |

Константи в [src/index.js](src/index.js):

| Константа | За замовчуванням | Значення |
|---|---|---|
| `MODEL` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Модель Workers AI |
| `MAX_FILES` | `10` | Скільки файлів документується за один пуш |
| `MAX_BYTES` | `30000` | Більші файли пропускаються |

Налаштування обробника черги у `wrangler.toml`: `max_batch_size = 1`, `max_concurrency = 1`, `max_retries = 2`.

## Розробка

```bash
nvm use
npm test          # юніт-тести node:test
npm run dev       # wrangler dev (локально)
npx wrangler deploy --dry-run --outdir /tmp/build   # перевірка бандла
```

Юніт-тести в [test/lib.test.js](test/lib.test.js) покривають логіку перевірок і рішень у [src/lib.js](src/lib.js):

- перевірку підпису вебхука на задокументованому прикладі від GitHub;
- правила пропуску (власні коміти, гілки, видалення, приватні репозиторії, пуші лише в документацію);
- відтворення змінених файлів по комітах;
- підпис JWT App, звірений зі щойно згенерованим RSA-ключем.

Щоб перевірити вебхук розгорнутого Worker без GitHub, підпишіть тіло самостійно:

```bash
B='{"zen":"hi"}'
S=$(printf %s "$B" | openssl dgst -sha256 -hmac "$(cat .webhook-secret)" | awk '{print $NF}')
curl -X POST https://<worker>/webhook -H 'x-github-event: ping' -H "x-hub-signature-256: sha256=$S" -d "$B"
# -> ignored
```

## Експлуатація

- **Логи:** `npx wrangler tail` показує кожен запит вебхука й запуск черги. Помилки викликів GitHub API містять метод, шлях, статус і тіло відповіді.
- **Доставки:** у налаштуваннях App, розділ **Advanced → Recent Deliveries**, видно кожен вебхук із відповіддю (`queued`, `skipped: <причина>`, `ignored`, `bad signature`), і будь-який можна доставити повторно.
- **Повтори:** невдала задача повторюється двічі, після чого відкидається. Кожен повтор генерує документацію наново.
- **Зміна секрету вебхука:** згенеруйте новий, виконайте `wrangler secret put GITHUB_WEBHOOK_SECRET`, потім оновіть його в налаштуваннях App. Доставки в проміжку отримають `401`; повторіть їх після оновлення.
- **Зміна приватного ключа:** створіть новий ключ, сконвертуйте, виконайте `wrangler secret put GITHUB_APP_PRIVATE_KEY`, потім видаліть старий ключ на GitHub.

## Обмеження

- За один пуш документується не більше 10 файлів; файли понад 30 КБ пропускаються.
- Payload пушу містить не більше 20 комітів, тож у великих пушах файли, змінені лише в найстаріших комітах, буде пропущено.
- Якщо гілка зрушила під час генерації (хтось запушив ще раз), цей запуск відкидається без повтору. Новіший пуш має власний запуск.
- Документується лише гілка за замовчуванням публічних репозиторіїв.
- Якість документації залежить від моделі Workers AI; результат не перевіряється перед комітом.
- Безкоштовний ліміт Workers AI обмежений на добу; для великих репозиторіїв його може не вистачити.

## Безпека

- Кожен вебхук автентифікується через HMAC-SHA256 до розбору тіла; перевірка виконується за сталий час через WebCrypto.
- App запитує лише **Contents: read and write** і **Metadata: read**.
- Токени інсталяції отримуються для кожної задачі й діють одну годину; нічого не зберігається.
- Приватний ключ і секрет вебхука зберігаються лише в секретах Cloudflare та локальних файлах, ігнорованих git.
- Приватні репозиторії пропускаються, навіть якщо App на них встановлено.
- Код змінених файлів надсилається у Workers AI для генерації документації.

## Типові проблеми

| Симптом | Що перевірити |
|---|---|
| Відповідь доставки `bad signature` (401) | Секрет вебхука в App не збігається з `GITHUB_WEBHOOK_SECRET`. Щойно встановлений секрет може застосуватися із затримкою в кілька секунд. |
| Відповідь доставки `skipped: …` | Очікувано; див. [Що запускає генерацію](#що-запускає-генерацію). |
| `queued`, але коміту з документацією немає | `npx wrangler tail`; шукайте помилки GitHub API у запуску черги. |
| `POST /app/installations/…/access_tokens: 401` | Неправильний `GITHUB_APP_ID` або ключ не у форматі PKCS#8 (`-----BEGIN PRIVATE KEY-----`). |
| `403 Resource not accessible by integration` | App не має **Contents: Read and write** або репозиторій не обрано під час встановлення. Після зміни дозволів підтвердьте їх у налаштуваннях інсталяції. |
| `ref moved, dropping docs` у логах | Хтось запушив під час генерації; документацію створить новіший пуш. |
| Кнопка встановлення веде на `your-app-slug` | `GITHUB_APP_SLUG` не задано у `wrangler.toml` або Worker не розгорнуто повторно. |

## Структура проєкту

```
src/index.js       Вхідна точка Worker: сторінка, вебхук, обробник черги, виклики GitHub API
src/lib.js         Перевірка підпису, правила пропуску, відтворення змін, JWT App
test/lib.test.js   Юніт-тести для src/lib.js
wrangler.toml      Конфігурація Worker, Workers AI і черги
```
