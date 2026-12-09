# Прямоугольники — сетевая игра

Два игрока на одном столе, остальные смотрят. Три готовых стола, броски кубиков считает сервер,
поэтому подкрутить результат из браузера нельзя.

![Лобби: три стола и локальные режимы](docs/screenshots/lobby.png)

![Партия в разгаре: два поля, кубики и счёт](docs/screenshots/game.png)

<table>
<tr>
<td width="50%"><img src="docs/screenshots/finish.png" alt="Партия решена: предложение закончить раунд"></td>
<td width="50%"><img src="docs/screenshots/mobile.png" alt="Мобильная вёрстка"></td>
</tr>
</table>

## Что внутри

```
online/
├── server.js          сервер: комнаты, WebSocket, правила
├── package.json       зависимость ws
├── nginx.conf         пример конфига nginx
├── docs/screenshots   скриншоты
└── public/
    └── index.html     клиент: поле, кубики, комнаты
```

## Запуск

### 1. Node.js

Нужен Node.js 18 или новее. Проверить:

```bash
node --version
```

Установить зависимости в папке `online`:

```bash
cd online
npm install
```

Запустить:

```bash
node server.js
```

Сервер слушает порт 8080. Для локальной проверки откройте `http://localhost:8080` —
сервер сам отдаёт страницу из `public/`.

Порт можно поменять:

```bash
PORT=9000 node server.js
```

Windows PowerShell:

```powershell
$env:PORT=9000; node server.js
```

### 2. nginx

Скопируйте `public/` на сервер, например в `/var/www/rectangles/public`,
и подключите конфиг из `nginx.conf`, заменив `server_name` и `root` на свои.

```bash
sudo cp nginx.conf /etc/nginx/sites-available/rectangles
sudo ln -s /etc/nginx/sites-available/rectangles /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

Ключевой блок — проксирование WebSocket:

```nginx
location /ws {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
}
```

Без этих строк соединение будет обрываться сразу после подключения.

### 3. Автозапуск

Через pm2, чтобы сервер поднимался после перезагрузки:

```bash
npm install -g pm2
pm2 start server.js --name rectangles
pm2 save
pm2 startup
```

### 4. HTTPS

Если сайт работает по HTTPS, клиент сам переключится на `wss://`
(адрес строится из `location`). Дополнительных настроек в коде не нужно.

## Как играть

1. Открыть страницу, ввести имя.
2. В списке три стола. Первые два вошедших становятся игроками, остальные — наблюдателями.
3. Игроки ходят по очереди, матч идёт до двух побед.
4. Наблюдатели видят поле и счёт, но кнопки у них неактивны.

Освободился стол — можно зайти в него и занять место игрока.
Если игрок вышел во время партии, раунд сбрасывается, чтобы второй не остался один.

## Что проверяет сервер

Сервер не доверяет браузеру: он сам бросает кубики, проверяет ход, размер фигуры
по выпавшим числам, попадание в стартовую точку, касание своих фигур и границы листа.
Клиент лишь отправляет намерение «поставить сюда», а применяет его сервер.

## Диагностика

```
GET /health  →  {"ok":true,"rooms":3}
```

Если столы не подключаются:

- откройте консоль браузера — там будет видно, установилось ли WebSocket-соединение;
- проверьте `curl http://127.0.0.1:8080/health` на сервере;
- убедитесь, что в nginx есть блок `/ws` с заголовками `Upgrade` и `Connection`;
- при HTTPS адрес должен быть `wss://`, иначе браузер заблокирует соединение.
