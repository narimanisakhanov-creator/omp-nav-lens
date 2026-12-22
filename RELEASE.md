# OMP Nav Lens v0.5.0 — Next-step advice / Подсказки на одну задачу

## Русский

При навигации по коду в Oh My Pi можно получить короткую подсказку после лишнего чтения, повторной ошибки или неясного результата записи. Сведения о LSP и видимых поручениях используются только при наличии доказательств. Для свёртки поиска требуются два проверенных дубля в одном запросе.

`/nav-lens adaptive` действует одну задачу. Инструменты уже выполнились: расширение не блокирует вызовы, не исправляет аргументы и не повторяет запись. `/nav-lens week` разделяет действия, отказы, неизвестные исходы и стоимость подсказок.

**Совместимость.** Adaptive — только для основного агента, отдельного OMP 19.8.8 и `openai-completions`. Список совместимости `assist` сохраняется: 19.6.0, 19.6.1, 19.7.1, 19.8.6 и 19.8.8.

**Первая установка через Marketplace.** Сначала убедись, что нет другой копии.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Обновление.** Вместо установки выполни `omp plugin marketplace update omp-nav-lens`, затем `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. При ручной установке сначала проверь хеш нового `.tgz`, распакуй в новый постоянный каталог и замени только свою прежнюю ссылку через `omp plugin uninstall omp-nav-lens` и `omp plugin link .` из нового `package`.

Перезапусти OMP, введи `/nav-lens ru`, затем `/nav-lens health`. Ожидай `observe` и «Мониторинг: работает». Для немедленного прекращения подсказок введи `/nav-lens observe`. Откат пакета: замени одну регистрацию проверенным архивом [0.4.0](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/tag/v0.4.0) по инструкции выше. Данные не удаляй.

**Проверки и файлы.** Сценарии с реальными инструментами OMP, заданными ответами локального провайдера и сверкой истории не доказывают качество модели или экономию денег. Установка, обновление и удаление проверяются в отдельных профилях. Для каталога `marketplace.json`, пакета `omp-nav-lens-0.5.0.tgz` и исходников `omp-nav-lens-0.5.0-source.zip` контрольные суммы приведены в `SHA256SUMS`.

## English

When navigating code in Oh My Pi, you can get brief advice after a redundant read, a recurring failure or a change with an uncertain result. LSP and visible task batches need supporting evidence. Search folding requires two verified duplicate occurrences in one request.

`/nav-lens adaptive` lasts for one task. Tools have already run: no tool blocking, argument rewriting or automatic retry. `/nav-lens week` separates actions, guard rejections, unknown outcomes and hint costs.

**Compatibility.** Adaptive is limited to the main agent on standalone OMP 19.8.8 and `openai-completions`. The `assist` host list remains 19.6.0, 19.6.1, 19.7.1, 19.8.6 and 19.8.8.

**First Marketplace install.** Check that no other copy is installed.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Update.** Instead of installing again, run `omp plugin marketplace update omp-nav-lens`, then `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. For a manual update, verify the new `.tgz` checksum, extract to a fresh permanent directory and replace only your own old link with `omp plugin uninstall omp-nav-lens` and `omp plugin link .` from the new `package` directory.

Restart OMP, run `/nav-lens en`, then `/nav-lens health`. Expect `observe` and “Monitoring: active”. Use `/nav-lens observe` to stop interventions immediately. To roll back, replace the single registration with the verified [0.4.0 archive](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/tag/v0.4.0) using the manual update instructions. Keep the data directory.

**Checks and files.** Controlled comparisons use real OMP tools, scripted loopback replies and the original history, not a live model or billing estimates. Installation, upgrade and removal use disposable profiles. `SHA256SUMS` covers the catalog `marketplace.json`, package `omp-nav-lens-0.5.0.tgz` and source archive `omp-nav-lens-0.5.0-source.zip`.
