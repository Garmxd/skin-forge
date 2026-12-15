# SkinForge

**SkinForge** — API и веб-сервис для получения подписанных Minecraft-текстур (`textureValue` + `signature`) для `player_head` и связанных интеграций.

Альтернатива MineSkin: генерация выполняется через Minecraft-аккаунт пользователя (вход Microsoft), без платных квот стороннего сервиса.

**Сайт:** https://skin-forgese.vercel.app

---

## Возможности

- Вход через Microsoft (Device Code Flow)
- Генерация signed-текстуры со своего Minecraft-аккаунта
- Очередь, совместимая с MineSkin V2 (`POST /v2/queue`, `GET /v2/queue/:id`)
- Валидация PNG-скинов (64×64 / 64×32)
- Веб-кабинет: Session Token, API Key, статистика
- Плагин для BDEngine с перехватом запросов к MineSkin
- Опциональное сохранение и восстановление исходного скина аккаунта

---

## Быстрый старт

### Требования

- Node.js 18+

### Установка и запуск

```bash
cd server
npm install
npm start
```

Сервис доступен по адресу `http://localhost:3000`.

### Переменные окружения (опционально)

| Переменная | Описание | По умолчанию |
|------------|----------|--------------|
| `PORT` | Порт HTTP | `3000` |
| `SKIN_COOLDOWN_MS` | Минимальная пауза между сменами скина на одном аккаунте | `400` |
| `SKIN_JOB_TIMEOUT_MS` | Таймаут одной генерации | `90000` |

---

## API

**Base URL (production):** `https://skin-forgese.vercel.app`

### Авторизация

Заголовок:

```http
X-Session-Token: <token>
```

или

```http
Authorization: Bearer <token>
```

Token выдаётся после входа на сайте (вкладка «Кабинет»).

### Генерация (own account)

```http
POST /v1/generate/own
Content-Type: multipart/form-data
X-Session-Token: <token>
User-Agent: MyApp/1.0

file: <skin.png>
variant: classic | slim
```

### Очередь (MineSkin-compatible)

```http
POST /v2/queue
X-Session-Token: <token>

# file или url + variant
```

```http
GET /v2/queue/:id
```

Ответ при завершении содержит `texture.value` и `texture.signature`.

### Служебные

| Метод | Путь | Описание |
|-------|------|----------|
| `GET` | `/health` | Проверка доступности |
| `GET` | `/v1/status` | Очередь и статистика |
| `GET` | `/v1/auth/me` | Профиль сессии |
| `POST` | `/v1/skin/backup` | Сохранить текущий скин |
| `POST` | `/v1/skin/restore` | Восстановить скин |

Подробные примеры на разных языках — на сайте, вкладка **API**.

---

## Плагин BDEngine

Файл: `bdengine-plugin/skinfoge-bake.js`

1. Установить как JS-плагин BDEngine.
2. В начале файла задать адрес API:

```js
const API_BASE = 'https://skin-forgese.vercel.app';
const SITE_URL = API_BASE;
```

3. Указать Session Token из кабинета SkinForge.
4. Включить перехват MineSkin — bake голов в редакторе пойдёт через SkinForge.

---

## Структура проекта

```
mineskin-alt/
├── public/
│   ├── index.html      # веб-интерфейс
│   └── favicon.svg
├── server/
│   ├── index.js        # HTTP API
│   ├── microsoft-auth.js
│   ├── auth.js
│   ├── skin.js
│   ├── mineskin-compat.js
│   ├── queue.js
│   └── package.json
├── bdengine-plugin/
│   └── skinfoge-bake.js
└── README.md
```

---

## Как это работает

1. Пользователь авторизуется через Microsoft.
2. Клиент отправляет PNG или URL скина и Session Token.
3. Сервис временно устанавливает скин на Minecraft-профиль.
4. Запрашивается signed texture у Mojang Session Server.
5. Клиенту возвращаются `value` и `signature` для использования в `player_head`.

На одном аккаунте задачи обрабатываются последовательно — это ограничение API смены скина Mojang, а не искусственная квота сервиса.

---

## Безопасность

- Session Token даёт доступ к API SkinForge от имени сессии (в том числе к смене скина). Его не следует публиковать.
- Пароль Microsoft вводится только на официальных страницах Microsoft.
- На диске session token хранится в виде хеша.
- Для production рекомендуется HTTPS и контроль доступа к серверу.

Подробнее — вкладка **FAQ** на сайте.

---

## Ограничения

- Скорость генерации зависит от Mojang и одного аккаунта (типично порядка секунды на текстуру).
- Во время генерации скин на аккаунте временно меняется.
- На serverless-хостинге (например Vercel) in-memory состояние и файловая статистика могут быть ограничены платформой.

---

## Лицензия

Проект предоставляется «как есть», без гарантий. Использование Minecraft / Microsoft API регулируется их условиями обслуживания.


## Security notes

- Set **`TOKEN_ENCRYPTION_KEY`** (long random string) so Microsoft/Minecraft tokens are encrypted at rest in `users.json`.
- Skin URLs are fetched only over HTTPS with SSRF checks (no private IPs, size/time limits). Arbitrary URLs are downloaded by SkinForge and uploaded as files — Mojang is never asked to fetch your URL.
- Skin changes for one account are serialized (per-user lock).
- Queue job status endpoints require the same session that created the job.
- By default the server backs up and restores the account skin after each bake (`AUTO_RESTORE_SKIN=1`). Set to `0` to leave restore to the BDEngine plugin only.
- Vercel remains a poor fit for long-running skin jobs and persistent sessions; prefer a VPS with a real disk for production.
