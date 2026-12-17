# OMP Nav Lens v0.3.0 — Spot duplicate searches / Найди повторы поиска

## Русский

**Для кого.** Если работаешь с кодом в Oh My Pi, посмотри, сколько текста повторяется в результатах `grep`, прежде чем включать сворачивание. Теперь сообщения доступны на русском и английском, а Marketplace устанавливает исходники по тегу и полному SHA коммита.

**Совместимость.** Отдельный OMP 19.7.1 на Windows проверен в изолированных профилях. Для ручной установки сохранена поддержка ранее проверенных 19.6.0 и 19.6.1. Другие сборки не включают `assist`.

**Установка и обновление.** На OMP 19.7.1 без второй копии выполни команды ниже. При обновлении через Marketplace вместо них используй `omp plugin marketplace update omp-nav-lens`, затем `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user`. При ручной установке сначала проверь хеш `.tgz`, распакуй в новый постоянный каталог и замени только свою ссылку через `omp plugin uninstall omp-nav-lens` и `omp plugin link .` из нового `package`.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Первое действие.** Перезапусти OMP, введи `/nav-lens ru`, затем `/nav-lens health`. Ожидай `observe` и «Мониторинг: работает». После навигации по коду `/nav-lens report` разделит возможное и фактическое сокращение текста.

**Ограничения и проверка.** Отчёт не доказывает экономию токенов или денег. Проверки: локальные сценарии OMP с заданными ответами без модели, установка из архива, обновление и удаление в отдельном профиле. Файлы: `marketplace.json`, `omp-nav-lens-0.3.0.tgz`, `omp-nav-lens-0.3.0-source.zip` и `SHA256SUMS` для сверки первых трёх.

## English

**Who it helps.** If you use Oh My Pi for code, see how much `grep` text repeats before you opt into folding. Commands now speak English and Russian. Marketplace installs from a Git tag pinned to the full commit SHA.

**Compatibility.** Standalone OMP 19.7.1 was exercised on Windows in isolated profiles. Manual installation retains previously verified 19.6.0 and 19.6.1 support. Other builds cannot enable `assist`.

**Install or update.** On OMP 19.7.1 with no second copy, run the commands below. For an existing Marketplace install, run `omp plugin marketplace update omp-nav-lens` then `omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user` instead. For a manual update, verify the `.tgz` hash, extract to a new permanent directory and replace only your own link using `omp plugin uninstall omp-nav-lens` then `omp plugin link .` from the new `package` directory.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**First action.** Restart OMP, run `/nav-lens en`, then `/nav-lens health`. Expect `observe` and “Monitoring: active”. After navigating code, `/nav-lens report` separates possible and actual text reduction.

**Limits and checks.** The report does not prove token or financial savings. Checks include scripted offline OMP scenarios without a model, archive installation, upgrade and removal in disposable profiles. Files: `marketplace.json`, `omp-nav-lens-0.3.0.tgz`, `omp-nav-lens-0.3.0-source.zip` and `SHA256SUMS` covering the first three.
