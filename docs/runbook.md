# Runbook: ручной выпуск через Dockhand и Traefik (R05)

Этот runbook дополняет [R04: развёртывание и восстановление](deployment.md), а не
заменяет его. `deploy/compose.yaml`, `deploy/compose.traefik.yaml`, `deploy/drill.sh`
и документированные там процедуры R04 сохраняются без изменений.

`deploy/compose.registry.yaml` — автономный compose-файл без `build:`. Он скачивает
опубликованные образы GHCR и подключает edge к внешнему Traefik. Используйте его
для ручного выпуска в Dockhand или через `docker compose`. Тег `latest` не
используется: `RELEASE_TAG` должен быть явным `v*`-тегом релиза или полным
40-символьным SHA его коммита.

## Предпосылки

- Linux amd64, Docker Engine и Compose v2.24.4+ (`!reset`/`!override` не нужны
  этому файлу, но нужны для R04 override), Git, Bash, OpenSSL, curl, tar.
- DNS домена уже указывает на хост с Traefik. Traefik слушает 443 и сам получает
  и продлевает сертификат; DNS должен указывать на Traefik, а не на edge.
- Внешняя сеть Traefik существует до запуска, по умолчанию `traefik`. Статическая
  конфигурация Traefik задаёт HTTPS entrypoint (`websecure`) и certificate
  resolver (`letsencrypt`). Имена переопределяются переменными ниже.
- На хосте есть checkout нужного релиза на доверенном диске. Проверьте, что
  checkout и тег образа соответствуют одному коммиту:

```bash
git fetch --tags origin
git checkout v1.0.0
git rev-parse HEAD
```

Для приватных пакетов GHCR выполните на хосте Docker (и в окружении Dockhand)
`docker login ghcr.io -u <github-user>` с токеном только с правом
`read:packages`. Для публичных пакетов вход не нужен.

## Безопасные секреты

```bash
bash deploy/init.sh
chmod 700 deploy/secrets
chmod 600 deploy/secrets/owner deploy/secrets/app
```

`init.sh` с `umask 077` создаёт `deploy/secrets/owner` и `deploy/secrets/app` по
32 случайных байта в hex. Повторный запуск не меняет существующие пароли.
Каталоги `deploy/secrets/` и `deploy/backups/` исключены из Git и не попадают в
образы. Не публикуйте их, не копируйте в переписку и не задавайте пароли через
переменные окружения compose или аргументы командной строки.

- `owner` доступен только PostgreSQL и одноразовому `ops`; `app` читает только
  API. Не заменяйте `owner` на существующем томе без ротации в PostgreSQL.
- Храните копию секретов и резервные копии в отдельном менеджере секретов и
  шифрованном внешнем хранилище. Доступ к `deploy/backups/` равносилен доступу к
  дампам и `scenario.json`.
- Ограничьте доступ к Dockhand и Docker socket только доверенными операторами.
  Не публикуйте веб-интерфейс Dockhand в интернет без аутентификации и HTTPS.
- Не отключайте `AUTH_SECURE_COOKIE`, проверку CORS и TLS. PostgreSQL, API и edge
  не публикуют порты на хосте; наружу выходит только Traefik.
- Смена пароля `app` требует остановки API, обновления файла, повторного
  `dc run --rm -T ops migrate` и пересоздания API, как описано в R04.

Экспортируйте параметры один раз для текущей оболочки:

```bash
export SITE_HOST=exchange.example.com
export RELEASE_TAG=v1.0.0
export TRAEFIK_NETWORK=traefik
export TRAEFIK_ENTRYPOINT=websecure
export TRAEFIK_CERT_RESOLVER=letsencrypt
dc() { docker compose -p exchange-release -f deploy/compose.registry.yaml "$@"; }
```

Если сети ещё нет, создайте её один раз: `docker network create traefik`
(или укажите существующую в `TRAEFIK_NETWORK`).

## Первый запуск

Проверьте конфигурацию, скачайте образы и поднимите базу:

```bash
dc --profile ops config -q
dc --profile ops pull
dc up -d --wait db
dc run --rm -T ops migrate
dc up -d --wait api edge
dc ps
```

Затем обязательно проверьте HTTPS и готовность приложения:

```bash
curl -fsS "https://$SITE_HOST/ready"
```

Ожидается HTTP 200 и JSON со status `ready`. Не используйте `curl -k` и не
отключайте проверку сертификатов. Если запрос не проходит, проверьте
`dc logs edge api`, DNS и router `exchange` в Traefik; не открывайте трафик до
успешной проверки.

