# SkinForge — Free Minecraft Skin Texture API

Community-powered альтернатива MineSkin.  
**Текущая версия — каркас с имитацией генерации.**

## Возможности (сейчас)

- Одностраничный фронтенд (один HTML)
- API совместимое по духу с MineSkin v2 (`/v1/queue` + polling)
- Очередь задач
- Загрузка по URL / файлу / (в будущем base64)
- Статус пула и очереди
- Заготовки под Microsoft-авторизацию и донорство аккаунтов

## Важно

- Реальная смена скинов **не реализована**. Сейчас возвращаются фейковые `textureValue`.
- Хранение Microsoft-токенов и массовая смена скинов несут серьёзные риски (ToS, безопасность, баны аккаунтов).
- Используйте только на свой страх и риск.

## Быстрый старт (локально)

### 1. Требования
- Node.js 18+ 

### 2. Установка

```bash
cd mineskin-alt/server
npm install
```

### 3. Запуск

```bash
npm start
# или с авто-перезагрузкой:
npm run dev
```

Сервер поднимется на `http://localhost:3000` и будет доступен во всей локальной сети (`0.0.0.0`).

### 4. Открыть сайт

- На этом компьютере: http://localhost:3000
- С телефона / другого ПК в той же Wi-Fi/LAN: http://<IP-вашего-компьютера>:3000

Узнать свой локальный IP:

```bash
# Linux / macOS
ip addr show | grep "inet " 
# или
hostname -I

# Windows
ipconfig
```

Ищите адрес вида `192.168.x.x` или `10.x.x.x`.

### 5. Проверка API

```bash
curl -X POST http://localhost:3000/v1/queue \
  -H "Content-Type: application/json" \
  -H "User-Agent: TestApp/1.0" \
  -d '{"url":"https://textures.minecraft.net/texture/1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713ebded0","variant":"classic"}'
```

Потом проверяйте статус по `jobId`.

## Структура

```
mineskin-alt/
├── public/
│   └── index.html          # весь фронтенд
├── server/
│   ├── index.js            # Express сервер
│   ├── queue.js            # очередь + имитация генерации
│   └── package.json
└── README.md
```

## Следующие шаги (что нужно доделать)

1. **Microsoft OAuth + Xbox Live + Minecraft Services**  
   Получение access/refresh токенов пользователя.

2. **Пул донорских аккаунтов**  
   Безопасное шифрованное хранение токенов + cooldown + ротация.

3. **Реальная смена скина**  
   `POST https://api.minecraftservices.com/minecraft/profile/skins`  
   + получение signed texture из профиля.

4. **База данных**  
   PostgreSQL / SQLite для jobs, пользователей, аккаунтов.

5. **Очередь**  
   Заменить in-memory на Redis + BullMQ.

6. **Защита**  
   Rate-limit, CAPTCHA, мониторинг абьюза.

## Лицензия / Дисклеймер

Проект предоставляется «как есть».  
Автор не несёт ответственности за блокировки аккаунтов, нарушение ToS или любые убытки.
