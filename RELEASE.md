# OMP Nav Lens v0.4.0 — Safer repeat searches / Когда повтор важен

## Русский

Если ты проверяешь код в Oh My Pi, два одинаковых ответа `grep` не всегда взаимозаменяемы. Теперь `assist` оставляет оба целиком при смене ревизии файла, области поиска, параметров или диапазона. Это касается и правок вне найденных строк. Распознанные проверки прав, авторизации, политик, настроек и флагов исполнения тоже не сворачиваются.

В короткой пометке видны запрос, цель и параметры. Если контроллер не справился или данных для проверки пары не хватает, остаётся исходный результат. В `/nav-lens report` можно отдельно посмотреть причины повторов и ошибок LSP. Отпечатки файлов и запросы в отчёт не записываются.

**Совместимость.** Выпуск рассчитан на отдельный OMP 19.8.8 под Windows. Сохранены 19.6.0, 19.6.1, 19.7.1 и 19.8.6. На незнакомой версии `assist` не включится.

**Первая установка через Marketplace.** Сначала убедись, что нет другой копии.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Обновление.** Вместо установки выполни `omp plugin marketplace update omp-nav-lens`, затем `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. При ручной установке сначала проверь хеш нового `.tgz`, распакуй в новый постоянный каталог и замени только свою прежнюю ссылку через `omp plugin uninstall omp-nav-lens` и `omp plugin link .` из нового `package`.

Перезапусти OMP, введи `/nav-lens ru`, затем `/nav-lens health`. Ожидай `observe` и «Мониторинг: работает». В обоих режимах проверка ревизии читает до 16 исходных файлов с совпадениями, не более 256 КиБ суммарно на поиск. Это снимок при завершении поиска, а не блокировка файлов. Распознавание чувствительных запросов эвристическое. Если нужен неизменный контекст, оставь `observe`.

**Проверки и файлы.** Сценарии с реальными инструментами OMP, заданными ответами локального провайдера и сверкой истории не доказывают качество модели или экономию денег. Установка, обновление и удаление проверяются в отдельных профилях. Для каталога `marketplace.json`, пакета `omp-nav-lens-0.4.0.tgz` и исходников `omp-nav-lens-0.4.0-source.zip` контрольные суммы приведены в `SHA256SUMS`.

## English

When reviewing code in Oh My Pi, two identical `grep` results can mean different things. `assist` now keeps both results in full when matched files change, even outside the matching lines, or the scope, filters or line ranges differ. Recognized checks for authentication, permissions, policy, configuration and runtime flags stay verbatim too.

A short marker identifies the query, target and options. A controller failure or insufficient evidence for a pair leaves the original result intact. `/nav-lens report` now breaks down repeated results and LSP failures without storing queries or file fingerprints.

**Compatibility.** This release targets standalone OMP 19.8.8 on Windows and retains 19.6.0, 19.6.1, 19.7.1 and 19.8.6. Unknown builds cannot enable `assist`.

**First Marketplace install.** Check that no other copy is installed.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Update.** Instead of installing again, run `omp plugin marketplace update omp-nav-lens`, then `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. For a manual update, verify the new `.tgz` checksum, extract to a fresh permanent directory and replace only your own old link with `omp plugin uninstall omp-nav-lens` and `omp plugin link .` from the new `package` directory.

Restart OMP, run `/nav-lens en`, then `/nav-lens health`. Expect `observe` and “Monitoring: active”. Both modes read up to 16 matched source files, 256 KiB combined per search, to check revisions. This is a snapshot at tool completion, not a file lock. Detection of sensitive searches is heuristic. Leave `observe` on when you need unchanged context.

**Checks and files.** Controlled comparisons use real OMP tools, scripted loopback replies and the original history, not a live model or billing estimates. Installation, upgrade and removal use disposable profiles. `SHA256SUMS` covers the catalog `marketplace.json`, package `omp-nav-lens-0.4.0.tgz` and source archive `omp-nav-lens-0.4.0-source.zip`.
