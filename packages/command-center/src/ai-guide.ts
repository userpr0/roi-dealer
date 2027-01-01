/*
 * The map of AI work (D-115, docs/PROMPT_DEPARTMENT.md): where every AI task stands in the chain,
 * at which moment it runs, what for, and who checks it. The instructions themselves live with
 * their versions and golden sets next to the code of the tasks; a test keeps this map equal to
 * the tasks the worker examines.
 */

export interface AiTaskGuide {
  /** The name of the `AiTask`. */
  readonly task: string;
  readonly title: string;
  /** The part of the chain, in the owner's words. */
  readonly department: string;
  /** The moment it runs. */
  readonly when: string;
  /** What its answer is used for. */
  readonly why: string;
  /** Who checks the answer before anybody relies on it. */
  readonly check: string;
}

/** In the order of the money: the letters first, then the search for ideas. */
export const AI_TASK_GUIDE: readonly AiTaskGuide[] = [
  {
    task: 'describe-site',
    title: 'Описание сайта',
    department: 'Письма',
    when: 'робот проверил сайт компании, и у неё есть рабочий адрес',
    why: 'письмо говорит о деле этой компании, а не о любой',
    check: 'код: до 300 знаков, без контактов, имён, цен и чисел, которых нет на странице',
  },
  {
    task: 'write-outreach',
    title: 'Первое письмо',
    department: 'Письма',
    when: 'в очереди меньше писем, чем ящики могут отправить за день',
    why: 'тема и текст письма по фактам робота; цену, подпись и отписку ставит код',
    check: 'код по правилам писем, потом другая AI, потом человек перед отправкой',
  },
  {
    task: 'review-outreach',
    title: 'Проверка письма',
    department: 'Письма',
    when: 'сразу после каждого письма',
    why: 'AI другой компании ищет выдумку и ошибки, которых не заметил автор',
    check: 'код: замечание остаётся, только если оно цитирует письмо',
  },
  {
    task: 'draft-reply',
    title: 'Ответ клиенту',
    department: 'Письма',
    when: 'клиент ответил, и вы прислали его текст боту',
    why: 'понять письмо и выбрать готовые строки: цены и условия в них ставит код',
    check: 'код: без своих цен и обещаний, потом другая AI, потом человек перед отправкой',
  },
  {
    task: 'review-reply',
    title: 'Проверка ответа',
    department: 'Письма',
    when: 'сразу после каждого черновика ответа',
    why: 'AI другой компании ищет выдумку, давление и вопрос, на который не ответили',
    check: 'код: замечание остаётся, только если оно цитирует ответ или письмо клиента',
  },
  {
    task: 'review-site',
    title: 'Разбор сайта клиента',
    department: 'Письма',
    when: 'клиент согласился на разбор, вы нажали «🎁 Подготовить разбор»',
    why: 'найти в словах сайта сильные стороны и то, что сбивает посетителя',
    check:
      'код: каждый пункт — с цитатой со страницы, без цен и обещаний; потом другая AI и человек',
  },
  {
    task: 'check-review',
    title: 'Проверка разбора',
    department: 'Письма',
    when: 'сразу после каждого разбора сайта',
    why: 'AI другой компании по каждому пункту отвечает, видит ли она это на странице',
    check: 'код: остаются только пункты с ответом «вижу»',
  },
  {
    task: 'research-query',
    title: 'Слова для поиска',
    department: 'Поиск болей',
    when: 'у боли мало доказательств',
    why: 'короткий запрос, по которому источник покажет похожие жалобы',
    check: 'код: 2–5 простых слов, больше ничего к источнику не уходит',
  },
  {
    task: 'redact-names',
    title: 'Удаление имён',
    department: 'Поиск болей',
    when: 'до записи каждого текста из источника',
    why: 'имена людей не попадают в базу',
    check: 'код сам заменяет найденные имена',
  },
  {
    task: 'extract-signal',
    title: 'Есть ли здесь боль',
    department: 'Поиск болей',
    when: 'пришёл новый текст',
    why: 'боль, кто страдает и цитата',
    check: 'код: цитата должна быть в тексте слово в слово',
  },
  {
    task: 'match-pain',
    title: 'Новая боль или та же',
    department: 'Поиск болей',
    when: 'найденная боль похожа на записанные',
    why: 'одна боль — одна запись, доказательства складываются',
    check: 'код: выбрать можно только из предложенных',
  },
  {
    task: 'file-library',
    title: 'Место в библиотеке',
    department: 'Поиск болей',
    when: 'записана новая боль',
    why: 'боль ложится в свою вертикаль, проект и тему',
    check: 'код: имена и пределы дерева',
  },
  {
    task: 'frame-opportunity',
    title: 'Идея из боли',
    department: 'Оценка идей',
    when: 'боль подтвердили хотя бы два сигнала',
    why: 'кто покупает, что получает и за что платит; баллы считает код',
    check: 'код: суммы — только из цитат',
  },
  {
    task: 'market-context',
    title: 'Чем пользуются сейчас',
    department: 'Оценка идей',
    when: 'появилась новая идея',
    why: 'замены, цены и кто платит — из доказательств, не из памяти AI',
    check: 'код: каждая строка — с цитатой из источника',
  },
  {
    task: 'judge-opportunity',
    title: 'Судьи',
    department: 'Оценка идей',
    when: 'идея готова к проверке; один вызов на один вопрос',
    why: 'оценка от 1 до 5 с причиной — вам для решения',
    check: 'код: без доказательств выше 2 не ставит; решаете вы',
  },
  {
    task: 'design-hypotheses',
    title: 'Пять проверок идеи',
    department: 'Тесты',
    when: 'вы одобрили идею',
    why: 'пять разных дешёвых способов проверить спрос',
    check: 'код: бюджеты, разные цены и способы; выбираете вы',
  },
  {
    task: 'write-landing',
    title: 'Страница теста',
    department: 'Тесты',
    when: 'запланирован тест со страницей',
    why: 'текст страницы и три объявления',
    check: 'код: без выдуманных отзывов и чисел; публикуете вы',
  },
];
