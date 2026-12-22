# OMP Nav Lens v0.5.1 — Checking grep results before folding / Проверка grep перед свёрткой

## Русский

По умолчанию `observe` не меняет запросы модели. Когда grep завершается, Nav Lens сверяет найденные строки по номерам с текстом на диске. Перед свёрткой `assist` и `adaptive` повторно проверяют актуальность файлов. При расхождении или невозможности проверки повтор остаётся целиком. При свёртке видна структурированная пометка `[Nav Lens: exact duplicate ...]`, а полный оригинал остаётся в том же запросе.

Проверки не атомарны: параллельные записи могут остаться незамеченными, несохранённые правки в редакторе не видны. Усиленные эвристики всё ещё могут пропустить запросы об авторизации и настройках. Если важен каждый байт, оставь `observe`.

`/nav-lens adaptive` действует одну задачу. Инструменты уже выполнились: расширение не блокирует вызовы, не исправляет аргументы и не повторяет запись. `/nav-lens week` разделяет действия, отказы, неизвестные исходы и стоимость подсказок.

**Совместимость.** `adaptive` — только для основного агента в отдельном OMP 19.8.9 или 19.8.8 с `openai-completions`. Для `assist` подходят 19.6.0, 19.6.1, 19.7.1, 19.8.6, 19.8.8 и 19.8.9.

**Первая установка через Marketplace.** Сначала убедись, что нет другой копии.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Обновление.** Вместо установки выполни `omp plugin marketplace update omp-nav-lens`, затем `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. При ручной установке сначала проверь хеш нового `.tgz`, распакуй в новый постоянный каталог и замени только свою прежнюю ссылку через `omp plugin uninstall omp-nav-lens` и `omp plugin link .` из нового `package`.

Перезапусти OMP, введи `/nav-lens ru`, затем `/nav-lens health`. Ожидай `observe` и «Мониторинг: работает». Для немедленного прекращения подсказок введи `/nav-lens observe`. Для отката сначала перейди на OMP 19.8.8: **Nav Lens 0.5.0 несовместим с OMP 19.8.9**. Замени единственную регистрацию проверенным архивом [0.5.0](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/tag/v0.5.0) по инструкции ручного обновления выше. Данные не удаляй.

**Проверки и файлы.** Сценарии с реальными инструментами OMP, заданными ответами локального провайдера и сверкой истории не доказывают качество модели или экономию денег. Установка, обновление и удаление проверяются в отдельных профилях. Для каталога `marketplace.json`, пакета `omp-nav-lens-0.5.1.tgz` и исходников `omp-nav-lens-0.5.1-source.zip` контрольные суммы приведены в `SHA256SUMS`.

## English

The default `observe` mode leaves model requests unchanged. When grep completes, Nav Lens checks the reported lines against their numbered lines on disk. Before folding, both `assist` and `adaptive` recheck file freshness. A mismatch or an inconclusive check leaves the repeat intact. A fold keeps the full original in the same request and marks the repeat with `[Nav Lens: exact duplicate ...]`.

These checks are not atomic. Concurrent writes can still race them, and unsaved editor buffers are invisible. Stronger heuristics can still miss authentication and configuration searches. Stay in `observe` when every byte matters.

`/nav-lens adaptive` lasts for one task. Tools have already run: no tool blocking, argument rewriting or automatic retry. `/nav-lens week` separates actions, guard rejections, unknown outcomes and hint costs.

**Compatibility.** `adaptive` is limited to the main agent on standalone OMP 19.8.9 or 19.8.8 with `openai-completions`. `assist` supports 19.6.0, 19.6.1, 19.7.1, 19.8.6, 19.8.8 and 19.8.9.

**First Marketplace install.** Check that no other copy is installed.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Update.** Instead of installing again, run `omp plugin marketplace update omp-nav-lens`, then `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. For a manual update, verify the new `.tgz` checksum, extract to a fresh permanent directory and replace only your own old link with `omp plugin uninstall omp-nav-lens` and `omp plugin link .` from the new `package` directory.

Restart OMP, run `/nav-lens en`, then `/nav-lens health`. Expect `observe` and “Monitoring: active”. Use `/nav-lens observe` to stop interventions immediately. For rollback, switch to OMP 19.8.8 first: **Nav Lens 0.5.0 is incompatible with OMP 19.8.9**. Replace the single registration with the verified [0.5.0 archive](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/tag/v0.5.0) using the manual update instructions. Keep the data directory.

**Checks and files.** Controlled comparisons use real OMP tools, scripted loopback replies and the original history, not a live model or billing estimates. Installation, upgrade and removal use disposable profiles. `SHA256SUMS` covers the catalog `marketplace.json`, package `omp-nav-lens-0.5.1.tgz` and source archive `omp-nav-lens-0.5.1-source.zip`.