В Dockhand создайте stack из checkout этого релиза с compose-файлом
`deploy/compose.registry.yaml` и теми же значениями переменных окружения
(`SITE_HOST`, `RELEASE_TAG`, `TRAEFIK_*`). Файлы `deploy/secrets/{owner,app}`
должны уже существовать в каталоге проекта на хосте, а `deploy/backups/` быть
доступным для записи. Поскольку `build:` отсутствует, Dockhand должен только
скачать образы. Если Dockhand не выполняет одноразовые команды, миграцию и
проверку выполните из терминала на хосте командами выше.

Назначение первого администратора и создание эталонного `scenario.json` для
резервных копий описаны в R04 (`deployment.md`). Выполните
`dc run --rm -T ops record` на новом стенде до первой копии; без
`deploy/backups/scenario.json` команда `backup` завершится ошибкой.

## Обновление: backup → stop → migrate → start → HTTPS ready

Сохраните старый и новый теги. Выполняйте команды обновления с
`set -euo pipefail`, чтобы ошибка на любом шаге останавливала процесс. Пока
старый релиз обслуживает трафик, сделайте копию старого релиза и вывезите её с
хоста:

```bash
export OLD_TAG=v1.0.0
export NEW_TAG=v1.1.0

name=$(date -u +copy-%Y%m%dT%H%M%SZ)
RELEASE_TAG="$OLD_TAG" dc run --rm -T ops backup "$name"
RELEASE_TAG="$OLD_TAG" dc run --rm -T --entrypoint tar ops \
    -C /backups -cf - "$name" |
    ssh backup-host "umask 077; cat > /vault/$name.tar"
```

Убедитесь, что внешняя копия создана, читается и имеет ненулевой размер до
остановки трафика. Затем скачайте новые образы, остановите трафик, примените
миграции, запустите новый релиз и проверьте HTTPS:

```bash
RELEASE_TAG="$NEW_TAG" dc --profile ops pull
RELEASE_TAG="$OLD_TAG" dc stop edge api
export RELEASE_TAG="$NEW_TAG"
dc run --rm -T ops migrate
dc up -d --wait api edge
dc ps
curl -fsS "https://$SITE_HOST/ready"
```

Порядок обязателен: сначала проверенная копия, затем `stop edge api`, затем
`migrate`, затем `up` и проверка `/ready`. Не запускайте миграции при работающем
API и не начинайте обслуживание клиентов до успешной проверки HTTPS. При сбое
на любом шаге не запускайте старый и новый писатель одновременно — переходите к
откату.

## Откат

Если схема остаётся совместимой со старым образом и миграция не требуется,
приложение можно вернуть на прежний тег:

```bash
export RELEASE_TAG="$OLD_TAG"
dc stop edge api
dc up -d --wait api edge
curl -fsS "https://$SITE_HOST/ready"
```

Если миграция несовместима или нужно вернуть и данные, восстановите проверенную
копию на чистом томе старым образом. `restore` отказывается перезаписывать
текущий `scenario.json` и требует пустую БД, поэтому отложите текущий сценарий и
удалите том проекта:

```bash
# Если копия была только на внешнем хосте:
# ssh backup-host "cat /vault/$name.tar" | tar -C deploy/backups -xf -

export RELEASE_TAG="$OLD_TAG"
if [[ -e deploy/backups/scenario.json ]]; then
    mv deploy/backups/scenario.json deploy/backups/scenario.before-rollback.json
fi
dc down -v
dc up -d --wait db
dc run --rm -T ops restore "$name"
dc up -d --wait api edge
dc ps
curl -fsS "https://$SITE_HOST/ready"
```

`dc down -v` удаляет именованный том `data` проекта; bind-каталог
`deploy/backups/` при этом сохраняется. Это разрушительная операция: выполняйте
её только после проверки внешней копии и никогда не переиспользуйте частично
восстановленный том. `restore` проверяет SHA-256 файлов комплекта и версию
схемы, применяет дамп одной транзакцией и восстанавливает права. После запуска
проверьте HTTPS, историю и остатки по контрольным записям, журнал recovery и
права администратора, как описано в R04. Если restore завершился ошибкой,
оставьте трафик закрытым и повторите восстановление на новом пустом томе.

## Связанные команды

Резервные копии по расписанию, внешний хост, проверка целостности, назначение
ADMIN, восстановление на отдельном сервере и испытание `deploy/drill.sh`
остаются в [docs/deployment.md](deployment.md). Автономный `compose.registry.yaml`
не меняет их поведение и не используется в `deploy/drill.sh`, который проверяет
R04-сборку из checkout.
