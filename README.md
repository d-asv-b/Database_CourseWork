[![Backend](https://github.com/d-asv-b/Database_CourseWork/actions/workflows/backend.yml/badge.svg?branch=master)](https://github.com/d-asv-b/Database_CourseWork/actions/workflows/backend.yml)
[![Покрытие строк backend](https://raw.githubusercontent.com/d-asv-b/Database_CourseWork/coverage/coverage.svg)](https://github.com/d-asv-b/Database_CourseWork/blob/coverage/coverage.md)

# Локальный запуск

Понадобятся Docker с Compose и редактор с поддержкой Dev Containers, например Zed или VS Code. PostgreSQL запускается через Docker Compose, а сервер собирается и работает внутри Dev Container.

## 1. Настройте подключение к базе данных

В терминале на своём компьютере перейдите в корень репозитория. Если файла `.env` ещё нет, создайте его из шаблона.

```sh
cp .env.example .env
```

В `.env` задайте пароль в `POSTGRES_PASSWORD` и проверьте, что указано `POSTGRES_HOST=postgres`. Остальные значения можно оставить без изменений.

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

Для интеграционных тестов запустите PostgreSQL и подключите Dev Container к сети по шагам 1–3. Скрипт берёт параметры подключения из корневого `.env`. Для отдельной тестовой базы можно задать `EXCHANGE_TEST_DATABASE_URL` в окружении. Эта переменная имеет приоритет.

Для покрытия используется отдельная сборка с GCC и gcov. Первый запуск может занять несколько минут. Отчёт по файлам сохраняется в `backend/build/coverage/coverage.md`, бейдж — в `backend/build/coverage/coverage.svg`. В расчёт входят исполняемые строки из `backend/src`, включая код, который тесты не вызывали. Строки заголовков и шаблонов учитываются один раз.

GitHub Actions показывает отчёт в сводке запуска Backend для каждого pull request. После успешной проверки `master` workflow обновляет ветку `coverage`. Нажмите на бейдж покрытия, чтобы увидеть разбивку по файлам.
