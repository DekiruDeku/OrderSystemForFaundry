/* =========================================================================
   Order | Режим социалки: постоянные данные.
   Фазы суток, районы по умолчанию, условия тренировки, виды занятий на этап
   и заготовка «Город охотников»: фон сцены, 32 точки и восемь карт НПС для колоды.
   Точка хранит x и y в процентах от прямоугольника сцены, поэтому не зависит от её размера.
   ========================================================================= */

export const NS = "order-social";
export const ASSETS = `modules/${NS}/assets`;

export const PHASES = [
  { id: "morning", name: "Утро", color: "#ffb48f" },
  { id: "day", name: "День", color: "#ffe6a8" },
  { id: "evening", name: "Вечер", color: "#ff7a52" },
  { id: "night", name: "Ночь", color: "#8794ff" }
];
export const PHASE_IDS = PHASES.map((p) => p.id);

/* районы: цвета из легенды схемы города */
export const DISTRICTS = {
  order:  { name: "Отделение ОПБСАН", color: "#f0c35a" },
  admin:  { name: "Административный район", color: "#7f97ff" },
  living: { name: "Жилой район", color: "#ff8fcf" },
  fun:    { name: "Развлекательный район", color: "#ff6f5e" },
  mind:   { name: "«Интеллигентный» район", color: "#5ee0a0" },
  square: { name: "Главная площадь", color: "#ff9a3c" },
  none:   { name: "Без района", color: "#c9c1c6" }
};

/* виды занятий на этап (рулбук, с. 222) */
export const TRACKS = [
  { id: "meet", icon: "i-cards", name: "Встреча и тренировка", text: "Бросок на случайную встречу, потом можно потренироваться." },
  { id: "recovery", icon: "i-leaf", name: "Сеанс восстановления", text: "Снять стресс или эффект. Вместо встречи и тренировки." },
  { id: "event", icon: "i-spark", name: "Особое событие", text: "То, что выходит за рамки обычной встречи. Ведёт мастер." }
];

/* условия тренировки: числа — допущение, рулбук называет только сами условия */
export const MODS = [
  { id: "noplace", label: "Нет условий", v: -2 }, { id: "stress", label: "Стресс 100+", v: -2 }, { id: "injury", label: "Травма", v: -2 },
  { id: "sparring", label: "Спарринг-партнёр", v: 1 }, { id: "unique", label: "Особая среда", v: 2 }
];

/* фоны, которые идут с модулем */
export const BG_LIBRARY = {
  square:  { label: "Главная площадь, вечер", src: `${ASSETS}/bg/bg-square.webp` },
  park:    { label: "Парк у пруда, утро", src: `${ASSETS}/bg/bg-park.webp` },
  library: { label: "Читальный зал", src: `${ASSETS}/bg/bg-library.webp` },
  bar:     { label: "Зал бара", src: `${ASSETS}/bg/bg-bar.webp` },
  gym:     { label: "Тренировочный зал", src: `${ASSETS}/bg/bg-gym.webp` },
  range:   { label: "Стрельбище", src: `${ASSETS}/bg/bg-range.webp` }
};
/* если у точки нет своего фона, берётся фон района */
export const DISTRICT_BG = { order: "gym", admin: "square", living: "square", fun: "bar", mind: "park", square: "square", none: "square" };

/* ---------- заготовка «Город охотников» ----------
   bgs — ключи BG_LIBRARY, deck — ключи CITY_NPCS; при создании сцены они превращаются в пути и id актёров. */
export const CITY = { name: "Город охотников", art: `${ASSETS}/map/city.webp`, size: 2508, folder: "Социалка: карты НПС" };

