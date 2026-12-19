// Fixed interface strings only. Never run a translation pass over user notes,
// hero names, stored requests or generated advice.
const labels = new Map(Object.entries({
  'In Steam, open Dota 2 → Properties → General → Launch Options. Add':'В Steam откройте Dota 2 → Свойства → Общие → Параметры запуска. Добавьте',
  ', then restart Dota. Available pick data depends on the game phase; you can always enter picks manually.':' и перезапустите Dota. Доступность пиков зависит от стадии игры. Их также можно добавить вручную.',
  'Steam starts Dota without':'Steam запускает Dota без', ', so Dota sends nothing: no side, phase or picks. Add it below, then restart Dota.':', поэтому сторона, фаза и пики недоступны. Добавьте параметр и перезапустите Dota.',
  'Add an allied hero':'Добавить союзника', 'Add an enemy hero':'Добавить соперника', 'Add a banned hero':'Добавить бан',
  'Heroes already picked or banned are excluded.':'Выбранные и забаненные герои скрыты.', 'Hero name or shortcut (DK, PL…)':'Имя или сокращение (DK, PL…)', 'Search heroes to add':'Поиск героев',
  'Choose a Dota layout, then tell the app what each category means.':'Выберите сетку и укажите, что означает каждая группа героев.',
  'Position 1 · Carry':'1 · Керри', 'Position 2 · Mid':'2 · Мид', 'Position 3 · Offlane':'3 · Офлейн','Position 4 · Soft support':'4 · Поддержка', 'Position 5 · Hard support':'5 · Полная поддержка',
  'Pool, no position':'Пул без позиции','Ban list (ban helper)':'Список для банов','Ignore (cosmetics…)':'Пропустить',
  'No hero layout found':'Сетка не найдена','Rescan your Steam installation or choose your hero_grid_config.json file.':'Проверьте папку Steam или укажите файл hero_grid_config.json.',
  'This layout has no named hero groups; all its heroes join your pool.':'В этой сетке нет именных групп. Все герои попадут в пул.',
  'A position category becomes your pick list for that position. “Pool, no position” keeps heroes in your pool without tying them to a position. A ban list feeds the ban helper. Ban lists and ignored categories stay out of your pool. You can fine-tune single heroes later in Hero pool.':'Назначьте группам позиции или оставьте их в пуле без позиции. Списки банов и пропущенные группы в пул не войдут. Отдельных героев можно настроить позднее.',
  'When available, game data fills these slots automatically. To set them yourself, paste up to five IDs or links in enemy slot order, one per line.':'Приложение заполнит слоты, если игра передаст данные. Можно вставить до пяти ID или ссылок в порядке слотов, по одной на строку.',
  'Matchmaking hides profiles during picks. Use visible heroes for live advice.':'В подборе профили могут быть скрыты. Для советов достаточно видимых пиков.',
  'Dota ID or profile link':'ID Dota или ссылка на профиль','Confirmed pick':'Подтверждённый пик','Auto from slot':'Авто по слоту',
  'OpenDota reads public ranked All Pick matches.':'Учитываются публичные рейтинговые матчи All Pick в OpenDota.',
  'Models available to the ChatGPT account connected to Draft Desk.':'Доступные модели подключённого аккаунта ChatGPT.',
  'Search models':'Поиск моделей','Search models…':'Найти модель…','Loading models…':'Загрузка моделей…','No matching models.':'Совпадений нет.',
  'Set reasoning separately for hero picks, game plans and match reviews.':'Для пика, плана и разбора матча можно выбрать разную глубину анализа.',
  'Draft prompt copied to your clipboard.':'Текст запроса скопирован.', 'Building your draft prompt…':'Готовим запрос…',
  'No clear measured edge with these picks.':'Нет явного преимущества при этих пиках.',
  'Outside the local position guide; your custom role group takes priority.':'Личная группа героев имеет приоритет над справочником позиций.',
  'Your lane opponents are not picked yet.':'Соперники на линии пока не определены.', 'not measured yet':'нет данных',
  'Last 20':'Последние 20','Last 50':'Последние 50','Status':'Статус','Before sending':'До отправки','Draft to answer':'От пика до ответа','Source':'Источник',
  'No public ID':'ID недоступен', 'No eligible public games':'Нет подходящих открытых игр', 'History unavailable':'История недоступна','Loading…':'Загружаем…',
  'No role sample · using rank rates':'По позициям данных нет · используем статистику по рангу',
  'Hero no longer available.':'Герой больше недоступен.', 'This draft has ended.':'Этот драфт уже закончился.',
  'Main navigation':'Разделы', 'Screen reading is off. Turn it on to follow visible picks.':'Распознавание выключено.',
  'in your pool':'в пуле', 'unknown':'неизвестно',
  'Automatic draft recognition is off.':'Распознавание выключено.', 'Calibration needed':'Требуется калибровка', 'No scan yet':'Ещё не сканировали',
  'Waiting for a Dota frame':'Ожидание кадра Dota','Calibrate pick slots':'Настроить слоты пиков',
  'No Dota 2 window was found. Open Dota and leave its draft visible.':'Окно Dota 2 не найдено. Откройте игру и оставьте драфт на экране.',
  'Waiting for a visible Dota draft.':'Ожидание экрана драфта Dota.', 'Keep the Dota picking screen visible.':'Оставьте экран пиков открытым.',
  'Waiting for clear, stable confirmed portraits. Uncertain slots stay unknown.':'Ждём чётких портретов и подтверждения выбора.',
  'Preview portraits are visible. Confirmed picks require calibrated fixed slots or visible lock cues.':'Видны предварительные портреты. Для подтверждения нужны калибровка или индикатор выбора.',
  'Choose your team side so recognized picks can be separated.':'Выберите сторону для определения союзников и соперников.',
  'Use the top draft portrait strip. A match needs three stable frames and a visible player-colour lock cue; grey previews and low-confidence matches stay uncertain. Point to a slot for its matching details. A held pick stays on the board while the strip is obscured. Calibration saves coordinates, not your screenshot.':'Для подтверждения нужны три стабильных кадра и цветовая отметка игрока на верхней полосе. Серые и нечёткие портреты остаются под вопросом. Наведите курсор на слот для подробностей. Когда полосу закрывают, подтверждённый пик остаётся на доске. Сохраняются только координаты.',
  'Always on top. Ctrl + Shift + F8 shows or hides it. Closing it keeps it hidden for this draft.':'Поверх других окон. Ctrl + Shift + F8 показывает или скрывает окно. После закрытия оно останется скрытым до следующего драфта.',
  'Always on top. Ctrl + Shift + F8 is unavailable. Use the Mini window button.':'Поверх остальных окон. Ctrl + Shift + F8 занято. Используйте кнопку «Мини-окно».',
  'Uses available game IDs and OpenDota. Saves up to 30 completed match rosters locally. Text prompts include anonymous hero stats.':'Используются доступные ID игроков и OpenDota. Составы до 30 завершённых матчей хранятся локально. В текст запроса попадает обезличенная статистика героев.',
  'Not installed':'Не установлен', 'Waiting for a game update':'Ожидание данных из игры',
  'An older Draft Desk game-feed config belongs to a different app profile. Remove only gamestate_integration_draftdesk.cfg, then enable the feed again.':'Файл GSI относится к другому профилю Draft Desk. Удалите только gamestate_integration_draftdesk.cfg и снова подключите GSI.',
  'Codex default':'По умолчанию в Codex', 'Checks automatically on startup':'Обновление при запуске',
  'No public matches loaded':'Нет загруженных публичных матчей','Not on your public profile · stats use all ranks':'Ранг скрыт · учитываются все ранги',
  'STRATZ · all ranks':'STRATZ · все ранги','OpenDota public matches':'Публичные матчи OpenDota',
  'Completed ranked matches appear here after OpenDota syncs.':'Завершённые рейтинговые матчи появятся после синхронизации с OpenDota.',
  'Fetch match stats from OpenDota and ask ChatGPT for a detailed review. Uses your connected account.':'Статистика матча из OpenDota будет передана ChatGPT для разбора через подключённый аккаунт.',
  'Live draft advice is running. You can review a match when it finishes.':'Дождитесь ответа по текущему драфту перед разбором матча.',
  'Analyzing the match. You can close this window and return to Advice history.':'Идёт разбор матча. Можно закрыть окно и вернуться к истории позднее.',
  'No available heroes meet the 20-game minimum.':'У доступных героев меньше 20 игр в выборке.',
  '3d · all positions':'3 дня · все позиции','7d · all positions':'7 дней · все позиции',
  'updating…':'обновляем…','usage limit':'лимит запросов','update failed':'ошибка обновления','stopped':'остановлено','previous draft state':'предыдущий драфт',
  'Stop':'Стоп', 'Ask AI':'Спросить ИИ', 'Sign in to ChatGPT':'Войти в ChatGPT', 'Sign in to Claude':'Войти в Claude',
  'Ask again':'Спросить снова', 'Preview prompt':'Запрос', 'Sign in with ChatGPT':'Войти через ChatGPT', 'Sign in with Claude':'Войти через Claude',
  'Pool only':'Только пул', 'Dismiss':'Скрыть', 'That’s me':'Это я', 'Teammates hovering':'Союзники думают',
  'None visible':'Нет наведений', 'Opponent history':'История соперников', 'Possible picks':'Возможные пики',
  'Add profiles':'Добавить профили', 'Review profiles':'Профили', 'Add known profiles for a custom draft.':'Добавьте известные профили для своего драфта.',
  'Auto · profiles may be hidden until picks end. See Advice history after the game.':'Профили могут быть скрыты до конца выбора. После игры проверьте историю.',
  'Match type':'Режим', 'Ranked':'Рейтинг', 'Unranked':'Обычный', 'Turbo':'Турбо', 'Vs bots':'С ботами',
  'Ranked drafts go to your draft log, with results from match history.':'Результаты рейтинговых матчей появятся в журнале.',
  'AI requests are saved in Advice history.':'Запросы к ИИ сохраняются в истории.',
  'Against bots: picks follow the patch meta, without opponent history.':'Против ботов учитывается мета патча и свободная роль.',
  'Your draft log':'Журнал драфтов', 'Results appear once your matches reach OpenDota.':'Результаты появятся после публикации матчей в OpenDota.',
  'Show recent drafts':'Последние драфты', 'Hide recent drafts':'Скрыть драфты', 'Analyze':'Разобрать',
  'Ban helper':'Кого забанить', 'before picks':'до пиков', 'your list':'ваш список',
  'Your shortlist':'Сравнение героев', 'Teammate hovering':'Союзник навёлся',
  'Strongest this patch in your pool':'Сильнейшие герои пула в этом патче',
  'P1–5 show STRATZ role rates across ranks. All shows the rank sample across positions.':'Позиции 1–5 по данным STRATZ для всех рангов. Общий показатель рассчитан по всем позициям.',
  'Waiting for patch statistics.':'Ждём статистику патча.', 'Collecting ranked matches for this patch…':'Загружаем рейтинговые матчи патча…',
  'Your team is complete':'Команда собрана', 'Which hero is yours?':'Кто ваш герой?',
  'Mark your hero for a lane plan, and to log this draft against the shortlist.':'Отметьте своего героя, чтобы увидеть план на линию и сохранить выбор.',
  'Show the full answer':'Весь ответ','Hide the full answer':'Скрыть ответ',
  'Against the rest':'Другие соперники', 'Off lane':'Сложная линия', 'Safe lane':'Лёгкая линия','Mid lane':'Центральная линия',
  'All ranks':'Все ранги', 'ALL RANKS':'ВСЕ РАНГИ','Not signed in':'Вход не выполнен','Unknown':'Неизвестно',
  'Game connection needs attention':'Проверьте подключение игры', 'Dota connected':'Dota подключена', 'Dota launch option missing':'Проверьте параметры запуска Dota',
  'Waiting for Dota':'Ожидание Dota', 'Game feed ready':'Канал игры готов', 'Manual draft':'Ручной ввод',
  'Screen recognition':'Распознавание экрана', 'Automatic draft recognition':'Распознавание драфта',
  'Off':'Выкл.', 'Reading the draft':'Читаем драфт', 'Reading visible picks':'Читаем видимые пики', 'Choose your side':'Выберите сторону',
  'Set up your pick slots':'Укажите слоты', 'Needs attention':'Нужна проверка',
  'Calibrate':'Калибровка', 'Enable game feed':'Подключить GSI', 'Scan once':'Сканировать', 'Reset calibration':'Сбросить калибровку',
  'Pick slots':'Слоты', 'Last scan':'Последний кадр','Scan cost':'Время обработки','Window size':'Размер окна','Last screen read':'Последнее чтение',
  'Read hero portraits from Dota’s visible pick strip on this PC. The standard top player strip is found automatically. Calibrate its portrait slots if the layout is not detected.':'Портреты распознаются на этом компьютере. Если верхняя полоса пиков не найдена, откройте калибровку.',
  'Image-match confidence describes portrait recognition, not a win chance. Set Your side on the draft board to map Radiant and Dire to your team.':'Проценты показывают сходство портретов. Укажите свою сторону на экране драфта.',
  'Show mini window during drafts':'Показывать мини-окно при выборе героев', 'Collect public opponent profiles':'Собирать открытые профили соперников',
  'Import hero layout':'Импорт сетки героев', 'Change layout':'Сменить сетку','Hero selection':'Герои','In my pool':'Мой пул',
  'All heroes':'Все герои', 'No Dota layout imported yet.':'Сетка Dota ещё не импортирована.', 'Your personal pool':'Мой пул',
  'Click a hero to include them. Numbers 1–5 set the positions you play them in. Comfort starts from your ranked games in the last year; choose a level to override it.':'Нажмите на портрет, чтобы изменить пул. Цифры 1–5 задают позиции. Уровень опыта основан на рейтинговых играх за год, его можно изменить.',
  'From your ranked games':'Из рейтинговых игр','OpenDota · last year':'OpenDota · за год',
  'No heroes here yet':'Здесь пока нет героев','Try another search or add heroes from the full roster.':'Измените запрос или добавьте героев из общего списка.',
  'COMFORT':'ОПЫТ', 'Not set':'Не задан','Learning':'Осваиваю','Comfortable':'Знакомый','Signature':'Сигнатурный',
  'Auto · Learning':'Авто · осваиваю','Auto · Comfortable':'Авто · знакомый','Auto · Signature':'Авто · сигнатурный',
  'ChatGPT account':'Аккаунт ChatGPT','Claude account':'Аккаунт Claude','Check again':'Проверить','Open the sign-in page':'Открыть страницу входа','Cancel':'Отмена',
  'Switch account':'Сменить аккаунт','Sign out':'Выйти','Ask on every pick':'Спрашивать при каждом пике','Include a Dota screenshot':'Прикладывать скриншот Dota',
  'Test capture':'Проверить захват','Model':'Модель','Hero pick':'Выбор героя','Game plan':'План игры','Match review':'Разбор матча',
  'Local picks appear immediately. The AI updates the order when its answer matches the draft.':'Локальные советы видны сразу. Ответ ИИ обновляет порядок для актуального драфта.',
  'Attach the visible Dota window to each ask.':'Отправлять изображение окна Dota с каждым запросом.',
  'Draft Desk asks ChatGPT in the background through the Codex CLI, with your ChatGPT account. No window opens: the answer appears on the draft board and in the mini window.':'Ответы ChatGPT через Codex CLI появятся на доске и в мини-окне. Используются лимиты вашего аккаунта.',
  'SETTINGS SAVED ON THIS PC':'НАСТРОЙКИ НА ЭТОМ ПК', 'Steam & hero layouts':'Steam и сетки героев',
  'Dota installation found':'Dota установлена', 'Current layout':'Текущая сетка','Rescan':'Найти заново','Choose a file':'Выбрать файл','Import layout':'Импорт сетки',
  'Import the hero selection you use in Dota, then choose what each category means: a position, your pool, your ban list, or ignore.':'Импортируйте сетку из Dota и назначьте каждой группе позицию, пул, баны или исключение.',
  'BANS categories become your ban list for the ban helper. Importing a layout replaces your current pool; positions you set on single heroes are kept.':'При импорте пул заменится. Личные позиции сохранятся. Категории BANS перейдут в список для подсказок по банам.',
  'Dota game feed':'Состояние игры · GSI', 'Configuration':'Конфигурация','Listener':'Сервер','Launch option':'Параметр запуска','Last update':'Обновлено',
  'Game State Integration sends the draft information Dota makes available to this app on your PC.':'Game State Integration передаёт доступные события Dota приложению на вашем ПК.',
  'Patch meta & match history':'Мета патча и история игр','Valve patch':'Патч Valve','Patch matches':'Матчи патча','Newest match':'Свежий матч','Last 3 / 7 days':'За 3 / 7 дней',
  'Your rank':'Ваш ранг','Your games':'Ваши игры','Hero list':'Каталог героев','Match data':'Источник','Refresh ranked data':'Обновить статистику',
  'The sample rotates at 200,000 games. It refreshes on startup and every 3 hours. Rank win rates cover all positions. Role and Immortal samples are shown separately.':'До 200 000 игр. Обновление при запуске и каждые три часа. Данные по позициям и Immortal показаны отдельно.',
  'Open Dotabuff':'Открыть Dotabuff','Choose a Codex model':'Выбор модели Codex','Use custom model':'Своя модель','Custom model ID':'Идентификатор модели',
  'Stop review':'Остановить разбор','Analyze match':'Разобрать матч','View opponents':'Соперники','Refresh opponents':'Обновить профили',
  'Public games before this match · no AI request':'Открытые игры до этого матча · без запроса к ИИ',
  'Advice history':'История советов','Refresh history':'Обновить','Back to requests':'К запросам','Answer':'Ответ','Prompt':'Запрос',
  'The last 100 AI requests saved on this PC across all match types.':'До 100 последних запросов со всех режимов на этом компьютере.',
  'Your pool stays on this PC.':'Пул хранится на вашем компьютере.',
  'Asking AI shares the metadata shown in the prompt preview with the assistant you chose. Screenshot capture is optional and requires Dota to be visible.':'Часть данных о героях входит в запрос к выбранному ассистенту. Скриншот прикладывается по желанию, если окно игры видно.',
  'No advice requests yet.':'Запросов ещё нет.','Loading advice history…':'Загружаем историю…','Clear profiles':'Сбросить профили','Load histories':'Загрузить историю',
  'My pool':'Мой пул','No matching heroes':'Герои не найдены','Find a hero…':'Найти героя…','Search heroes':'Поиск героев',
  'A better question. A better pick.':'Запрос к ИИ','Review exactly what goes to the AI.':'Здесь можно проверить текст перед отправкой.',
  'Short brief':'Кратко', 'Full evidence':'Подробно', 'Copy':'Копировать','Bring your hero selection.':'Импорт сетки героев',
  'Hero layout':'Сетка героев','Choose file':'Выбрать файл','Import selection':'Импортировать','Your Dota window.':'Окно Dota',
  'Copy image':'Скопировать изображение','Done':'Готово','Show the desk where to look.':'Калибровка портретов',
  'Use suggested slots':'Использовать найденные слоты','Clear boxes':'Очистить рамки','Refresh screenshot':'Обновить кадр','Save calibration':'Сохранить калибровку',
  'Close dialog':'Закрыть окно','Allies':'Союзники','Enemies':'Соперники','Bans':'Баны','Position':'Позиция','Screenshot':'Скриншот',
  'Reasoning':'Глубина анализа','Started':'Начало','Request':'Запрос','Started by':'Источник','Patch sample':'Выборка','Automatic pick update':'Автообновление','Manual request':'Вручную',
  // The AI assistant: ChatGPT through the Codex CLI or Claude through Claude Code.
  'AI assistant':'ИИ-ассистент','Deep analysis with':'Глубокий анализ через','Assistant':'Ассистент','IN USE':'ИСПОЛЬЗУЕТСЯ',
  'Hero picks, game plans and match reviews go to the assistant you choose, through its official command-line tool and your own account. No window opens: the answer appears on the draft board and in the mini window.':'Пики, планы игры и разборы матчей получает выбранный ассистент — через свою официальную утилиту и ваш аккаунт. Окна не открываются: ответ появится на доске и в мини-окне.',
  'Ctrl+Shift+D asks from anywhere.':'Ctrl+Shift+D отправляет запрос из любого окна.','The global shortcut is unavailable; use Ask AI.':'Сочетание клавиш недоступно. Используйте кнопку «Спросить ИИ».',
  'Draft Desk asks Claude in the background through Claude Code, with your Claude account. No window opens: the answer appears on the draft board and in the mini window.':'Ответы Claude через Claude Code появятся на доске и в мини-окне. Используются лимиты вашего аккаунта.',
  'Draft Desk keeps its own Claude Code sign-in, separate from Claude Code and the Claude app: signing out here leaves them signed in. The sign-in page opens in your browser. With a Claude Pro or Max plan each ask counts toward its Claude Code usage limits; an Anthropic Console account is billed per request instead.':'Вход в Draft Desk через браузер независим от Claude Code и приложения Claude: выход здесь их не затронет. С тарифом Claude Pro или Max каждый запрос расходует лимиты Claude Code; аккаунт Anthropic Console оплачивается за каждый запрос.',
  'Anthropic Console account':'Аккаунт Anthropic Console','Code from the sign-in page':'Код со страницы входа','Paste the code if the page shows one':'Вставьте код, если страница его показала','Submit code':'Отправить код',
  'Paste the code from the sign-in page first.':'Сначала вставьте код со страницы входа.','Checking the code…':'Проверяем код…',
  'Checking the Codex CLI…':'Проверяем Codex CLI…','Checking Claude Code…':'Проверяем Claude Code…','Codex CLI not found':'Codex CLI не найден','Claude Code not found':'Claude Code не найден',
  'Waiting for you to sign in…':'Ждём входа в браузере…','Not found':'Не найден','Found':'Найден','Checking…':'Проверка…',
  'Codex CLI was not found. Install the Codex app (Microsoft Store) or the Codex CLI, then check again.':'Codex CLI не найден. Установите приложение Codex (Microsoft Store) или Codex CLI и проверьте снова.',
  'Claude Code was not found. Install the Claude app or Claude Code, then check again.':'Claude Code не найден. Установите приложение Claude или Claude Code и проверьте снова.',
  'Finish signing in on the ChatGPT page in your browser. Draft Desk picks it up by itself.':'Завершите вход на странице ChatGPT в браузере. Draft Desk подхватит его сам.',
  'Finish signing in on the Claude page in your browser. Draft Desk picks it up by itself; if the page shows a code instead, paste it here.':'Завершите вход на странице Claude в браузере. Draft Desk подхватит его сам; если страница покажет код, вставьте его здесь.',
  'Sign-in timed out. Try again.':'Время входа истекло. Попробуйте снова.','Sign-in did not finish.':'Вход не завершён.',
  'Claude Code default':'По умолчанию в Claude Code','Use the model Claude Code picks for your plan':'Модель, которую Claude Code выбирает для вашего тарифа',
  'Use the model selected by Codex':'Модель, выбранная в Codex','Saved model':'Сохранённая модель','Enter a valid model ID.':'Введите корректный идентификатор модели.',
  'Adjusted unsupported reasoning levels to the selected model’s default.':'Неподдерживаемые уровни рассуждения заменены значением модели по умолчанию.',
  'Ask AI for a pick. It runs in the background through ChatGPT or Claude.':'Спросите ИИ о пике. Запрос выполняется в фоне через ChatGPT или Claude.',
  'Updating draft advice…':'Обновляем совет…','Draft changed. Ask again for an updated answer.':'Драфт изменился. Спросите снова, чтобы получить новый ответ.',
  // STRATZ: position rates and purchases for the player's rank bracket.
  'STRATZ · meta for your rank':'STRATZ · мета вашего ранга','CONNECTED':'ПОДКЛЮЧЕНО','Checking STRATZ…':'Проверяем STRATZ…',
  'Not connected':'Не подключено','Connected · choose a rank bracket':'Подключено · выберите ранг',
  'Hero win rates on each position and the usual purchases in your rank bracket. With STRATZ connected, the draft board, AI briefs and the Timings page use them instead of numbers for all ranks.':
    'Винрейты героев на каждой позиции и типичные покупки на вашем ранге. С подключённым STRATZ доска драфта, брифы для ИИ и страница таймингов берут их вместо данных по всем рангам.',
  'Rank bracket':'Ранг','STRATZ rank bracket':'Ранг для STRATZ','Positions':'Позиции','Not loaded yet':'Ещё не загружено',
  'Refresh':'Обновить','Disconnect':'Отключить','API token':'API-токен','Paste the token from stratz.com/api':'Вставьте токен со stratz.com/api',
  'Connect':'Подключить','Get a free token':'Получить бесплатный токен','My rank (not on my profile)':'Мой ранг (нет в профиле)',
  'The token stays on this PC, encrypted for your Windows account, and goes only to STRATZ. Draft Desk asks STRATZ every few hours and when you open a hero on the Timings page.':
    'Токен хранится на этом ПК, зашифрованный для вашей учётной записи Windows, и уходит только в STRATZ. Draft Desk обращается к STRATZ раз в несколько часов и когда вы открываете героя на странице таймингов.',
  'Paste the API token from stratz.com/api.':'Вставьте API-токен со stratz.com/api.',
  'Windows cannot encrypt the token for this account, so Draft Desk does not store it.':'Windows не может зашифровать токен для этой учётной записи, поэтому Draft Desk его не сохраняет.',
  'STRATZ rejected the token. Copy it again from stratz.com/api.':'STRATZ не принял токен. Скопируйте его заново со stratz.com/api.',
  'STRATZ request limit reached. Try again in a minute.':'Достигнут лимит запросов STRATZ. Повторите через минуту.',
  'STRATZ timed out.':'STRATZ не ответил вовремя.','STRATZ could not be reached.':'Нет связи со STRATZ.',
  'STRATZ returned an unreadable response.':'STRATZ вернул нечитаемый ответ.','STRATZ returned too much data.':'STRATZ вернул слишком много данных.',
  'STRATZ did not return hero statistics.':'STRATZ не вернул статистику героев.','STRATZ did not return the item list.':'STRATZ не вернул список предметов.',
  'STRATZ did not return item purchases.':'STRATZ не вернул покупки предметов.',
  'STRATZ returned too few heroes for this rank bracket.':'STRATZ вернул слишком мало героев для этого ранга.',
  'Connect STRATZ in Settings first.':'Сначала подключите STRATZ в настройках.',
  'Connect STRATZ again: the saved token cannot be read for this Windows account.':'Подключите STRATZ снова: сохранённый токен не читается в этой учётной записи Windows.',
  'STRATZ disconnected. Draft Desk forgot the token.':'STRATZ отключён. Draft Desk удалил токен.',
  'STRATZ connected. Choose a rank bracket.':'STRATZ подключён. Выберите ранг.'
}));

