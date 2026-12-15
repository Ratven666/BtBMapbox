# BtB Mapbox

Приложение демонстрирующее данные о волновой активности рассчитанные для морских незамерзающих побережий РФ.

## Возможности

- Слои: точки CWEF (Point) и береговая линия (LineString).
- Режимы раскраски: значение CWEF и кластеры LISA, фильтр по кластерам.
- Подсказка при наведении и карточка по клику на точку или берег.
- Рисование полигона: статистика, гистограмма, кластеры, окраска берега внутри области.
- Экспорт точек области в CSV и GeoJSON.

## Стек

PostgreSQL 17 + PostGIS 3.7 (Docker), Python 3.12, FastAPI, SQLAlchemy, psycopg, Poetry, Mapbox GL JS + Mapbox GL Draw.

## Структура

| Путь | Назначение |
| --- | --- |
| `src/` | бэкенд: `main.py`, `config.py`, `db.py`, `schemas.py`, `routers/` |
| `web/` | клиент: `index.html`, `styles.css`, `app.js`, `config.example.js` |
| `db/` | схема БД (`schema.sql`), привязка точек к берегу (`snap.sql`), `Dockerfile.loader` |
| `scripts/load_data.py` | загрузка GeoJSON в БД |
| `data/` | исходные данные (`wave_data/`, `coastline_data/`) |
| `tests/` | тесты |
| `docker-compose.yml` | БД PostGIS и одноразовый загрузчик данных |

## Требования

- Docker и Docker Compose
- Python 3.12 и [Poetry](https://python-poetry.org/)
- Публичный токен Mapbox (`pk.…`), его можно создать в аккаунте mapbox.com

## Запуск

1. Клонируйте репозиторий и перейдите в ветку:

   ```bash
   git clone https://github.com/Ratven666/BtBMapbox.git
   cd BtBMapbox
   git checkout main
   ```

2. Создайте `.env` из шаблона:

   ```bash
   cp .env.example .env
   ```

   Пароль в `DATABASE_URL` должен совпадать с `POSTGRES_PASSWORD`. В шаблоне это не так (`btb` и `change_me`), поэтому приведите их к одному значению, например:

   ```env
   POSTGRES_DB=btb
   POSTGRES_USER=btb
   POSTGRES_PASSWORD=btb
   POSTGRES_PORT=5432
   DATABASE_URL=postgresql+psycopg://btb:btb@127.0.0.1:5432/btb
   ```

3. Создайте конфиг клиента и вставьте свой токен Mapbox:

   ```bash
   cp web/config.example.js web/config.js
   ```

   ```js
   window.APP_CONFIG = {
     MAPBOX_TOKEN: "pk.ваш_токен",
     API_BASE: "", // пусто: клиент и API на одном адресе
   };
   ```

4. Поднимите БД и загрузите данные:

   ```bash
   docker compose up -d --build
   docker compose logs -f loader
   ```

   Загрузчик отрабатывает один раз при первом запуске: он загружает полные данные (`data/wave_data/waves_normal_full.geojson` и `data/coastline_data/coastline_full.geojson`), создает таблицы `wave_points` и `coastline` и привязывает точки к берегу. Загрузка и привязка на полном наборе могут занять несколько минут; дождитесь итоговой строки со статистикой привязки. Если таблица уже заполнена, шаг пропускается.

   Если база уже содержит другой набор данных (например, малый), перезагрузите ее принудительно:

   ```bash
   FORCE_RELOAD=1 docker compose run --rm loader
   ```

   Для быстрых экспериментов можно загрузить малый набор (147 точек):

   ```bash
   WAVES_FILE=data/wave_data/waves_normal_crop.geojson \
   COAST_FILE=data/coastline_data/coastline_crop.geojson \
   FORCE_RELOAD=1 docker compose run --rm loader
   ```
5. Установите зависимости и запустите сервер:

   ```bash
   poetry install
   poetry run uvicorn src.main:app --reload
   ```

6. Откройте в браузере http://127.0.0.1:8000. Интерактивная документация API: http://127.0.0.1:8000/docs, проверка связи с БД: http://127.0.0.1:8000/health.

## Полезные команды

```bash
# принудительная перезагрузка данных
FORCE_RELOAD=1 docker compose run --rm loader

# остановить БД (данные сохраняются)
docker compose down

# остановить БД и удалить данные
docker compose down -v

# тесты
poetry run pytest
```

Чтобы загрузить другие данные, замените пути к GeoJSON в `command` сервиса `loader` в `docker-compose.yml` и выполните принудительную перезагрузку.

## API

| Метод | Путь | Описание |
| --- | --- | --- |
| GET | `/points?bbox=&limit=` | точки в границах окна карты |
| GET | `/coastline?bbox=` | береговая линия в границах окна |
| POST | `/stats` | статистика, гистограмма и кластеры по полигону |
| POST | `/stats/coastline` | участки берега в полигоне с CWEF и кластером |
| POST | `/export?format=csv\|geojson` | выгрузка точек полигона |
| GET | `/health` | состояние сервиса и версия PostGIS |

Тело POST-запросов: `{"geometry": <GeoJSON Polygon>}`.

## Частые проблемы

- **Пустая карта и ошибка токена:** проверьте `web/config.js` и токен `pk.…`.
- **Ошибка подключения к БД:** убедитесь, что контейнер `db` в статусе healthy (`docker compose ps`) и пароль в `DATABASE_URL` совпадает с `POSTGRES_PASSWORD`.
- **Порт 5432 занят:** задайте другой `POSTGRES_PORT` в `.env` и измените порт в `DATABASE_URL`.
- **Браузер показывает старую версию:** обновите страницу без кэша (Cmd+Shift+R).