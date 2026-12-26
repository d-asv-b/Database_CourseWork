[![Backend](https://github.com/d-asv-b/Database_CourseWork/actions/workflows/backend.yml/badge.svg?branch=master)](https://github.com/d-asv-b/Database_CourseWork/actions/workflows/backend.yml)
[![Покрытие строк backend](https://raw.githubusercontent.com/d-asv-b/Database_CourseWork/coverage/coverage.svg)](https://github.com/d-asv-b/Database_CourseWork/blob/coverage/coverage.md)

[Развёртывание, резервное копирование и восстановление в Docker](docs/deployment.md)
[Ручной выпуск через Dockhand и Traefik](docs/runbook.md)

# Локальный запуск

Понадобятся Docker с Compose и редактор с поддержкой Dev Containers, например Zed или VS Code. PostgreSQL запускается через Docker Compose, а сервер собирается и работает внутри Dev Container.

## 1. Настройте подключение к базе данных

В терминале на своём компьютере перейдите в корень репозитория. Если файла `.env` ещё нет, создайте его из шаблона.

```sh
cp .env.example .env
```

В `.env` задайте пароль в `POSTGRES_PASSWORD` и проверьте, что указано `POSTGRES_HOST=postgres`. Для frontend на `http://localhost:5173` оставьте `SERVER_CORS_ORIGIN` из шаблона. Если frontend открыт по другому адресу, укажите его точный Origin со схемой и портом, без пути и завершающего слеша. Без доверенного Origin сервер не запустится.

Внутри Dev Container адрес `localhost` указывает на сам контейнер разработки. По имени `postgres` сервер найдёт базу данных в общей сети Docker.

## 2. Запустите PostgreSQL

В том же терминале выполните команду и дождитесь, пока база будет готова принимать подключения.

```sh
docker compose up -d --wait
```

## 3. Подключите Dev Container к базе данных

Откройте корень репозитория в редакторе и запустите Dev Container. При первом создании контейнера CMake автоматически настроит сборку, а vcpkg установит зависимости. Это может занять несколько минут.

На своём компьютере выведите список запущенных контейнеров.

```sh
docker ps --format 'table {{.Names}}\t{{.Image}}'
```

Найдите контейнер разработки и подставьте его имя вместо `DEV_CONTAINER_NAME`.

```sh
docker network connect exchange-dev DEV_CONTAINER_NAME
```

Этот шаг нужно повторить, если вы пересоздали Dev Container.

Перед запуском сервера примените [миграции PostgreSQL](database/README.md).

## 4. Соберите и запустите сервер

В терминале **внутри Dev Container** из корня репозитория выполните следующие команды.

```sh
cd backend
cmake --build --preset debug
./run.sh
```

Скрипт `run.sh` загрузит настройки из корневого `.env` и запустит сервер. Оставьте этот терминал открытым.

## 5. Проверьте запуск

Откройте [/health](http://localhost:8080/health) и [/ready](http://localhost:8080/ready) в браузере. Чтобы увидеть HTTP-коды ответов, выполните на своём компьютере в отдельном терминале следующие команды.

```sh
curl -i http://localhost:8080/health
curl -i http://localhost:8080/ready
```

При успешном запуске оба запроса вернут HTTP 200. Если сервер работает, но потерял связь с PostgreSQL, `/health` продолжит возвращать 200, а `/ready` вернёт 503.

## Демонстрационный HTTP API

`POST /api/v1/demo/echo` передаёт ID и сумму как параметры SQL и возвращает их вместе с временем PostgreSQL в UTC. Контракт описан в [OpenAPI](docs/openapi.yaml).

```sh
curl -i http://localhost:8080/api/v1/demo/echo \
  -H 'Content-Type: application/json' \
  -H 'X-Correlation-Id: demo-42' \
  --data '{"id":"9223372036854775807","amount":"123.00000000000000000001"}'
```

Передавайте `BIGINT` и `Decimal` JSON-строками. API принимает до 16 КиБ несжатого JSON. Drogon обрывает приём тела свыше 64 КиБ на уровне HTTP. Ошибки приложения содержат `code`, `message` и `correlation_id`. Идентификатор также возвращается в `X-Correlation-Id` и попадает в журнал вместе с маршрутом, статусом и длительностью запроса.

SQL выполняется в пуле. При переполнении очереди API отвечает 503. Если задача пролежала в очереди дольше лимита или PostgreSQL остановил запрос по тайм-ауту, API отвечает 504. Лимиты пула задаются `POSTGRES_QUEUE_SIZE` и `POSTGRES_TIMEOUT_MS`.

## Аутентификация

Зарегистрируйте пользователя через `POST /api/v1/auth/register`. Для входа отправьте email и пароль в JSON на `POST /api/v1/auth/login`. Сервер вернёт access-токен в JSON и установит HttpOnly cookie `refresh_token`. По умолчанию access действует 15 минут, а сессия завершается через 7 дней после входа.

- Для `login`, `refresh` и `logout` нужен заголовок `X-CSRF-Protection: 1`. Браузер добавляет `Origin` сам. В других клиентах задайте его равным `SERVER_CORS_ORIGIN`.
- При запросах с другого origin используйте `credentials: "include"`. С cookie `SameSite=Strict` frontend и API должны находиться на одном сайте. Для локальной разработки используйте одно имя хоста для обоих сервисов. Если браузер не принимает Secure cookie по HTTP, только в локальном окружении задайте `AUTH_SECURE_COOKIE=false`. В production используйте HTTPS.
- Храните access-токен в памяти и передавайте его в `Authorization: Bearer <token>` для `GET /api/v1/auth/me`.
- Обновляйте токены через `POST /api/v1/auth/refresh`. Выполняйте одно обновление за раз. Перед `POST /api/v1/auth/logout` дождитесь завершения обновления, чтобы отправить актуальную cookie. После выхода удалите access-токен из памяти.

## Остановка и повторный запуск

Чтобы остановить сервер, нажмите `Ctrl+C` в терминале, где запущен `run.sh`. Чтобы остановить PostgreSQL с сохранением данных, выполните следующую команду из корня репозитория на своём компьютере.

```sh
docker compose stop
```

Для повторного запуска выполните шаг 2 и запустите `./run.sh` из каталога `backend` в том же Dev Container. Если меняли исходный код, сначала пересоберите сервер командой `cmake --build --preset debug`.

## Тесты и покрытие backend

Запускайте тесты из корня репозитория внутри Dev Container. Скрипт сам собирает backend и тесты.

| Команда | Что запускается |
|---|---|
| `./backend/test.sh` | Все тесты, включая PostgreSQL |
| `./backend/test.sh --unit` | Только модульные тесты, без базы и `.env` |
| `./backend/test.sh --integration` | Только интеграционные тесты |
| `./backend/test.sh --coverage` | Все тесты со сбором покрытия строк |
| `./backend/test.sh --coverage --unit` | Покрытие только модульными тестами |
| `./backend/test.sh --sanitize` | ASan и UBSan в локальной сборке Debug |

Для интеграционных тестов запустите PostgreSQL по шагам 1–3. Нужны клиентские утилиты PostgreSQL и право CREATEDB. Укажите POSTGRES_HOST, POSTGRES_PORT, POSTGRES_USER и POSTGRES_PASSWORD в окружении или корневом `.env`. Для каждого параметра приоритет имеют переменные окружения (сначала `POSTGRES_*`, затем `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`). Недостающие значения берутся из `.env`.

Запускайте интеграционные тесты через `backend/test.sh`. Скрипт создаёт базу `exchange_test_*` из template0, применяет миграции, загружает фикстуры и удаляет базу при выходе. Имя рабочей базы и внешний EXCHANGE_TEST_DATABASE_URL игнорируются.

Для отдельной проверки SQL выполните `bash tests/with_database.sh`. Для просмотра данных используйте `bash tests/with_database.sh psql -X`. Тестовые пользователи имеют недействительные хеши паролей. Два ASK резервируют 0.02 из 0.1 BTC продавца. Скрипт replay.sql дважды моделирует три перевода USDT с seed 0.09, проверяет сохранение общей суммы USDT после каждого перевода, сравнивает последовательности остатков и сверяет все счета с fixture.baseline после отката.

Для покрытия используется отдельная сборка с GCC и gcov. Первый запуск может занять несколько минут. Отчёт по файлам сохраняется в `backend/build/coverage/coverage.md`, бейдж — в `backend/build/coverage/coverage.svg`. В расчёт входят исполняемые строки из `backend/src`, включая код, который тесты не вызывали. Строки заголовков и шаблонов учитываются один раз.

GitHub Actions показывает отчёт в сводке запуска Backend для каждого pull request. После успешной проверки `master` workflow обновляет ветку `coverage`. Нажмите на бейдж покрытия, чтобы увидеть разбивку по файлам.