export function localizedLabel(key) {
  if (!key || typeof key !== 'string') return key;
  if (labels.has(key)) return labels.get(key);
  if (key.startsWith('Draft Desk keeps its own Codex sign-in')) {
    return 'Вход в Draft Desk через браузер независим от приложения Codex. Выход из Draft Desk не затронет Codex. Каждый запрос расходует лимит Codex вашего тарифа ChatGPT.' +
      (key.includes('shortcut is unavailable') ? ' Сочетание клавиш недоступно. Используйте кнопку «Спросить ИИ».' : '');
  }
  return key
    // Messages that name the assistant in use (ChatGPT or Claude).
    .replace(/^Asking (ChatGPT|Claude)…$/, 'Спрашиваем $1…')
    .replace(/^(ChatGPT|Claude) is thinking…$/, '$1 думает…')
    .replace(/^(ChatGPT|Claude) answered\.$/, '$1 ответил.')
    .replace(/^Signed out of (ChatGPT|Claude)( in Draft Desk)?\.$/, 'Выполнен выход из $1.')
    .replace(/^(ChatGPT|Claude) answers the next ask\.$/, 'Следующий запрос получит $1.')
    .replace(/^Switched to (ChatGPT|Claude)\.$/, 'Переключено на $1.')
    .replace(/^Asking (ChatGPT|Claude) in the background\. The answer appears here\.$/, 'Запрос к $1 отправлен. Ответ появится здесь.')
    .replace(/^Sign in to (ChatGPT|Claude) in Settings first\.$/, 'Сначала войдите в $1 в настройках.')
    .replace(/^Finish signing in to (ChatGPT|Claude) first\.$/, 'Сначала завершите вход в $1.')
    .replace(/^The (ChatGPT|Claude) sign-in page is opening in your browser\.$/, 'Страница входа $1 открывается в браузере.')
    .replace(/^Opening the (ChatGPT|Claude) sign-in page in your browser…$/, 'Открываем страницу входа $1 в браузере…')
    .replace(/^Signed out\. Choose the other account on the (ChatGPT|Claude) page in your browser\.$/, 'Выход выполнен. Выберите другой аккаунт на странице $1 в браузере.')
    .replace(/^(ChatGPT|Claude) sign-in has expired or is missing\. Sign in again in Settings\.$/, 'Вход в $1 истёк или не выполнен. Войдите снова в настройках.')
    .replace(/^(ChatGPT|Claude) took too long to answer\.$/, '$1 не успел ответить.')
    .replace(/^(ChatGPT|Claude) usage limit reached for this account(?:; it resets at (.+?))?\. Asks on each pick are paused (?:until then|for 30 minutes); the shortlist below is Draft Desk’s own numbers\.$/,
      (_, name, time) => 'Лимит ' + name + ' для этого аккаунта исчерпан' + (time ? ', сброс в ' + time : '') + '. Автозапросы приостановлены ' + (time ? 'до этого времени' : 'на 30 минут') + '; ниже — собственный расчёт Draft Desk.')
    .replace(/^Enemy slot (\d)$/, 'Слот соперника $1')
    .replace(/^(\d+) unique heroes selected\. This replaces your current pool\.$/, 'Выбрано героев · $1. Текущий пул будет заменён.')
    .replace(/^(\d+) of (\d+) public histories loaded$/, 'Загружено профилей · $1 из $2')
    .replace(/^Recognized (\d+) allied and (\d+) enemy confirmed picks\.$/, 'Распознано у союзников $1, у соперников $2.')
    .replace(/^Signed in as /, 'Вход выполнен · ')
    .replace(/^([\d\s,]+) FOUND$/i,'Найдено · $1')
    .replace(/^([\d\s,]+) drafts?$/, 'Драфтов · $1')
    .replace(/^Pos (\d) · STRATZ, all ranks$/, 'Поз. $1 · STRATZ, все ранги')
    .replace(/^Pos (\d) · STRATZ, (\S+–\S+)$/, 'Поз. $1 · STRATZ, $2')
    .replace(/^STRATZ returned HTTP (\d+)\.$/, 'STRATZ ответил с ошибкой HTTP $1.')
    .replace(/^STRATZ did not accept the request: /, 'STRATZ не принял запрос: ')
    .replace(/^Connected · (\S+–\S+)$/, 'Подключено · $1')
    .replace(/^My rank · (\S+–\S+)$/, 'Мой ранг · $1')
    .replace(/^STRATZ connected · (\S+–\S+)\.$/, 'STRATZ подключён · $1.')
    .replace(/^(\d+) heroes · (\d+\.\d+[a-z]?) · /, '$1 героев · $2 · ')
    .replace(/^Pos (\d) · Immortal, ([\d.]+)d$/, 'Поз. $1 · Immortal, $2 дн.')
    .replace(/^([\d\s,]+) heroes · bundled list$/, '$1 героев · встроенный список')
    .replace(/^(\S+) · since (.+)$/, '$1 · с $2')
    .replace(/^(vs|with) (.+?): ([\d.]+)% in ([\d, ]+) games \(expected ([\d.]+)%, (.+)\)\.$/, (_, side, name, rate, games, expected, delta) =>
      (side === 'vs' ? 'Против ' : 'Вместе с ') + name + ' · ' + rate + '% за ' + games + ' игр (ожидалось ' + expected + '%, ' + delta + ').')
    .replace(/^([P\d][\d.,%\s·/P]+) games( · .*)?$/, '$1 игр$2')
    .replace(/^([\d\s,]+) heroes by role · /, '$1 героев по позициям · ')
    .replace(/^([\d\s,]+) heroes · ([\d.]+) days · fetched /, '$1 героев · $2 дн. · ')
    .replace(/^([\d\s,/]+) ranked games$/, '$1 рейтинговых игр')
    .replace(/^([\d\s,]+) ranked matches · (.+) · rolling$/, '$1 рейтинговых матчей · $2 · скользящая выборка')
    .replace(/^([\d\s,]+) ranked matches · (.+) · through (.+)$/, (_, n, scope, date) => n + ' рейтинговых матчей · ' + (labels.get(scope) || scope) + ' · до ' + date);
}

export function translateControls(container) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const key = node.data.trim();
    if (!key || !/[a-z]/i.test(key) || node.parentElement.closest('pre, textarea, .chat-text, .chat-plan, .hero-why, .layout-title, .hero-slot-name, .category-row > span, .picker-hero, .hero-card-name, [data-filter^="group:"], #import-layout, .model-row')) continue;
    const translated = localizedLabel(key);
    if (translated !== key) node.data = node.data.replace(key, () => translated);
  }
  for (const element of container.querySelectorAll('[placeholder],[aria-label]')) {
    for (const attr of ['placeholder','aria-label']) {
      const key = element.getAttribute(attr);
      if (labels.has(key)) element.setAttribute(attr, labels.get(key));
    }
  }
}