export const CITY_POINTS = [
  {id: "hq", name: "Штаб-квартира", district: "order", x: 49.08, y: 13.4, major: true, hidden: false, phases: ["morning","day","evening"], train: ["Leadership","Knowledge"], bgs: [], deck: [], desc: "Сердце отделения. Сюда вызывают на брифинги, здесь же сидит Оператор отряда."},
  {id: "academy", name: "Академия", district: "order", x: 31.6, y: 21.68, major: true, hidden: false, phases: ["morning","day","evening"], train: ["Strength","Dexterity","Stamina","Accuracy","Magic"], bgs: ["gym","range"], deck: ["instructor","maid","doctor"], desc: "Залы, полигон и стрельбище. Курсанты днём, ветераны по вечерам."},
  {id: "barracks", name: "Казармы", district: "order", x: 68.86, y: 22.14, major: true, hidden: false, phases: ["morning","day","evening","night"], train: ["Strength","Stamina","Leadership"], bgs: [], deck: ["instructor","doctor"], desc: "Жилые блоки бойцов. Общая кухня, турники во дворе и вечные споры о дежурствах."},
  {id: "cemetery", name: "Кладбище", district: "mind", x: 10.44, y: 43.3, major: false, hidden: false, phases: ["morning","day","evening","night"], train: ["Will","Stealth"], bgs: [], deck: ["nun","merc"], desc: "Тихие аллеи под корнями Древа. Здесь помнят павших при Осаде."},
  {id: "park", name: "Парк", district: "mind", x: 15.04, y: 31.8, major: true, hidden: false, phases: ["morning","day","evening","night"], train: ["Stamina","Dexterity"], bgs: ["park"], deck: ["instructor","librarian"], desc: "Пруд, клёны и беговая дорожка. Утром тут бегает половина Ордена и все пенсионеры."},
  {id: "monastery", name: "Монастырь Святой Индраэль", district: "mind", x: 24.7, y: 37.78, major: false, hidden: false, phases: ["morning","day","evening"], train: ["Faith","Will","Magic"], bgs: [], deck: ["librarian","nun"], desc: "Старый монастырь с садом во дворе. Сёстры принимают всех, кто пришёл за тишиной."},
  {id: "shelter", name: "Приют им. Дрейка Защитника", district: "mind", x: 30.68, y: 46.98, major: false, hidden: false, phases: ["morning","day","evening"], train: ["Faith","Charisma"], bgs: [], deck: ["nun"], desc: "Приют для детей погибших бойцов. Волонтёров всегда не хватает."},
  {id: "library", name: "Библиотека", district: "mind", x: 38.04, y: 40.08, major: true, hidden: false, phases: ["morning","day","evening"], train: ["Knowledge","Magic"], bgs: ["library"], deck: ["librarian"], desc: "Архив старше самого Ордена. Часть залов открыта только по допуску."},
  {id: "b17", name: "Б17", district: "admin", x: 84.04, y: 26.28, major: false, hidden: true, phases: ["morning","day","evening","night"], train: [], bgs: [], deck: [], desc: "Режимный корпус без вывески. Что внутри, знают немногие."},
  {id: "meddept", name: "Мед. отдел", district: "admin", x: 72.08, y: 45.6, major: false, hidden: false, phases: ["morning","day","evening","night"], train: ["Medicine"], bgs: [], deck: ["doctor"], desc: "Сюда привозят после операций. Отсюда выписывают, если повезёт, в тот же день."},
  {id: "interrogation", name: "Отдел допросов", district: "admin", x: 80.36, y: 37.32, major: false, hidden: false, phases: ["morning","day","evening"], train: ["Will","Charisma"], bgs: [], deck: ["detective"], desc: "Серые коридоры и слишком яркие лампы."},
  {id: "precinct", name: "Участок", district: "admin", x: 59.2, y: 38.7, major: true, hidden: false, phases: ["morning","day","evening","night"], train: ["Accuracy","Leadership"], bgs: [], deck: ["detective"], desc: "Городская полиция. С Орденом дружат, но бумажки любят больше."},
  {id: "square", name: "Главная площадь", district: "square", x: 50, y: 50.43, major: true, hidden: false, phases: ["morning","day","evening","night"], train: ["Charisma","Leadership"], bgs: ["square"], deck: ["barman","maid","merc","detective"], desc: "Фонтан вокруг корня Древа, кафе и вывески. Все дороги города ведут сюда."},
  {id: "studio", name: "Творческая студия «Нящ-Яой»", district: "fun", x: 30.22, y: 53.88, major: false, hidden: false, phases: ["day","evening"], train: ["Charisma","Seduction"], bgs: [], deck: ["maid"], desc: "Студия художников и косплееров. Пахнет краской и кофе."},
  {id: "darla", name: "«У Дарлы»", district: "fun", x: 15.5, y: 55.26, major: false, hidden: false, phases: ["morning","day","evening"], train: ["Charisma"], bgs: [], deck: [], desc: "Семейная закусочная. Дарла помнит заказ каждого бойца."},
  {id: "maid", name: "Maid Cafe", district: "fun", x: 44.48, y: 54.8, major: false, hidden: false, phases: ["day","evening"], train: ["Charisma","Seduction"], bgs: [], deck: ["maid"], desc: "«С возвращением, господин!» Лучший омурайс под Древом."},
  {id: "pizza", name: "Пиццерия Луиджи и Марио", district: "fun", x: 43.56, y: 62.16, major: false, hidden: false, phases: ["day","evening","night"], train: [], bgs: [], deck: ["barman"], desc: "Два брата, одна печь и бесконечный спор об ананасах."},
  {id: "bar", name: "Бар «Golden Time»", district: "fun", x: 33.44, y: 62.62, major: true, hidden: false, phases: ["evening","night"], train: ["Charisma","Seduction"], bgs: ["bar"], deck: ["barman","merc"], desc: "Янтарный свет, живое пианино и бармен, который слышал всё."},
  {id: "era", name: "ТЦ «Эра»", district: "fun", x: 27.92, y: 70.9, major: true, hidden: false, phases: ["morning","day","evening"], train: ["Stealth"], bgs: [], deck: ["maid","merc"], desc: "Пять этажей магазинов, кинотеатр и фудкорт."},
  {id: "bakery", name: "Пекарня Андреаса", district: "fun", x: 43.56, y: 74.12, major: false, hidden: false, phases: ["morning","day"], train: [], bgs: [], deck: [], desc: "Утренние булочки расходятся к восьми."},
  {id: "clover", name: "«Пурпурный клевер»", district: "fun", x: 20.56, y: 79.64, major: false, hidden: false, phases: ["night"], train: ["Seduction"], bgs: [], deck: ["barman","merc"], desc: "Клуб с пурпурными огнями. Открыт до последнего гостя."},
  {id: "silver", name: "Ресторан «Silver»", district: "fun", x: 38.5, y: 83.32, major: false, hidden: false, phases: ["evening","night"], train: ["Seduction","Leadership"], bgs: [], deck: [], desc: "Белые скатерти и бронь за неделю."},
  {id: "school", name: "Школа №12", district: "living", x: 59.2, y: 59.4, major: false, hidden: false, phases: ["morning","day"], train: ["Knowledge"], bgs: [], deck: [], desc: "Обычная школа. Почти: на физкультуре сдают нормы Ордена."},
  {id: "economka", name: "Экономка «Вилли Бон»", district: "living", x: 71.16, y: 55.26, major: false, hidden: false, phases: ["morning","day","evening","night"], train: [], bgs: [], deck: [], desc: "Магазин у дома: от батареек до онигири."},
  {id: "ramen", name: "Раменная «1-Раки»", district: "living", x: 54.14, y: 65.84, major: false, hidden: false, phases: ["day","evening","night"], train: [], bgs: [], deck: ["detective"], desc: "Восемь мест у стойки и самый густой бульон в городе."},
  {id: "springs", name: "Горячие источники", district: "living", x: 60.12, y: 85.62, major: true, hidden: false, phases: ["day","evening","night"], train: ["Will","Stamina"], bgs: [], deck: ["doctor"], desc: "Купальни на подземных водах. Снимают стресс лучше любого стимулятора."},
  {id: "cafe", name: "Кафе «Визит»", district: "living", x: 55.52, y: 72.74, major: false, hidden: false, phases: ["morning","day","evening"], train: ["Charisma"], bgs: [], deck: ["librarian"], desc: "Кафе для своих: настолки, плед и бесплатный второй чай."},
  {id: "dojo", name: "Додзё", district: "living", x: 68.4, y: 69.52, major: false, hidden: false, phases: ["morning","day","evening"], train: ["Strength","Dexterity","Will"], bgs: [], deck: ["instructor"], desc: "Старое додзё с деревянным полом. Сэнсэй берёт не всех."},
  {id: "hospital", name: "Больница", district: "living", x: 84.96, y: 58.02, major: true, hidden: false, phases: ["morning","day","evening","night"], train: ["Medicine"], bgs: [], deck: ["nun","doctor"], desc: "Городская больница. Мед. отдел шлёт сюда тех, кому нужен покой."},
  {id: "pharmacy", name: "Аптека", district: "living", x: 80.36, y: 69.52, major: false, hidden: false, phases: ["morning","day","evening","night"], train: ["Medicine"], bgs: [], deck: ["doctor"], desc: "Круглосуточная аптека. Фармацевт знает дозировки наизусть."},
  {id: "peace", name: "Организация «Peace»", district: "living", x: 73, y: 78.72, major: false, hidden: false, phases: ["morning","day"], train: ["Charisma"], bgs: [], deck: [], desc: "Общественная организация: помощь пострадавшим от нелюдей."},
  {id: "kinder", name: "Детский сад «Солнышко»", district: "living", x: 83.12, y: 77.8, major: false, hidden: false, phases: ["morning","day"], train: [], bgs: [], deck: [], desc: "Здесь нелюди и люди дерутся только за качели."},
];

