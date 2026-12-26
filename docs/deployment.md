# Релиз и восстановление R04

Цели учебного стенда согласованы до испытаний. Доступность за календарный месяц
не ниже 99% по HTTPS /ready с проверкой каждую минуту, включая плановые простои.
Допустимая потеря по времени (RPO) — 24 часа. Время восстановления (RTO) — 30 минут.
Проверка на двух проектах Docker Compose измеряет возраст последней сохранённой
контрольной записи к моменту остановки и время от начала остановки до проверки
данных, HTTPS и повторного исполнения S03. Образы и копия на резервном хосте
уже подготовлены. Одиночный прогон не измеряет месячную доступность.

## Чистый хост

Linux amd64, Git, Bash, OpenSSL, curl, tar, Docker Engine с Compose v2 и BuildKit.
Нужны интернет для сборки, свободные TCP 80/443 и постоянный диск под Docker.
Выполняйте из корня checkout выбранного релиза на доверенном хосте.
Не используйте корневой docker-compose.yaml разработки. Для внешнего доступа
заранее направьте DNS на сервер и замените localhost на домен без схемы и порта.
Сохраните значения SITE_HOST, RELEASE_TAG и имя проекта для последующих команд.

```bash
export SITE_HOST=localhost RELEASE_TAG=$(git rev-parse --short HEAD)
dc() { docker compose -p exchange-release -f deploy/compose.yaml "$@"; }
bash deploy/init.sh
dc --profile ops config -q
dc --profile ops build api ops edge
dc up -d --wait db
dc run --rm -T ops migrate
dc up -d --wait api edge
dc ps
```

Caddy создаёт локальный корневой сертификат не мгновенно, а при первом выпуске
сертификата для сайта. У edge нет healthcheck, поэтому `dc up --wait` не ждёт
готовности CA. Для localhost дождитесь появления корневого сертификата
локального CA и скопируйте его из доверенного контейнера. Для публичного
домена используйте обычное доверие ОС и `curl -fsS "https://$SITE_HOST/ready"`.
Не отключайте проверку сертификатов.

```bash
rm -f deploy/secrets/local-ca.crt
for attempt in $(seq 1 60); do
    if dc cp edge:/data/caddy/pki/authorities/local/root.crt \
        deploy/secrets/local-ca.crt 2>/dev/null &&
        test -s deploy/secrets/local-ca.crt; then
        break
    fi
    if [ "$attempt" -eq 60 ]; then
        echo 'Caddy root CA не появился' >&2
        exit 1
    fi
    sleep 1
done
curl -fsS --retry 10 --retry-all-errors --retry-delay 1 \
    --cacert deploy/secrets/local-ca.crt https://localhost/ready
```