/* карты НПС: по колодам они уже разложены в точках выше; doing — чем занят (по id точки, «_» — в остальных местах) */
export const CITY_NPCS = [
  {key: "instructor", name: "Сержант Дайго Курума", role: "Инструктор Академии", race: "Человек", tint: "#e3172f", knowledge: 4, teaches: ["Strength","Dexterity","Stamina","Accuracy"], about: "Гоняет курсантов третий десяток лет. Строг, но помнит имя каждого, кого выпустил.", doing: {academy: "Стоит у края матов и молча считает, сколько раз курсант встал после броска.","ac-mats":"Стоит у края матов и молча считает, сколько раз курсант встал после броска.", park: "Бежит десятый круг вокруг пруда и даже не запыхался.","_":"Пьёт чёрный кофе и читает рапорт с таким лицом, будто рапорт его оскорбил."}},
  {key: "librarian", name: "Лиэль Ванн", role: "Хранитель архива", race: "Эльф", tint: "#5ee0a0", knowledge: 8, teaches: ["Knowledge","Magic"], about: "Знает, где лежит каждая книга. Не знает, где оставила очки.", doing: {library: "Пытается дотянуться до верхней полки, не слезая со стремянки.","_":"Сидит на скамейке с книгой и делает вид, что не замечает вас."}},
  {key: "nun", name: "Сестра Агата", role: "Монахиня Св. Индраэль", race: "Человек", tint: "#f0c35a", knowledge: 3, teaches: ["Faith","Will"], about: "Пришла в монастырь после Осады. Говорит мало, слушает много.", doing: {cemetery: "Меняет цветы у безымянного надгробия.","_":"Раздаёт детям из приюта печенье и строгие взгляды."}},
  {key: "barman", name: "Бруно «Гром» Тарг", role: "Бармен «Golden Time»", race: "Орк", tint: "#ff9a3c", knowledge: 1, teaches: [], about: "Бывший наёмник. Нальёт, выслушает и никому не расскажет.", doing: {bar: "Протирает один и тот же стакан уже пятую минуту и поглядывает на дверь.","_":"Спорит с братьями из пиццерии о правильном тесте."}},
  {key: "maid", name: "Мика Цукино", role: "Горничная Maid Cafe", race: "Зверолюд", tint: "#ff86c8", knowledge: 0, teaches: [], about: "Улыбка по работе, хвост по-настоящему. Копит на учёбу в Академии.", doing: {maid: "Рисует кетчупом котика на омурайсе и очень сосредоточена.", academy: "Стоит у доски с расписанием вступительных и шевелит губами, запоминая даты.","_":"Тащит пакеты из ТЦ и явно не рассчитала силы."}},
  {key: "doctor", name: "Доктор Хельга Броннсдоттир", role: "Хирург мед. отдела", race: "Дворф", tint: "#6f8dff", knowledge: 6, teaches: ["Medicine"], about: "Сшила половину отряда Альфа. Ворчит на всех, кто не бережёт швы.", doing: {meddept: "Ругает кого-то по телефону за сорванные бинты.", springs: "Отмокает в источнике с газетой и не хочет никого видеть.", academy: "Проводит плановый медосмотр и записывает каждому курсанту «не бережёт колени».","_":"Покупает в аптеке сразу пять упаковок обезболивающего."}},
  {key: "merc", name: "Рэй Сайфер", role: "Наёмник", race: "Дампир", tint: "#a86bff", knowledge: 2, teaches: ["Stealth","Dexterity"], about: "Берёт контракты Ордена, когда платят. Днём его почти не видно.", doing: {bar: "Сидит в углу спиной к стене и цедит что-то красное.","_":"Стоит в тени у фонтана и кого-то ждёт."}},
  {key: "detective", name: "Инспектор Нао Сэридзава", role: "Детектив участка", race: "Человек", tint: "#3fb7ff", knowledge: 5, teaches: ["Accuracy","Knowledge"], about: "Ведёт дела, до которых у Ордена не доходят руки. Помнит каждую мелочь.", doing: {precinct: "Перекладывает папки с делами и что-то бормочет про отчётность.", ramen: "Ест рамен в одиночестве и делает пометки в блокноте.","_":"Опрашивает продавца и не сводит с вас глаз."}},
];