Ожидается status=ready. Caddy раздаёт UI, обслуживает HTTPS и проксирует
/api/*, /health и /ready на backend. PostgreSQL и API не публикуют портов,
обмен с БД идёт внутри закрытой сети проекта. Допускайте к Docker, диску,
сетям и резервным копиям только доверенных операторов. Включите шифрование
диска и внешнего хранилища. Логику CORS и Secure cookie не отключайте.

## Внешний Traefik

Если на хосте уже работает внешний Traefik, добавьте к основному файлу
необязательный `deploy/compose.traefik.yaml`. Без него основной режим не
меняется. Для тегов `!reset` и `!override` нужен Docker Compose 2.24.4 или
новее; проверьте `docker compose version`. Пример проверен на 5.8.1.

Внешний Traefik должен быть подключён к пользовательской сети Docker. По
умолчанию это сеть `traefik`, другое имя задаётся `TRAEFIK_NETWORK`; сеть
должна существовать до запуска. В статической конфигурации Traefik задайте
entrypoint для HTTPS (по умолчанию в метках `websecure`) и certificate
resolver (по умолчанию `letsencrypt`). Имена переопределяются
`TRAEFIK_ENTRYPOINT` и `TRAEFIK_CERT_RESOLVER`. TLS завершает Traefik, а
правило `Host(...)` направляет запросы на `exchange-edge:80` по явно
указанной сети и порту. DNS домена `SITE_HOST` должен указывать на Traefik,
а не на edge.

Override снимает публикацию портов edge через `ports: !reset []` и не
публикует api и db. Edge подключается к закрытой сети проекта и внешней сети
Traefik, получает `SITE_HOST=:80` и слушает HTTP только внутри сети. API
сохраняет `SERVER_CORS_ORIGIN=https://${SITE_HOST}` и
`AUTH_SECURE_COOKIE=true`: браузер работает с внешним HTTPS. `SITE_HOST`
обязателен, чтобы не опубликовать случайный localhost.

```bash
export SITE_HOST=exchange.example.com RELEASE_TAG=$(git rev-parse --short HEAD)
export TRAEFIK_NETWORK=traefik TRAEFIK_ENTRYPOINT=websecure
export TRAEFIK_CERT_RESOLVER=letsencrypt
dc() { docker compose -p exchange-release -f deploy/compose.yaml \
    -f deploy/compose.traefik.yaml "$@"; }
bash deploy/init.sh
dc --profile ops config -q
dc --profile ops build api ops edge
dc up -d --wait db
dc run --rm -T ops migrate
dc up -d --wait api edge
dc ps
curl -fsS "https://$SITE_HOST/ready"
```

Ожидается status=ready. У db, api и edge не должно быть опубликованных
портов на хосте. Traefik должен увидеть router `exchange`; если контейнер
не обнаружен, проверьте, что Traefik и edge подключены к одной внешней сети
и метка `traefik.docker.network` указывает её.

### Сборка трёх образов

`dc --profile ops build api ops edge` собирает три образа из
`deploy/Dockerfile` с общим контекстом (корень репозитория) и разными target.
Первый stage `build` компилирует backend с vcpkg и CMake, BuildKit
переиспользует его для api и ops. Target `api` добавляет бинарник
`exchange_backend` в Ubuntu 24.04 и запускает его от UID 10001. Сервис `ops`
(профиль `ops`, образ `exchange-tools`) собирает target `tools` на
`postgres:18-trixie`: миграции, резервные операции и `exchange_scenario`.
Target `edge` собирает frontend на Node 24 (`npm ci` и `npm run build` по
`docs/openapi.yaml`) и кладёт статику в Caddy 2; он же проксирует `/api/*`,
`/health` и `/ready` на api. Тег `RELEASE_TAG` должен быть одинаковым при
сборке и запуске, иначе Compose возьмёт другой образ или попытается его
собрать. Образ db не собирается и берётся из `postgres:18-trixie`.

### Публикация в GHCR

Workflow `release.yml` запускается только по тегу вида `v*`. Задача `gate`
проверяет, что имя тега допустимо для Docker, а коммит тега входит в `master`,
и требует успешного завершения самых новых запусков `Backend` и `Frontend` на
событии `push` в `master` для точного `GITHUB_SHA`. Запуски `pull_request`,
`workflow_dispatch`, пропущенные, упавшие, отменённые, а также более старые
запуски не засчитываются; отсутствие запуска или превышение лимита ожидания
завершает проверку ошибкой. Только после успеха `gate` задача `publish` собирает
`api`, `ops` и `edge` и после успешной сборки всех трёх образов публикует их в
GitHub Container Registry с встроенным `GITHUB_TOKEN`. Права workflow ограничены
`contents: read`, `actions: read` и `packages: write`; отдельный PAT не нужен.
Первая публикация создаёт пакеты в пространстве имён репозитория.

Образы называются `exchange-api`, `exchange-tools` и `exchange-edge` и
размещаются по пути `ghcr.io/<owner>/<repository>/`. Каждый релиз получает
два тега: сам `v*`-тег и полный 40-символьный SHA коммита. Тег `latest` не
публикуется. В workflow префикс реестра вычисляется из `GITHUB_REPOSITORY` в
нижнем регистре, поэтому имя совпадает с `IMAGE_REGISTRY` из примера ниже.

Чтобы использовать опубликованные образы, не собирайте их на релизном хосте:
задайте `IMAGE_REGISTRY` с завершающей косой чертой и скачайте нужный тег.
Для публичных пакетов вход в GHCR не требуется; если пакеты закрыты,
выполните `docker login ghcr.io -u <github-user>` с токеном, у которого есть
право `read:packages`.

```bash
export SITE_HOST=exchange.example.com RELEASE_TAG=v1.0.0
export IMAGE_REGISTRY=ghcr.io/d-asv-b/database_coursework/
dc() { docker compose -p exchange-release -f deploy/compose.yaml "$@"; }
bash deploy/init.sh
dc --profile ops config -q
dc --profile ops pull api ops edge
dc up -d --wait db
dc run --rm -T ops migrate
dc up -d --wait api edge
dc ps
```

Для Traefik добавьте к `dc` файл `-f deploy/compose.traefik.yaml` и
экспортируйте переменные Traefik из раздела выше. Вместо `v*`-тега можно
указать полный SHA коммита из того же релиза. Без `IMAGE_REGISTRY` Compose
локальные имена `exchange-*` и собирает образы из checkout, как описано выше.

Для ручного выпуска в Dockhand и через внешний Traefik есть автономный
`deploy/compose.registry.yaml`: он не содержит `build:`, скачивает только
опубликованные образы GHCR и требует явный `RELEASE_TAG` без `latest`. Первый
запуск, обновление `backup → stop → migrate → start → HTTPS ready`, откат и
работа с секретами описаны в [runbook.md](runbook.md). Файл не заменяет
`deploy/compose.yaml` и процедуры R04 ниже.

## Первый администратор

Миграции создают роли TRADER (0) и ADMIN (15), но не назначают ADMIN
пользователям. Регистрация всегда выдаёт только TRADER, независимо от
порядка и числа аккаунтов. Автоматического повышения первого
зарегистрированного нет. Назначайте ADMIN только подтверждённому аккаунту.

Зарегистрируйте нужный аккаунт через UI или `/api/v1/auth/register` и
убедитесь, что его email подтверждён владельцем. Затем задайте этот email
в `ADMIN_EMAIL` и выполните назначение от owner через одноразовый ops.
Команда завершится ошибкой, если аккаунт не найден или заблокирован.
Повторный запуск безопасен: существующая связь роли не дублируется.

```bash
export ADMIN_EMAIL=admin@example.com
dc run --rm -T -e ADMIN_EMAIL="$ADMIN_EMAIL" --entrypoint bash ops -c '
    set -euo pipefail
    export PGPASSWORD="$(cat /run/secrets/owner_password)"
    exec psql -X -v ON_ERROR_STOP=1 -v email="$ADMIN_EMAIL"
' <<'SQL'
BEGIN;
SELECT set_config('bootstrap.email', :'email', true) AS bootstrap_email \gset
DO $$
DECLARE
    target bigint;
BEGIN
    SELECT id INTO STRICT target
    FROM users
    WHERE email = current_setting('bootstrap.email') AND status = 'ACTIVE';
    INSERT INTO user_roles (user_id, role_id)
    SELECT target, id FROM roles WHERE name = 'ADMIN'
    ON CONFLICT (user_id, role_id) DO NOTHING;
END $$;
COMMIT;
SQL
```

Проверьте, что ADMIN назначен только подтверждённому аккаунту.

```bash
dc run --rm -T --entrypoint bash ops -c '
    set -euo pipefail
    export PGPASSWORD="$(cat /run/secrets/owner_password)"
    exec psql -X -v ON_ERROR_STOP=1
' <<'SQL'
SELECT u.email, u.status, r.name, r.permission_code
FROM users u
JOIN user_roles ur ON ur.user_id = u.id
JOIN roles r ON r.id = ur.role_id
WHERE r.name = 'ADMIN'
ORDER BY u.email;
SQL
```

API читает роли и статус из БД при каждом запросе, поэтому новая роль
действует и для уже выданного access-токена. Но интерфейс запрашивает
профиль `/api/v1/auth/me` при входе и восстановлении сессии. После
назначения обновите страницу или выйдите и войдите снова, чтобы получить
обновлённый профиль с ADMIN. При восстановлении из копии роли уже входят
в дамп; повторяйте назначение только для нового стенда или намеренной
ротации администраторов.

## Полномочия и остановка

init.sh создаёт два независимых пароля в deploy/secrets с umask 077.
Храните их в менеджере секретов отдельно от копий. Повторный init не меняет
пароли. Не заменяйте owner на существующем томе без ротации в PostgreSQL.
Секрет owner доступен только БД и одноразовому ops. Запускайте ops с -T,
чтобы psql читал пароль из pipe. API читает только app и запускается с UID 10001.
Роль exchange_app не владеет схемой, не создаёт роли, таблицы и БД.
Миграции и выдача прав вынесены в ops migrate. Смена пароля app требует
остановки API, обновления файла, повторного migrate и пересоздания api.

Один backend и одна БД. Нет HA, синхронного резерва, WAL-архива и PITR.
T05 использует выделенную сессию с advisory lock. При потере владения
проверьте журналы и восстановление рынков, не запускайте второго писателя.
Для обновления сначала соберите образы нового релиза, затем сделайте копию,
остановите трафик и выполните следующие команды.

```bash
dc stop edge api
dc run --rm -T ops migrate
dc up -d --wait api edge
```

SIGTERM доставляется серверу напрямую через exec. Сервер останавливает
симуляцию, снимает ожидающие команды и ждёт активные до отключения БД.
После 90 секунд Docker может завершить процесс принудительно. Проверьте
`dc logs api`, /ready и состояние рынков. После перезапуска RUNNING переходит
в PAUSED. Возобновление требует явного решения администратора.

## Связанная копия

При первом запуске создайте эталонный S03 на временной БД либо положите
готовый доверенный архив этой же версии схемы в deploy/backups/scenario.json.
record откажется перезаписать файл. S03 хранит отдельный опыт симуляции.
Это не журнал всех команд боевой БД. Не запускайте миграции и не меняйте
архив во время копирования. После смены схемы сохраните старый комплект
и опубликуйте новый совместимый архив.

```bash
dc run --rm -T ops record
name=$(date -u +copy-%Y%m%dT%H%M%SZ)
dc run --rm -T ops backup "$name"
dc run --rm -T --entrypoint tar ops -C /backups -cf - "$name" |
    ssh backup-host "umask 077; cat > /vault/$name.tar"
```

Замените backup-host и /vault на отдельный доверенный сервер и каталог.
Используйте `set -euo pipefail` в задании планировщика. Запускайте backup
и отправку каждые 12 часов, проверяйте результат, целостность и возраст
внешней копии. Настройте оповещение при сбое и до достижения 24 часов.
Храните минимум предыдущую проверенную копию. Корневой каталог комплекта
содержит exchange.dump, scenario.json и manifest.json с UTC и SHA-256 обоих
файлов. Проверка хешей выявляет повреждение, но не подтверждает происхождение.
Защитите хранилище от подмены и удаления. Не публикуйте дампы в Git или CI.

## Восстановление на отдельном сервере

Оградите новый стенд от клиентского трафика до проверки и исключите работу
двух экземпляров с одними клиентами. Используйте тот же commit и версии
образов. Выполните блок чистого хоста только до `dc up -d --wait db`
включительно. Том должен быть новым. Не запускайте migrate до restore.
Подставьте имя проверенной копии. Доверяйте источнику tar и SQL дампа.

```bash
set -euo pipefail
name=copy-YYYYMMDDTHHMMSSZ
ssh backup-host "cat /vault/$name.tar" | tar -C deploy/backups -xf -
dc run --rm -T ops restore "$name"
dc run --rm -T ops replay
dc up -d --wait api edge
dc ps
```

Повторите проверку HTTPS, проверьте историю и остатки по контрольным записям,
журнал recovery и права администратора. Перед переключением DNS убедитесь,
что старый писатель остановлен. При ошибке не открывайте трафик. Сохраните
исходные файлы и повторите на новом пустом томе. restore проверяет оба хеша,
внутренний хеш S03 и версии схемы, применяет pg_restore в одной транзакции,
затем проверяет миграции и восстанавливает права с новыми локальными секретами.
Запись файла сценария и транзакция PostgreSQL не атомарны между собой.

## Испытание

`bash deploy/drill.sh` на отдельном Linux-хосте проверяет **закоммиченный HEAD**.
Скрипт создаёт два временных проекта с уникальными именами, секретами и томами.
Источник получает контрольную запись до копии и вторую после неё. На целевом
стенде остаётся только первая. Скрипт проверяет остановку API, запреты для роли,
отсутствие публикации PostgreSQL, HTTPS /ready и логическую сверку S03 через replay.
После прогона тестовые тома удаляются. Строка с результатами попадает в stdout
и сводку GitHub Actions. Сборка образов, внешний транспорт и смена DNS
в RTO этого упражнения не входят. В реальном инциденте учитывайте их отдельно.

## Результат Docker-испытания

[GitHub Actions, 24 декабря 2026, 23:56:38 UTC](https://github.com/d-asv-b/Database_CourseWork/actions/runs/51688305220/job/159780241499)
проверил commit `14304d6` на Ubuntu 24.04. Два проекта Compose на одном
runner использовали отдельные тома PostgreSQL 18 и разные пароли. Архив S03
записан для seed 789 и 100 команд. Исходный backend завершился с кодом 0.
В восстановленной БД осталась одна из двух контрольных записей. Запись,
добавленная после dump, в копию не вошла. HTTPS /ready и replay прошли.

| Показатель | Цель | Результат |
|---|---|---|
| RPO | ≤ 24 ч | 2 055 мс |
| RTO | ≤ 30 мин | 14 752 мс |
| Доступность | ≥ 99% за месяц | Требуется месячный мониторинг |

Это единичное испытание на малой БД сразу после копирования. Возраст
восстанавливаемой точки в эксплуатации зависит от расписания и успешности
вывоза копий. Замер не моделирует потерю хоста, большой объём данных или
недоступность хранилища.
